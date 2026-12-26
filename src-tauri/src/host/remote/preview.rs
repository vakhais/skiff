//! The registered checkout of a *prospective* shared conversation.
//! No conversation, private worktree, file text or write operation is exposed.
use super::*;

pub(super) fn authorize(h: &Host, r: &Remote, a: &Value, device: &str) -> R<(Value, Value)> {
    let tree = a["kind"] == "tree";
    let target = r.targets.get(text(a, "target")?).filter(|v| visible(r, v, device)).ok_or(DENY)?;
    let choice = target["choices"].as_array().and_then(|xs| xs.iter()
        .find(|c| c["provider"] == a["provider"])).ok_or(DENY)?;
    let room = sessions::session(target, text(target, "id")?, choice, 0)?;
    let d = r.devices.get(device).ok_or(DENY)?;
    let generation = if tree && file_allowed(r, &room, device) {
        &d["fileGeneration"]
    } else if !tree && git_allowed(r, &room, device) {
        &d["gitGeneration"]
    } else {
        return Err(DENY.into());
    };
    sessions::check_root(h, r, &room)?;
    Ok((room, json!([d["ip"], d["link"], generation])))
}

pub(super) fn read(h: &Host, a: &Value, device: &str, epoch: u64, scope: (Value, Value)) -> R<Value> {
    let tree = match text(a, "kind")? {
        "tree" => true,
        "git" => false,
        _ => return Err(DENY.into()),
    };
    let project = text(&scope.0["workspace"], "project")?;
    let seat = Seat::default();
    let result = if tree {
        let dir = a["dir"].as_str().filter(|s| s.len() <= 4096).ok_or(DENY)?;
        workspace::view(&h.registry, project, &seat).and_then(|v| v.list(dir))
    } else {
        let git = |request: Value| crate::project::history::shared_read(&h.registry, project, &seat, &request);
        git(json!({"action":"status"})).and_then(|base| {
            // Older clients still render recent commits in the new chat sidebar.
            let commits = if a["statusOnly"] == true || base["empty"] == true { vec![] } else {
                let log = git(json!({"action":"log","ref":"","query":"","offset":0}))?;
                log["commits"].as_array().into_iter().flatten().take(6).map(|c|
                    json!({"subject":c["subject"],"author":c["author"],"date":c["date"]})).collect()
            };
            Ok(json!({"base":{"files":base["files"],"clipped":base["clipped"],"branch":base["branch"]},"commits":commits}))
        })
    };
    let r = h.remote.lock().unwrap();
    if r.ip.is_none() || r.epoch != epoch || authorize(h, &r, a, device)? != scope { return Err(DENY.into()); }
    result.map_err(|_| "공유 저장소를 확인할 수 없어요.".into())
}
