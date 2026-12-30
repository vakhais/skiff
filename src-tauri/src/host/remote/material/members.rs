//! The main can inspect a project's other checkouts without scheduling workers.
//! No arbitrary roots, shell, writes, private conversations or saved credentials.
use super::*;
use crate::project::{self, history};
use std::{collections::BTreeMap, path::PathBuf};

type Members = BTreeMap<String, (String, PathBuf)>;

fn permitted(h: &Host, who: &Asker) -> R<(Members, Value)> {
    if who.worker
        || who.parent.is_some()
        || who.workspace["agent"] != true
        || who.workspace["tier"].as_u64().unwrap_or(0) < 2
        || who.workspace["worktree"] == true
        || who.workspace["limited"] == true
        || who.workspace["files"].is_array()
        || project::agent_ceiling(&h.registry, who.project()).unwrap_or(0) < 2
    {
        return Err(GONE.into());
    }
    let r = h.remote.lock().unwrap();
    let readers = who.readers(&r)?;
    let mut grant = Value::Null;
    let group = family(h, &r, &h.store.lock().unwrap().db, who)?;
    let mut ids = group.repos;
    if !readers.is_empty() {
        let room = r.rooms.get(&who.session).ok_or(GONE)?;
        if room["workspace"]["project"] != who.project()
            || !room["parent"].is_null()
            || readers
                .iter()
                .any(|d| !file_allowed(&r, room, d) || !git_allowed(&r, room, d))
        {
            return Err(GONE.into());
        }
        grant = stamps(&r, room, &readers);
        let scope = group.scope.as_deref().ok_or(GONE)?;
        // Demand an explicitly published member in this exact group for every reader.
        ids.retain(|id| {
            r.targets.values().any(|t| {
                t["scope"] == scope && t["root"] == *id && readers.iter().all(|d| visible(&r, t, d))
            })
        });
    }
    let mut members = Members::new();
    for id in ids {
        if id == who.project() {
            continue;
        }
        let Ok(root) = project::root(&h.registry, &id) else {
            continue;
        };
        let Some(name) = root.file_name().and_then(|v| v.to_str()) else {
            continue;
        };
        members.insert(format!("repo:{id}"), (name.to_owned(), root));
    }
    Ok((members, grant))
}

pub(super) fn read(h: &Host, who: &Asker, a: &Value) -> R<Value> {
    let reference = a["ref"].as_str().ok_or(WRONG)?;
    let (members, grant) = permitted(h, who)?;
    if reference == "repositories" {
        let list: Vec<_> = members
            .iter()
            .map(|(key, (name, _))| json!({"name":name,"ref":key}))
            .collect();
        return Ok(json!({"repositories":list}));
    }
    let member = members.get(reference).ok_or(GONE)?;
    let root = &member.1;
    let path = a["path"].as_str().unwrap_or("");
    let offset = a["from"].as_u64().unwrap_or(0).min(8_388_608) as usize;
    if path.len() > 512 || (!path.is_empty() && !history::readable(path)) {
        return Err(GONE.into());
    }
    // Disk and Git operations never run under the daemon's store or sharing locks.
    let result = if a["file"] == true {
        if path.is_empty() || !history::tracked(root, &[path]).contains(path) {
            return Err(GONE.into());
        }
        let source = project::read_source(root, path).map_err(|_| GONE)?;
        let page: String = source.chars().skip(offset).take(4096).collect();
        let end = offset + page.chars().count();
        let next = (end < source.chars().count()).then_some(end);
        json!({"path":path,"text":page,"next":next})
    } else {
        history::member_files(root, path, offset).map_err(|_| GONE)?
    };
    let (current, now) = permitted(h, who)?;
    if current.get(reference) != Some(member) || now != grant {
        return Err(GONE.into());
    }
    Ok(result)
}
