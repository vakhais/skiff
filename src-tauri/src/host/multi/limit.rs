//! A worker of a durable team whose plan is used up (docs/39, F9). What is
//! decided is stored in `result.limit`, by the run of the plan, before
//! anything follows from it: a restart neither asks again nor ends the wait.
//! The team stays `multi` meanwhile, so everything it owns stays reserved.
use super::*;
use super::super::queue::{handoff, passes, quota::{self, Facts, Step}, workers::{self, Agent, Say, Stopped}, FULL_ACCESS, SLOTS};

const HELD: &str = "사용 한도로 멈춘 워커가 있어 병합을 보류했습니다.";

pub(super) fn held(out: &mut Value, reason: &str) -> String {
    out["block"] = json!("limit");
    out.as_object_mut().map(|o| o.remove("waiting"));
    reason.into()
}
/// The run that stands for a run of the plan now.
fn last<'a>(out: &'a Value, run: &'a str) -> &'a str {
    out["attempts"][run].as_str().unwrap_or(run)
}
fn agent_of(turn: &Value) -> Agent {
    (turn["provider"].as_str().unwrap_or("").into(), turn["model"].as_str().unwrap_or("").into())
}
/// It was turned down and waits. Once it is to start it has another run.
pub(in crate::host) fn sleeps(out: &Value, run: &str) -> bool {
    let l = &out["limit"][run];
    l["decision"] == "wait" && l["run"] == last(out, run)
}
/// Its next run was stored, and the host ended before it began: it waited for
/// its plan or for a slot.
pub(super) fn owed(db: &rusqlite::Connection, out: &Value, original: &str, run: &str) -> R<bool> {
    if run == original || out["limit"][original]["run"] == run {
        return Ok(false);
    }
    db.query_row("SELECT NOT EXISTS(SELECT 1 FROM events WHERE run=?1)", [run], |r| r.get(0)).map_err(|e| e.to_string())
}

