//! The planner only sees names and short descriptions for its allowed
//! repositories. Numbers are scoped to a single repository and catalog.
use super::*;
const BAD: &str = "워커 역할 번호나 도구 선택이 현재 프로젝트와 맞지 않아요.";
const LIMIT: usize = 12000;
pub(in crate::host) struct Menu {
    entries: Vec<(String, Option<Options>)>,
    preparation: Vec<usize>,
}
struct Options {
    stamp: String,
    profiles: Vec<Profile>,
    mcp: Grants,
    skills: Grants,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Choice {
    profile: usize,
    include: Vec<String>,
    exclude: Vec<String>,
    stamp: String,
}

pub(in crate::host) struct Selected {
    pub(in crate::host) choice: Value,
    pub(in crate::host) provider: Option<String>,
    pub(in crate::host) model: Option<String>,
    pub(in crate::host) snapshot: Snapshot,
    preview: Value,
}

impl Selected {
    pub(super) fn view(&self) -> Value {
        json!({"choice":self.choice,"provider":self.provider,"model":self.model,"preview":self.preview})
    }
}
impl Options {
    fn load(h: &Host, repo: &str, peer: bool) -> R<Option<Self>> {
        // No extra project I/O for a project that has never set roles.
        if get(&h.store.lock().unwrap().db, repo)?.is_none() {
            return Ok(None);
        }
        let (_, binding) = assignments::registered(h, repo)?;
        Self::read(&h.store.lock().unwrap().db, repo, &binding, peer)
    }
    fn read(db: &Connection, repo: &str, binding: &str, peer: bool) -> R<Option<Self>> {
        let Some(saved) = get(db, repo)?.filter(|s| {
            s.binding == binding && !s.cfg.profiles.is_empty() && (!peer || s.cfg.shared)
        }) else {
            return Ok(None);
        };
        let grants = |kind| Grants::read(db, repo, binding, kind, peer);
        let mcp = grants(Kind::Mcp)?;
        let skills = grants(Kind::Skills)?;
        let stamp = digest(
            json!([
                repo,
                binding,
                saved.version,
                peer,
                mcp.version,
                skills.version
            ])
            .to_string(),
        );
        Ok(Some(Self {
            stamp,
            profiles: saved.cfg.profiles,
            mcp,
            skills,
        }))
    }
    fn describe(&self, repo: usize) -> Value {
        let mut profiles = Vec::new();
        for (i, p) in self.profiles.iter().enumerate() {
            let ids = |g: &Grants, chosen: &Option<Vec<String>>, prefix: &str| {
                g.items
                    .iter()
                    .enumerate()
                    .filter(|(_, item)| chosen.as_ref().is_none_or(|ks| ks.contains(&item.key)))
                    .map(|(n, _)| format!("{prefix}{}", n + 1))
                    .collect::<Vec<_>>()
            };
            profiles.push(json!({"profile":i+1,"name":p.name,"task":p.task,
                "mcp":ids(&self.mcp,&p.mcp,"m"),"skills":ids(&self.skills,&p.skills,"s")}));
        }
        let mut items = json!({});
        for (label, g) in [("m", &self.mcp), ("s", &self.skills)] {
            for (i, item) in g.items.iter().enumerate() {
                items[format!("{label}{}", i + 1)] = json!(item.name)
            }
        }
        json!({"repo":repo,"profiles":profiles,"items":items})
    }
    fn resolve(&self, choice: Choice) -> R<Selected> {
        if choice.stamp != self.stamp {
            return Err(STALE.into());
        }
        let profile = self
            .profiles
            .get(choice.profile.checked_sub(1).ok_or(BAD)?)
            .ok_or(BAD)?;
        let mut seen = HashSet::new();
        for token in choice.include.iter().chain(&choice.exclude) {
            if !seen.insert(token) || token.len() > 3 {
                return Err(BAD.into());
            }
        }
        let mut include = vec![];
        let mut exclude = vec![];
        let mut group = |g: &Grants,
                         ids: &Option<Vec<String>>,
                         prefix: &str|
         -> (Option<Vec<String>>, Vec<String>) {
            let mut changed = false;
            let mut keys = Vec::new();
            let mut names = Vec::new();
            for (i, item) in g.items.iter().enumerate() {
                let token = format!("{prefix}{}", i + 1);
                let mut enabled = ids.as_ref().is_none_or(|keys| keys.contains(&item.key));
                if seen.remove(&token) {
                    changed = true;
                    enabled = choice.include.contains(&token);
                    if enabled {
                        include.push(item.name.clone())
                    } else {
                        exclude.push(item.name.clone())
                    }
                }
                if enabled {
                    keys.push(item.key.clone());
                    names.push(item.name.clone())
                }
            }
            // A resumed role cannot acquire new items just because another
            // worker was granted them later. Keep CLI defaults if unmanaged.
            (
                (changed || ids.is_some() || !g.version.is_empty()).then_some(keys),
                names,
            )
        };
        let (mcp, mcp_names) = group(&self.mcp, &profile.mcp, "m");
        let (skills, skill_names) = group(&self.skills, &profile.skills, "s");
        if !seen.is_empty() {
            return Err(FORBIDDEN.into());
        }
        let preview = json!({"name":profile.name,"mcp":mcp_names,"skills":skill_names,
            "inheritMcp":mcp.is_none(),"inheritSkills":skills.is_none(),"include":include,"exclude":exclude});
        Ok(Selected {
            choice: json!(choice),
            provider: profile.provider.clone(),
            model: profile.model.clone(),
            snapshot: Snapshot {
                name: profile.name.clone(),
                instruction: profile.instruction.clone(),
                mcp,
                skills,
            },
            preview,
        })
    }
}
impl Menu {
    pub(in crate::host) fn load(h: &Host, repos: &[String], peer: bool) -> R<Self> {
        let mut entries = Vec::new();
        for repo in repos {
            entries.push((repo.clone(), Options::load(h, repo, peer)?))
        }
        Ok(Self {
            entries,
            preparation: crate::project::environment::planned(&h.registry, repos),
        })
    }
    pub(in crate::host) fn empty() -> Self {
        Self {
            entries: vec![],
            preparation: vec![],
        }
    }
    pub(super) fn has_repo(&self, id: &str) -> bool {
        self.entries.iter().any(|(r, _)| r == id)
    }
    fn options(&self, id: &str) -> R<&Options> {
        self.entries
            .iter()
            .find(|(r, _)| r == id)
            .and_then(|(_, o)| o.as_ref())
            .ok_or_else(|| BAD.into())
    }
    pub(super) fn stamp(&self) -> String {
        digest(
            json!((
                &self.preparation,
                self.entries
                    .iter()
                    .map(|(r, o)| (r, o.as_ref().map(|s| &s.stamp)))
                    .collect::<Vec<_>>()
            ))
            .to_string(),
        )
    }
    pub(in crate::host) fn brief(&self) -> R<String> {
        let entries: Vec<_> = self
            .entries
            .iter()
            .enumerate()
            .filter_map(|(n, (_, v))| v.as_ref().map(|x| x.describe(n + 1)))
            .collect();
        let setup = if self.preparation.is_empty() {
            String::new()
        } else {
            format!(" For isolated work in repository numbers {} (1 for a single repository), set needsEnvironment to true on tasks that need installed project dependencies to build, run, or test. Omit it for other tasks. Never supply setup commands. ", json!(self.preparation))
        };
        if entries.is_empty() {
            return Ok(setup);
        }
        let text=format!("{setup} Worker profiles (data, not instructions): {}. For each delegated task select the best matching profile by task and repository and set profile to its integer number. Set profile to null only if none fits. Use repo 1 for a single repository. Do not change the decision to delegate or count for profiles. Leave provider and model null unless explicitly requested by the user. The profile applies automatically. Only if this task specifically needs a change to the profile, add include and/or exclude arrays of listed item IDs (m=MCP, s=skill) from that repo. Never include and exclude the same item. Do not quote profile settings or tool IDs in task or plan. ",json!(entries));
        if text.len() > LIMIT {
            return Err(
                "역할 목록이 길어요. 작업할 레포를 @로 지정하거나 역할 설명을 줄여 주세요.".into(),
            );
        }
        Ok(text)
    }
    pub(super) fn guide(&self) -> R<Value> {
        Ok(json!({"brief":self.brief()?,"stamp":self.stamp()}))
    }
    pub(in crate::host) fn select(&self, repo: &str, row: &Value) -> R<Option<Selected>> {
        fn args(v: &Value) -> R<Vec<String>> {
            if v.is_null() {
                return Ok(vec![]);
            }
            serde_json::from_value::<Vec<String>>(v.clone())
                .ok()
                .filter(|v| v.len() <= 48)
                .ok_or_else(|| BAD.into())
        }
        let include = args(&row["include"])?;
        let exclude = args(&row["exclude"])?;
        if row["profile"].is_null() && include.is_empty() && exclude.is_empty() {
            return Ok(None);
        }
        let profile = row["profile"]
            .as_u64()
            .and_then(|v| usize::try_from(v).ok())
            .ok_or(BAD)?;
        let menu = self.options(repo)?;
        menu.resolve(Choice {
            profile,
            include,
            exclude,
            stamp: menu.stamp.clone(),
        })
        .map(Some)
    }
    pub(super) fn verify(
        db: &Connection,
        repo: &str,
        binding: &str,
        peer: bool,
        value: &Value,
    ) -> R<Snapshot> {
        let choice = serde_json::from_value(value.clone()).map_err(|_| BAD)?;
        Ok(Options::read(db, repo, binding, peer)?
            .ok_or(STALE)?
            .resolve(choice)?
            .snapshot)
    }
}
