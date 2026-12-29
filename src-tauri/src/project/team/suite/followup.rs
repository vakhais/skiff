//! Continue one approved batch for the edits already queued at its landing.
//! The integration folders are gone by the time the conversation writes.
//! Rebuild the *whole* tested combination, including unchanged repositories.
use super::*;
use crate::project::{apply, candidate, environment};

const EXPIRED: &str = "첫 병합의 통합 검사 범위나 실행 환경이 바뀌어 후속 반영을 보류했습니다.";
const CHANGED: &str = "통합 검사 중 대상이 바뀌어 후속 반영을 보류했습니다.";

#[derive(serde::Serialize, serde::Deserialize, PartialEq)]
pub(crate) struct Member {
    pub project: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub name: String,
    pub target: String,
    pub tip: String,
    batch: String,
    basis: String,
}

#[derive(serde::Serialize, serde::Deserialize, PartialEq)]
pub(crate) struct Plan {
    pub members: Vec<Member>,
    pub command: String,
    scope: String,
    saved: bool,
}

impl Plan {
    /// Only the host can capture this, while it still owns all tested
    /// batches. Neither a command in the transcript nor a model's pass is a
    /// grant. Never turn a one-batch grant into a saved project grant.
    pub(crate) fn capture(db: &Path, owner: &str, lanes: &[Value], test: &Value) -> Result<Self> {
        let line = test["command"].as_str().ok_or(EXPIRED)?;
        if !(2..=5).contains(&lanes.len()) || test["code"] != 0 || !test["id"].is_string() {
            return Err(EXPIRED.into());
        }
        let targets: Vec<_> = lanes.iter().map(|l| json!({"id":l["batch"],"project":l["git"]["project"]})).collect();
        let mut members = Vec::new();
        let tool = apply::tool(line);
        let (scope, saved) = {
            let batches = BATCHES.lock().map_err(|_| EXPIRED)?;
            let first = batches.get(targets[0]["id"].as_str().ok_or(EXPIRED)?).ok_or(EXPIRED)?;
            let attempt = first.test_attempt.as_ref().ok_or(EXPIRED)?;
            let binding = &attempt["binding"];
            let scope = &binding["scope"];
            let result = &attempt["result"];
            if result["id"] != test["id"] || result["code"] != 0 || result["status"] != "passed"
                || result["skipped"] == true || result["edited"].is_array()
                || scope["owner"] != owner || scope["targets"] != json!(targets)
                || scope["approval"]["command"] != line || binding["tool"] != tool
            { return Err(EXPIRED.into()); }
            for (i, t) in targets.iter().enumerate() {
                let batch = t["id"].as_str().ok_or(EXPIRED)?;
                let b = batches.get(batch).ok_or(EXPIRED)?;
                let tip = b.tip.as_ref().ok_or(EXPIRED)?;
                if b.owner != owner || !b.tested || !b.requires_test || binding["tips"][i] != *tip {
                    return Err(EXPIRED.into());
                }
                members.push(Member {
                    project: t["project"].as_str().ok_or(EXPIRED)?.into(), batch: batch.into(),
                    name: lanes[i]["name"].as_str().unwrap_or_default().to_owned(),
                    target: b.branch.clone(), tip: tip.clone(), basis: String::new(),
                });
            }
            (candidate::print(&[scope.to_string()]), first.test_scope.as_ref() != Some(scope))
        };
        for member in &mut members {
            member.basis = apply::basis(db, &member.project, line)?;
        }
        let plan = Self { members, command: line.into(), scope, saved };
        let _ = plan.authorized(db, owner)?;
        Ok(plan)
    }

    fn authorized(&self, db: &Path, owner: &str) -> Result<(Command, Value)> {
        if !(2..=5).contains(&self.members.len()) { return Err(EXPIRED.into()); }
        let (cmd, script) = resolve(&self.command)?;
        let mut labels = Vec::new();
        let mut targets = Vec::new();
        for m in &self.members {
            let repo = entry(db, &m.project)?;
            if repo.level < 4 || apply::basis(db, &m.project, &self.command)? != m.basis {
                return Err(EXPIRED.into());
            }
            labels.push(crate::agent::plain(&repo.path));
            targets.push(json!({"id":m.batch,"project":m.project}));
        }
        let grant = approval(&targets, &labels, &self.command, &cmd, script.as_deref());
        let scope = json!({"approval":grant,"targets":targets,"owner":owner});
        if self.scope != candidate::print(&[scope.to_string()])
            || self.saved && !saved_grant(db, &self.members[0].project, &grant)?
        { return Err(EXPIRED.into()); }
        Ok((cmd, scope))
    }

