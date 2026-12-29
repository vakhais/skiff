use super::super::tests::host;
use super::*;

const SID: &str = "e666060a-587f-4846-a798-75a54fa457a6";
const ID: &str = "428f399e-82fd-4cdc-9b5d-d18e4ad8c282";
fn sample(h: &Host) -> Value {
    json!({"version":2,"botSync":1,"op":"catalog","targets":[],"history":[],
      "items":[{"id":SID,"scope":"b:a","home":true,"name":"Sample","botName":"Sample",
        "provider":"codex","instruction":"Test only"}],
      "schedules":[{"id":ID,"host":h.id,"scope":"b:a","topic":SID,
        "revision":"c6793498-e15c-40fc-9d26-779a8a9d918a","prompt":"sample","name":"Example",
        "rule":{"repeat":"interval","time":"09:00","minutes":10,"grace":180,"missed":"once","overlap":"queue"}}]})
}

#[test]
fn saves_a_single_claim_before_dispatch() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    let request = sample(&h);
    local(&h, request.clone()).unwrap();
    let due = h.remote.lock().unwrap().schedules[ID].next.unwrap();
    let claim = {
        let mut r = h.remote.lock().unwrap();
        assert!(!prepare(&h, &mut r, ID, due - 1).unwrap());
        assert!(prepare(&h, &mut r, ID, due).unwrap());
        let plan = &r.schedules[ID];
        assert_eq!(plan.next, Some(due + 600));
        plan.claim.clone().unwrap()
    };
    drop(h);
    let h = host(dir.path());
    local(&h, request).unwrap();
    let r = h.remote.lock().unwrap();
    assert_eq!(r.schedules[ID].claim, Some(claim.clone()));
    assert_eq!(r.rooms[&claim.session]["scheduledAt"], due * 1000);
    assert_eq!(r.rooms.len(), 2);
}

#[test]
fn republishing_a_removed_one_shot_does_not_issue_it_twice() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    let mut request = sample(&h);
    let rule = &mut request["schedules"][0]["rule"];
    rule["repeat"] = json!("once");
    rule["date"] = json!("2032-06-14");
    local(&h, request.clone()).unwrap();
    let mut r = h.remote.lock().unwrap();
    let due = r.schedules[ID].next.unwrap();
    prepare(&h, &mut r, ID, due).unwrap();
    let sid = r.schedules[ID].claim.as_ref().unwrap().session.clone();
    drop(r);
    let mut removed = request.clone();
    removed["schedules"] = json!([]);
    local(&h, removed).unwrap();
    drop(h);
    let h = host(dir.path());
    request["schedules"][0]["revision"] = json!(uuid::Uuid::new_v4().to_string());
    local(&h, request).unwrap();
    let mut r = h.remote.lock().unwrap();
    assert!(r.schedules[ID].next.is_none());
    assert!(!prepare(&h, &mut r, ID, due + 5).unwrap());
    assert!(r.rooms.contains_key(&sid));
    assert_eq!(r.rooms.len(), 2);
}

#[test]
fn five_ticks_queued_behind_a_manual_run_survive_restart_as_one() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    let mut a = sample(&h);
    a["items"][0]["routineId"] = json!(ID);
    a["items"][0]["runAt"] = json!(now() * 1000);
    local(&h, a.clone()).unwrap();
    h.store
        .lock()
        .unwrap()
        .db
        .execute(
            "INSERT INTO active_turns(run,session,command) VALUES('manual',?1,'typed')",
            [SID],
        )
        .unwrap();
    let mut r = h.remote.lock().unwrap();
    let due = r.schedules[ID].next.unwrap();
    assert_eq!(active(&h, &r, ID).unwrap(), [("manual".to_owned(), false)]);
    for i in 0..5 {
        prepare(&h, &mut r, ID, due + i * 600).unwrap();
        assert!(r.schedules[ID].claim.is_none());
    }
    let batch = Batch {
        first: due,
        at: due + 2400,
        count: 5,
    };
    assert_eq!(r.schedules[ID].waiting, [batch.clone()]);
    drop(r);
    drop(h);
    let h = host(dir.path());
    local(&h, a).unwrap();
    let mut r = h.remote.lock().unwrap();
    prepare(&h, &mut r, ID, due + 2440).unwrap();
    assert_eq!(r.schedules[ID].claim.as_ref().unwrap().batch, batch);
    assert_eq!(r.schedules[ID].next, Some(due + 3000));
    assert!(r.schedules[ID].waiting.is_empty());
    assert_eq!(r.rooms.len(), 2);
}

