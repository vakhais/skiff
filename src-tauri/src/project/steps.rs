//! Test builds only: which processes the product started for a project
//! folder, and when each ended. How long a merge takes depends on the load of
//! the computer. Whether it still goes on does not.
use std::{
    path::Path,
    sync::Mutex,
    time::{Duration, Instant},
};

struct Entry {
    dir: String,
    what: String,
    began: Instant,
    took: Option<Duration>,
}
static LOG: Mutex<Vec<Entry>> = Mutex::new(Vec::new());

pub(crate) struct Step(usize);
pub(super) fn begin(dir: &Path, what: impl Into<String>) -> Step {
    let mut log = LOG.lock().unwrap();
    log.push(Entry { dir: dir.to_string_lossy().into_owned(), what: what.into(), began: Instant::now(), took: None });
    Step(log.len() - 1)
}
impl Drop for Step {
    fn drop(&mut self) {
        if let Ok(mut log) = LOG.lock() {
            let entry = &mut log[self.0];
            entry.took = Some(entry.began.elapsed());
        }
    }
}

static RAN: Mutex<Vec<String>> = Mutex::new(Vec::new());
/// Also a process that is over at once, only for `count`.
pub(super) fn ran(dir: &Path) {
    RAN.lock().unwrap().push(dir.to_string_lossy().into_owned());
}
/// How many processes there were so far for the test in `root`.
pub(crate) fn count(root: &Path) -> usize {
    let name = root.file_name().unwrap().to_string_lossy().into_owned();
    RAN.lock().unwrap().iter().filter(|d| d.contains(&name)).count() + LOG.lock().unwrap().iter().filter(|e| e.dir.contains(&name)).count()
}

type Act = Box<dyn FnMut(&str) -> bool + Send>;
static ACTS: Mutex<Vec<(std::path::PathBuf, Act)>> = Mutex::new(Vec::new());
/// Asks `act` at every named point of a write to a folder below `dir`. `false`:
/// the host is gone at that point, and nothing after it happens.
pub(crate) fn act(dir: &Path, act: impl FnMut(&str) -> bool + Send + 'static) {
    let mut all = ACTS.lock().unwrap();
    all.retain(|a| a.0 != dir);
    all.push((dir.to_owned(), Box::new(act)));
}
pub(crate) fn point(dir: &Path, name: &str) -> bool {
    // Not under the lock: an act may wait for another write.
    let mine = {
        let mut all = ACTS.lock().unwrap();
        all.iter().position(|a| dir.starts_with(&a.0)).map(|i| all.swap_remove(i))
    };
    let Some((at, mut act)) = mine else { return true };
    let on = act(name);
    let mut all = ACTS.lock().unwrap();
    // Another one may have been set meanwhile.
    if !all.iter().any(|a| a.0 == at) { all.push((at, act)); }
    on
}

static LIMITS: Mutex<Vec<(std::path::PathBuf, Duration)>> = Mutex::new(Vec::new());
/// Whoever works for the registry `db` waits only so long.
pub(crate) fn short(db: &Path, limit: Duration) {
    let mut limits = LIMITS.lock().unwrap();
    limits.retain(|(path, _)| path != db);
    limits.push((db.to_owned(), limit));
}
pub(crate) fn limit(db: &Path, usual: Duration) -> Duration {
    LIMITS.lock().unwrap().iter().find(|l| l.0 == db).map_or(usual, |l| l.1)
}

/// Without a process that starts or ends and without a new stage for this
/// long, the work is stuck. It covers one process, not the whole run: the
/// product itself gives up on a Git query after 12 seconds.
const STILL: Duration = Duration::from_secs(30);
/// A run of these tests needs far fewer. More means that it goes in circles.
const MOST: usize = 600;

/// Waits until `stage` says that it is over. `root` is the test's own
/// temporary folder: its name is in every path that belongs to the test.
pub(crate) fn wait<T>(root: &Path, mut stage: impl FnMut() -> (String, Option<T>)) -> T {
    let name = root.file_name().unwrap().to_string_lossy().into_owned();
    let mine = || {
        let log = LOG.lock().unwrap();
        let rows: Vec<_> = log.iter().filter(|e| e.dir.contains(&name)).map(|e| (e.began, e.what.clone(), e.took)).collect();
        rows
    };
    let start = Instant::now();
    let (first, mut seen, mut moved, mut stages) = (mine().len(), (0, 0, String::new()), start, Vec::new());
    loop {
        let (now, over) = stage();
        let rows = mine();
        let next = (rows.len(), rows.iter().filter(|r| r.2.is_some()).count(), now);
        if next != seen {
            if next.2 != seen.2 {
                stages.push(format!("{:>6} ms  {} processes  {}", start.elapsed().as_millis(), next.0 - first, next.2));
            }
            (seen, moved) = (next, Instant::now());
        }
        let report = |why: &str| {
            let last: Vec<_> = rows.iter().rev().take(12).rev().map(|(began, what, took)| {
                format!("{:>6} ms  {what}  {}", began.saturating_duration_since(start).as_millis(),
                    took.map_or("still running".into(), |t| format!("{} ms", t.as_millis())))
            }).collect();
            format!("{why} after {} ms\nstages:\n{}\nlast processes:\n{}", start.elapsed().as_millis(), stages.join("\n"), last.join("\n"))
        };
        if let Some(over) = over {
            assert_eq!(seen.0, seen.1, "{}", report("a process was left"));
            println!("{}\nslowest process {} ms", report("over"), rows.iter().filter_map(|r| r.2).max().unwrap_or_default().as_millis());
            return over;
        }
        assert!(moved.elapsed() < STILL, "{}", report("nothing moved"));
        assert!(seen.0 - first < MOST, "{}", report("goes in circles"));
        std::thread::sleep(Duration::from_millis(25));
    }
}