    /// Only a host-verified, ordered continuation may use the original
    /// command in a new set of batches. All roots, programs, branches and
    /// starting commits must still match. No window supplies this grant.
    pub(crate) fn bind(&self, db: &Path, owner: &str, lanes: &[Value]) -> Result<()> {
        if lanes.len() != self.members.len() { return Err(EXPIRED.into()); }
        self.ready(db, owner)?;
        let (_, mut scope) = self.authorized(db, owner)?;
        let store = storage(db)?;
        let roots = self.members.iter().map(|m| entry(db, &m.project).map(|r| r.path)).collect::<Result<Vec<_>>>()?;
        let mut batches = BATCHES.lock().map_err(|_| EXPIRED)?;
        for (i, (lane, m)) in lanes.iter().zip(&self.members).enumerate() {
            let id = lane["batch"].as_str().ok_or(EXPIRED)?;
            let b = batches.get(id).ok_or(EXPIRED)?;
            if lane["git"]["project"] != m.project || lane["git"]["session"] != owner
                || b.owner != owner || b.root != roots[i] || b.branch != m.target || b.base != m.tip
                || b.tip.is_some() || b.test_scope.is_some() || b.test_attempt.is_some() || !b.requires_test
            { return Err(EXPIRED.into()); }
            scope["targets"][i]["id"] = json!(id);
        }
        let first = batches.get_mut(lanes[0]["batch"].as_str().ok_or(EXPIRED)?).ok_or(EXPIRED)?;
        first.test_scope = Some(scope);
        first.checkpoint(&store)
    }

    /// Check the originals before running anything and again just before
    /// landing. An unrelated edit is never stashed or reset.
    pub(crate) fn ready(&self, db: &Path, owner: &str) -> Result<()> {
        let _ = self.authorized(db, owner)?;
        for m in &self.members {
            apply::ready(db, &m.project, &m.target, &m.tip)?;
        }
        Ok(())
    }

    /// No output, original path or credential crosses into the conversation.
    /// The changed commit and every other input have their own detached seat.
    pub(crate) fn run(&self, db: &Path, owner: &str, project: &str, commit: &str,
        cancel: &(dyn Fn() -> bool + Sync)) -> Result<Value> {
        self.ready(db, owner)?;
        if !self.members.iter().any(|m| m.project == project) { return Err(EXPIRED.into()); }
        let mut paths = json!({});
        let mut seats = Vec::new();
        let mut checks = Vec::new();
        for (index, m) in self.members.iter().enumerate() {
            if cancel() { return Err(CHANGED.into()); }
            let at = if m.project == project { commit } else { &m.tip };
            let c = candidate::combine(db, &m.project, owner, &m.target, &[at.into()])?;
            if c.commit != at || c.base != m.tip { return Err(CHANGED.into()); }
            let root = entry(db, &m.project)?.path;
            let name = root.file_name().and_then(|s| s.to_str()).ok_or(EXPIRED)?;
            if paths.get(name).is_some() { return Err(EXPIRED.into()); }
            let dir = c.open(db)?;
            if index == 0 && c.base != c.commit && !environment::rewritten(&dir, &self.command, &c.base, &c.commit)?.is_empty() {
                return Err(apply::EDITED.into());
            }
            let w = json!({"agent":true,"tier":4,"project":m.project,"session":owner,"candidate":c.id});
            environment::prepare_if(db, &w, cancel, &|| self.ready(db, owner))?;
            paths[name] = json!(crate::agent::plain(&dir));
            checks.push(json!({"project":m.project,"commit":at,"check":c.id}));
            seats.push((c, w));
        }
        let ids: Vec<_> = self.members.iter().map(|m| m.project.as_str()).collect();
        let _held = environment::reserve(db, &ids, cancel)?;
        self.ready(db, owner)?;
        // A partially opened set must not strand a busy check on error.
        let mut opened = vec![];
        let outcome = (|| {
            for (c, w) in &seats {
                candidate::enter(db, w)?;
                opened.push(c.id.as_str());
            }
            let (cmd, _) = self.authorized(db, owner)?;
            let dir = seats[0].0.open(db)?;
            if cancel() { return Err(CHANGED.into()); }
            run_in(cmd, &dir, &paths, cancel, Duration::from_secs(300))
        })();
        for id in opened { candidate::closed(db, id); }
        let result = outcome?;
        let mut evidence = json!({"id":uid(),"checks":checks,"status":result["status"],"code":result["code"]});
        if result["skipped"] == true { evidence["status"] = json!("skipped"); }
        if evidence["status"] == "passed" && (cancel() || !self.sound(db, owner, project, commit, &evidence)) {
            evidence["status"] = json!("changed");
        }
        Ok(evidence)
    }

    pub(crate) fn sound(&self, db: &Path, owner: &str, project: &str, commit: &str, proof: &Value) -> bool {
        let Some(checks) = proof["checks"].as_array() else { return false };
        proof["id"].is_string() && proof["status"] == "passed" && proof["code"] == 0
            && checks.len() == self.members.len() && self.ready(db, owner).is_ok()
            && checks.iter().zip(&self.members).all(|(check, m)| {
                let at = if m.project == project { commit } else { &m.tip };
                check["project"] == m.project && check["commit"] == at
                    && check["check"].as_str().is_some_and(|id| candidate::sound(db, id, at))
            })
    }
}