fn plan(h: &Arc<Host>) -> Schedule {
    local(h, sample(h)).unwrap();
    h.remote.lock().unwrap().schedules[ID].clone()
}

#[test]
fn calendar_uses_the_hosts_wall_time_and_skips_weekends() {
    let db = Connection::open_in_memory().unwrap();
    let at = |stamp: &str| -> i64 {
        db.query_row("SELECT unixepoch(?1,'utc')", [stamp], |row| row.get(0))
            .unwrap()
    };
    let friday = at("2026-12-25 09:00:00");
    let mut spec =
        json!({"time":"09:00","repeat":"weekdays","grace":180,"overlap":"queue","missed":"once"});
    let rule = |s: &Value| -> Rule { serde_json::from_value(s.clone()).unwrap() };
    assert_eq!(rule(&spec).first(&db, friday - 1).unwrap(), friday);
    assert_eq!(
        rule(&spec).first(&db, friday).unwrap(),
        at("2026-12-28 09:00:00")
    );
    spec["repeat"] = json!("weekly");
    spec["weekday"] = json!(5);
    assert_eq!(
        rule(&spec).first(&db, friday).unwrap(),
        at("2027-01-01 09:00:00")
    );
    spec["weekday"] = json!(7);
    assert!(rule(&spec).first(&db, friday).is_err());
    spec["repeat"] = json!("daily");
    assert_eq!(
        rule(&spec).first(&db, friday).unwrap(),
        at("2026-12-26 09:00:00")
    );
    spec["repeat"] = json!("once");
    spec["date"] = json!("2028-02-29");
    assert_eq!(
        rule(&spec).first(&db, friday).unwrap(),
        at("2028-02-29 09:00:00")
    );
    assert_eq!(rule(&spec).after(&db, friday).unwrap(), None);
    spec["date"] = json!("2027-02-29");
    assert!(rule(&spec).first(&db, friday).is_err());
    spec["repeat"] = json!("interval");
    for n in [-1, 0, 1441] {
        spec["minutes"] = json!(n);
        assert!(rule(&spec).first(&db, friday).is_err());
    }
    spec["minutes"] = json!(1);
    for time in ["25:00", "08:61", "ab:30", "0:00", "1시"] {
        spec["time"] = json!(time);
        assert!(rule(&spec).first(&db, friday).is_err());
    }
}

#[test]
fn recovery_filters_expired_ticks_before_coalescing_and_never_rewinds() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    let p = plan(&h);
    let s = h.store.lock().unwrap();
    let at = p.next.unwrap() + 600 * 1_000_000 + 15;
    for (policy, n) in [(Missed::Once, 1), (Missed::Each, 3), (Missed::Skip, 1)] {
        let mut current = p.clone();
        current.spec.rule.missed = policy;
        current.spec.rule.grace = 30;
        current.collect(&s.db, at, false).unwrap();
        assert_eq!(current.waiting.len(), n);
        assert_eq!(current.next, Some(at + 585));
        let last = current.waiting.back().unwrap();
        assert_eq!(last.at, at - 15);
        if policy == Missed::Once {
            assert_eq!((last.first, last.count), (at - 1215, 3));
        }
        let saved = current.clone();
        current.collect(&s.db, at - 1, false).unwrap();
        assert_eq!(current, saved);
    }
    let mut missed = p;
    missed.spec.rule.missed = Missed::Skip;
    missed.collect(&s.db, at + 60, false).unwrap();
    assert!(missed.waiting.is_empty() && missed.notice.is_some());
}