impl Host {
    /// Full access ended with the host it was given to. What still has to run
    /// in a team that met a limit does not take it along.
    pub(super) fn full_access_kept(&self, p: &Value, out: &mut Value, replies: &Value) -> R<()> {
        let full = |turn: &Value| turn["workspace"]["agent"] == true && turn["workspace"]["tier"] == 5;
        let left = p["workers"].as_array().into_iter().flatten().map(|w| &w["turn"]).filter(|t| replies.get(t["run"].as_str().unwrap_or("")).is_none());
        let any = left.chain(p["lanes"].as_array().into_iter().flatten().map(|l| &l["check"])).any(full);
        if any && out["boot"] != self.boot.as_str() { Err(held(out, FULL_ACCESS)) } else { Ok(()) }
    }
    /// The main says once what happens to a worker that was turned down.
    /// `Err`: the team stops here and keeps everything it has.
    pub(super) fn worker_limited(self: &Arc<Self>, id: &str, p: &Value, out: &mut Value, run: &str, replies: &Value) -> R<()> {
        let list = p["workers"].as_array().unwrap();
        let turn = &list.iter().find(|w| w["turn"]["run"] == run).ok_or("워커 구성 오류")?["turn"];
        let now = last(out, run).to_owned();
        if out["limit"][run]["run"] != now.as_str() {
            self.note_limit(out, run, turn, &now);
            self.multi_save(id, out)?;
        }
        match out["limit"][run]["decision"].as_str() {
            None => {}
            // Its reservation goes on, with the chances it has left.
            Some("wait") => return Ok(()),
            Some(_) => return Err(held(out, HELD)),
        }
        let doubt = |h: &Self| workers::doubt_of(&h.store.lock().unwrap(), &now);
        if let Some(why) = doubt(self)? {
            return Err(held(out, why));
        }
        let team: Vec<Agent> = list.iter().map(|w| &w["turn"]).chain([&p["summary"]]).map(agent_of).collect();
        let agents = self.free_agents(&team, out["limit"][run]["provider"].as_str().unwrap_or(""));
        let clock = quota::clock(&self.store.lock().unwrap().db);
        let task = |w: &Value| w["turn"]["prompt"].as_str().unwrap_or("").chars().take(500).collect::<String>();
        let stopped = Stopped {
            goal: p["goal"].as_str().unwrap_or(""),
            task: turn["prompt"].as_str().unwrap_or(""),
            finished: list.iter().filter_map(|w| Some(json!({"task":task(w),"reply":replies.get(w["turn"]["run"].as_str()?)?}))).collect(),
            after: list.iter().filter(|w| w["after"].as_array().is_some_and(|a| a.contains(&json!(run)))).filter_map(|w| w["turn"]["prompt"].as_str()).collect(),
            minutes: out["limit"][run]["reset"].as_i64().map(|at| ((at - clock) / 60_000).max(0)),
            wait: true,
            agents: &agents,
        };
        // Without an answer, also because its own plan is used up, it holds.
        let mut say = Say::Hold;
        if stopped.open() {
            say = self.main_says(id, p, out, run, &stopped.question()).map_or(Say::Hold, |text| stopped.answer(&text));
        }
        if say != Say::Hold {
            if let Some(why) = doubt(self)? {
                return Err(held(out, why));
            }
        }
        let l = &mut out["limit"][run];
        l["decision"] = json!(match say { Say::Wait => "wait", Say::Hand(_) => "handoff", Say::Hold => "hold" });
        if let Say::Hand((provider, model)) = &say {
            out["agents"][run] = json!({"provider":provider,"model":model});
            out["attempts"][run] = json!(uuid::Uuid::new_v4().to_string());
        }
        self.multi_save(id, out)?;
        if say == Say::Hold { Err(held(out, HELD)) } else { Ok(()) }
    }
    fn note_limit(&self, out: &mut Value, run: &str, turn: &Value, now: &str) {
        let (clock, named) = {
            let db = &self.store.lock().unwrap().db;
            let clock = quota::clock(db);
            (clock, workers::named(db, now, clock))
        };
        if out["limit"][run].is_object() {
            let l = &mut out["limit"][run];
            (l["run"], l["named"], l["due"]) = (json!(now), json!(named), json!(clock));
            return;
        }
        let (provider, model) = agent_of(turn);
        let (answer, account) = self.plan_of(&provider, &model, clock);
        let reset = quota::reset_of(answer, named).ok();
        out["limit"][run] = json!({"provider":provider,"model":model,"account":account,"run":now,"named":named,"used":0,
            "reset":reset,"first":reset,"due":reset.map(|at| at + quota::SLACK)});
    }
    /// The run is stored before it starts. After a restart its answer counts,
    /// and only without one is the question repeated.
    fn main_says(self: &Arc<Self>, id: &str, p: &Value, out: &mut Value, run: &str, question: &str) -> R<String> {
        if let Some(ask) = out["limit"][run]["ask"].as_str().map(str::to_owned) {
            if let Some(text) = self.recovery_turn(&ask, out)? {
                return Ok(text);
            }
        } else {
            out["limit"][run]["ask"] = json!(uuid::Uuid::new_v4().to_string());
        }
        let ask = last(out, out["limit"][run]["ask"].as_str().unwrap_or("")).to_owned();
        self.multi_save(id, out)?;
        let mut turn = p["summary"].clone();
        (turn["run"], turn["session"], turn["prompt"]) = (json!(ask), json!(ask), json!(question));
        self.multi_start(id, p, out, &turn)?;
        self.multi_wait(id, &ask)
    }
    /// The first message of the agent that took a worker over.
    pub(super) fn taken_over(&self, out: &Value, run: &str, turn: &mut Value) -> R<Option<String>> {
        let to = &out["agents"][run];
        if !to.is_object() {
            return Ok(None);
        }
        (turn["provider"], turn["model"], turn["prior"]) = (to["provider"].clone(), to["model"].clone(), Value::Null);
        let store = self.store.lock().unwrap();
        let runs = workers::beside(&store.db, out["limit"][run]["run"].as_str().unwrap_or(run))?;
        handoff::brief_of(&store.db, turn["prompt"].as_str().unwrap_or(""), &runs).map(Some)
    }
    /// Gives a run to each worker whose plan is free again. `true`: one goes on.
    pub(super) fn wake(&self, id: &str, out: &mut Value) -> R<bool> {
        let runs: Vec<String> = out["limit"].as_object().into_iter().flatten().map(|x| x.0.clone()).filter(|r| sleeps(out, r)).collect();
        let mut any = false;
        for run in runs {
            let l = out["limit"][&run].clone();
            let due = l["due"].as_i64().unwrap_or(0);
            let (clock, doubt) = {
                let store = self.store.lock().unwrap();
                (quota::clock(&store.db), workers::doubt_of(&store, l["run"].as_str().unwrap_or(""))?)
            };
            if clock < due {
                continue;
            }
            if let Some(why) = doubt {
                return Err(held(out, why));
            }
            let reset = l["reset"].as_i64().unwrap_or(0);
            let mut f = Facts { clock, reset, first: l["first"].as_i64().unwrap_or(0), used: l["used"].as_i64().unwrap_or(0),
                paid: l["waited"] == reset, named: l["named"].as_i64(), ..Default::default() };
            let step = quota::next(&f, None).or_else(|| {
                let (answer, account) = self.plan_of(l["provider"].as_str().unwrap_or(""), l["model"].as_str().unwrap_or(""), due);
                f.other = l["account"].as_str().zip(account.as_deref()).is_some_and(|(a, b)| a != b);
                quota::next(&f, Some(answer))
            });
            let l = &mut out["limit"][&run];
            match step {
                None | Some(Step::Stay | Step::Read) => l["due"] = json!(clock + quota::PAUSE),
                Some(Step::Wait { reset, cost }) => {
                    (l["reset"], l["due"], l["used"]) = (json!(reset), json!(reset + quota::SLACK), json!(f.used + i64::from(cost)));
                }
                Some(Step::End { over, reset, .. }) => {
                    l["over"] = json!(over);
                    if reset.is_some() { l["reset"] = json!(reset); }
                    return Err(held(out, HELD));
                }
                Some(Step::Start) => {
                    let next = json!(uuid::Uuid::new_v4().to_string());
                    (l["used"], l["waited"], l["next"]) = (json!(f.used + 1), json!(reset), next.clone());
                    out["attempts"][&run] = next;
                    out.as_object_mut().map(|o| o.remove("waiting"));
                    any = true;
                }
            }
            self.multi_save(id, out)?;
        }
        Ok(any)
    }
    /// Nothing is left to do before a plan is free again. Holds no slot.
    pub(super) fn multi_rest(&self, id: &str, out: &mut Value) -> R<()> {
        loop {
            #[cfg(test)]
            self.cut();
            going(&self.store.lock().unwrap().db, id)?;
            if self.wake(id, out)? {
                return Ok(());
            }
            if out["waiting"] != true {
                out["waiting"] = json!(true);
                self.multi_save(id, out)?;
            }
            thread::sleep(Duration::from_secs(1));
        }
    }
    /// What finds no slot, or its folder still taken, waits like a request does. A reservation ends
    /// meanwhile as it would before.
    pub(super) fn multi_start(self: &Arc<Self>, id: &str, p: &Value, out: &mut Value, turn: &Value) -> R<()> {
        let run = turn["run"].as_str().unwrap_or("");
        let line = super::super::InLine::new(self, run);
        self.multi_line(id, p, out, turn, &line)?;
        // A stop just before it started found no run to end.
        if line.stopped() { self.cancel_run(run); }
        Ok(())
    }
    fn multi_line(self: &Arc<Self>, id: &str, p: &Value, out: &mut Value, turn: &Value, line: &super::super::InLine) -> R<()> {
        // Its changes are applied by then, so the grant is not asked again.
        let allowed = |h: &Self, out: &Value| if out["phase"] == "synthesis" { Ok(()) } else { h.origin_allows(p) };
        let mut turn = turn.clone();
        turn["slot"] = json!(true);
        if !out["limit"].is_object() {
            allowed(self, out)?;
            match self.multi_turn(id, p, &turn) {
                Err(e) if passes(&e) => {}
                done => return done,
            }
        }
        loop {
            #[cfg(test)]
            self.cut();
            let (free, clock) = {
                let store = self.store.lock().unwrap();
                going(&store.db, id)?;
                let free = self.used_slots(&self.running.lock().unwrap()) < SLOTS;
                (free, quota::clock(&store.db))
            };
            let own = out["limit"].as_object_mut().into_iter().flat_map(|l| l.values_mut()).find(|l| l["next"] == turn["run"]);
            if let Some(l) = own.filter(|l| quota::expired(l["first"].as_i64().unwrap_or(0), clock)) {
                l["over"] = json!("expired");
                return Err(held(out, HELD));
            }
            if line.stopped() { return Err(STOPPED.into()); }
            if free {
                allowed(self, out)?;
                match self.multi_turn(id, p, &turn) {
                    Err(e) if passes(&e) => {}
                    done => return done,
                }
            }
            thread::sleep(Duration::from_millis(250));
        }
    }
    /// Ends the thread of a team the way a crash of the host does. `test-hold`
    /// keeps it here for as long as it is set.
    #[cfg(test)]
    pub(super) fn cut(&self) {
        let set = |key: &str| self.store.lock().unwrap().db.query_row("SELECT 1 FROM meta WHERE key=?1", [key], |_| Ok(())).is_ok();
        while set("test-hold") {
            thread::sleep(Duration::from_millis(10));
        }
        assert!(!set("test-cut"), "cut off by the test");
    }
}

#[cfg(test)]
mod tests;
