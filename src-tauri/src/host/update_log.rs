//! Local update diagnostics only. Accept static codes, never raw errors or payloads.
use std::{
    fs,
    io::{Seek, SeekFrom, Write},
    path::Path,
};
pub(crate) fn record(registry: &Path, event: &'static str, attempt: usize) {
    let path = registry.with_file_name("update.jsonl");
    let Ok(mut file) = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)
    else {
        return;
    };
    if file.try_lock().is_err() {
        return;
    }
    if file.metadata().is_ok_and(|m| m.len() >= 256 * 1024) {
        if file.set_len(0).is_err() {
            return;
        }
    }
    if file.seek(SeekFrom::End(0)).is_err() {
        return;
    }
    let line = serde_json::json!({"time_ms":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis(),"version":env!("CARGO_PKG_VERSION"),"pid":std::process::id(),"event":event,"retry":attempt});
    let _ = file.write_all(format!("{line}\n").as_bytes());
}
#[test]
fn bounded_records() {
    let t = tempfile::tempdir().unwrap();
    let path = t.path().join("update.jsonl");
    fs::write(&path, vec![0; 256 * 1024]).unwrap();
    record(&t.path().join("private.json"), "busy", 2);
    let data = fs::read_to_string(path).unwrap();
    assert!(!data.contains("private"));
    let v: serde_json::Value = serde_json::from_str(&data).unwrap();
    assert!(v["time_ms"].as_u64().unwrap() > 1_000_000_000_000);
    assert_eq!(v["retry"], 2);
    assert_eq!(v["event"], "busy");
}