#[test]
fn occupied_routine_groups_ticks_or_skips_or_runs_separately() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    let p = plan(&h);
    let start = p.next.unwrap();
    let s = h.store.lock().unwrap();
    for (policy, n) in [
        (Overlap::Queue, 1),
        (Overlap::Replace, 1),
        (Overlap::Skip, 0),
        (Overlap::Parallel, 5),
    ] {
        let mut current = p.clone();
        current.spec.rule.overlap = policy;
        for i in 0..5 {
            current.collect(&s.db, start + i * 600, true).unwrap();
        }
        assert_eq!(current.waiting.len(), n);
        if n == 1 {
            assert_eq!(
                current.waiting[0],
                Batch {
                    first: start,
                    at: start + 2400,
                    count: 5
                }
            );
        }
        if n == 0 {
            assert!(current.notice.is_some())
        }
    }
}

#[test]
fn old_catalog_or_unlinked_or_foreign_sources_cannot_arm_or_wipe_a_clock() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    let mut a = sample(&h);
    a["schedules"][0]["host"] = json!("another");
    assert!(local(&h, a).is_err());
    for key in ["scope", "root", "blocked"] {
        let mut a = sample(&h);
        match key {
            "scope" => a["schedules"][0]["scope"] = json!("b:other"),
            "root" => {
                a["schedules"][0]["root"] = json!("detached");
                a["schedules"][0]["projectScope"] = json!("p:demo");
            }
            _ => a["items"][0]["blocked"] = json!(true),
        }
        local(&h, a).unwrap();
        assert!(h.remote.lock().unwrap().schedules.is_empty());
    }
    let p = plan(&h);
    let mut a = sample(&h);
    a.as_object_mut().unwrap().remove("schedules");
    assert!(local(&h, a).is_err());
    let mut a = sample(&h);
    a["items"][0]["blocked"] = json!(true);
    local(&h, a.clone()).unwrap();
    tick(&h, p.next.unwrap()).unwrap();
    let r = h.remote.lock().unwrap();
    assert_eq!(r.rooms.len(), 1);
    assert_eq!(r.schedules[ID].notice.as_deref(), Some(BLOCKED));
    drop(r);
    a["schedules"] = json!([]);
    local(&h, a).unwrap();
    assert!(h.remote.lock().unwrap().schedules.is_empty());
}

#[test]
fn a_committed_command_survives_crash_without_resending_or_exposing_private_fields() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    let due = plan(&h).next.unwrap();
    let mut r = h.remote.lock().unwrap();
    prepare(&h, &mut r, ID, due).unwrap();
    let c = r.schedules[ID].claim.clone().unwrap();
    let summary = sessions::summary(&r, &c.session, &r.rooms[&c.session], "peer");
    for field in [
        "scheduledAt",
        "routineId",
        "scheduleCommand",
        "instruction",
        "scheduleError",
    ] {
        assert!(summary.get(field).is_none(), "{field}");
    }
    drop(r);
    let store = h.store.lock().unwrap();
    store
        .db
        .execute(
            "INSERT INTO commands(id,kind,at,device) VALUES(?1,'turn',?2,'local')",
            params![c.command, due],
        )
        .unwrap();
    store
        .db
        .execute(
            "INSERT INTO events(session,run,at,body) VALUES(?1,'run',?2,'{\"prompt\":\"sample\"}')",
            params![c.session, due],
        )
        .unwrap();
    store
        .db
        .execute(
            "INSERT INTO active_turns(run,session,command) VALUES('run',?1,?2)",
            params![c.session, c.command],
        )
        .unwrap();
    drop(store);
    drop(h);
    let h = host(dir.path());
    tick(&h, due + 1).unwrap();
    tick(&h, due + 2).unwrap();
    let r = h.remote.lock().unwrap();
    assert!(r.schedules[ID].claim.is_none() && r.schedules[ID].notice.is_none());
    let mut actual = [sessions::summary(
        &r,
        &c.session,
        &r.rooms[&c.session],
        "local",
    )];
    results(&h.store.lock().unwrap().db, &mut actual).unwrap();
    assert_eq!(actual[0]["scheduleResult"]["status"], "중단");
    assert_eq!(r.rooms.len(), 2);
    assert_eq!(
        h.store
            .lock()
            .unwrap()
            .db
            .query_row(
                "SELECT count(*) FROM events WHERE session=?1 AND json_type(body,'$.prompt')='text'",
                [c.session],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
        1
    );
}
