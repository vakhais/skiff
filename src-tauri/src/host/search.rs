//! Literal search in conversations and the bounded read of a place it found.
//! Nothing here starts a provider, and nothing found is given to one. Callers
//! decide what may be read before they come here: the local window reads its own
//! transcript, `remote::find` the turns that are shared with a paired device.
//!
//! A place is {session, pos | run, part, version, at}. `at` counts UTF-16 units
//! of the original text, like the window does.
use super::*;
use std::collections::VecDeque;

#[cfg(test)]
mod tests;

type R<T> = Result<T, String>;
pub(super) const INVALID: &str = "검색 요청을 확인할 수 없습니다.";
pub(super) const CHANGED: &str = "원문이 변경됐거나 더 이상 볼 수 없습니다.";
/// The most one passage returns, in UTF-8 bytes.
pub(super) const PASSAGE: usize = 24 * 1024;
/// The most places one page returns.
const PAGE: u64 = 200;

/// Folds case one character at a time, so that every place keeps its offset.
/// A letter whose other case has another length stays what it is.
fn fold(text: &str) -> String {
    text.chars()
        .map(|c| {
            let mut low = c.to_lowercase();
            match (low.next(), low.next()) {
                (Some(l), None) if l.len_utf16() == c.len_utf16() => l,
                _ => c,
            }
        })
        .collect()
}

// Hangul, digits and punctuation cannot be produced by a case change.
// A literal query need not allocate a lowercase copy of every response.
pub(super) fn literal(query: &str) -> bool {
    query.chars().all(|c| {
        c.is_ascii() && !c.is_ascii_alphabetic()
            || matches!(c, '\u{1100}'..='\u{11ff}' | '\u{3130}'..='\u{318f}' | '가'..='힣')
    })
}

pub(super) struct Term(String, u64, bool);
impl Term {
    pub(super) fn new(a: &Value) -> R<Self> {
        let text = a["text"].as_str().filter(|s| !s.trim().is_empty() && s.len() <= 1024).ok_or(INVALID)?;
        Ok(Self(fold(text), text.encode_utf16().count() as u64, literal(text)))
    }
    /// Offsets of all separate occurrences.
    pub(super) fn places(&self, text: &str) -> Vec<u64> {
        let folded;
        let text = if self.2 {
            text
        } else {
            folded = fold(text);
            &folded
        };
        let (mut from, mut units) = (0, 0);
        text.match_indices(&self.0)
            .map(|(i, _)| {
                units += text[from..i].encode_utf16().count() as u64;
                from = i;
                units
            })
            .collect()
    }
    pub(super) fn units(&self) -> u64 {
        self.1
    }
}

/// Identifies what a place was found in. Not a secret and not a permission.
pub(super) fn version(text: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(text.as_bytes()).iter().take(12).map(|b| format!("{b:02x}")).collect()
}

/// A few words around a place, for a list of results.
pub(super) fn excerpt(text: &str, at: u64) -> String {
    let mut units = 0;
    let index = text
        .chars()
        .take_while(|c| {
            units += c.len_utf16() as u64;
            units <= at
        })
        .count();
    text.chars().skip(index.saturating_sub(45)).take(220).collect()
}

/// Counts every place but keeps one page of them: from `skip`, or the last page.
pub(super) struct Page {
    skip: Option<u64>,
    // A jump from global search can be much older than the last result page.
    // Resolve it while counting, without buffering all intervening positions.
    seek: Option<Value>,
    limit: usize,
    total: u64,
    items: VecDeque<Value>,
}
impl Page {
    pub(super) fn new(a: &Value) -> Self {
        Self {
            skip: a["skip"].as_u64(),
            seek: a.get("seek").filter(|v| v.is_object() && !a["skip"].is_u64()).cloned(),
            limit: a["limit"].as_u64().unwrap_or(PAGE).clamp(1, PAGE) as usize,
            total: 0,
            items: VecDeque::new(),
        }
    }
    pub(super) fn add(&mut self, term: &Term, text: &str, place: Value) {
        let found = term.places(text);
        if found.is_empty() {
            return;
        }
        if let Some(skip) = self.skip {
            // Beyond the retained page only the total count is needed.
            if self.items.len() == self.limit || self.total + found.len() as u64 <= skip {
                self.total += found.len() as u64;
                return;
            }
        }
        let mut place = place;
        place["version"] = json!(version(text));
        for at in found {
            let n = self.total;
            self.total += 1;
            if let Some(want) = &self.seek {
                let target = if place["pos"].is_u64() { &place["pos"] } else { &place["run"] };
                if target == &want["row"] && (want["part"].is_null() || want["part"] == place["part"])
                    && want["at"].as_u64().is_none_or(|i| i == at) {
                    self.items.clear();
                    self.skip = Some(n);
                    self.seek = None;
                }
            }
            match self.skip {
                Some(skip) if n < skip || self.items.len() == self.limit => continue,
                None if self.items.len() == self.limit => {
                    self.items.pop_front();
                }
                _ => {}
            }
            let mut item = place.clone();
            item["at"] = json!(at);
            self.items.push_back(item);
        }
    }
    pub(super) fn done(self, term: &Term) -> Value {
        let first = match self.skip {
            Some(n) => n.min(self.total),
            None => self.total - self.items.len() as u64,
        };
        json!({"total":self.total,"first":first,"length":term.units(),"matches":self.items})
    }
}

/// The text of a message that is on screen. Tools, files, attachments and
/// instructions that came back are not part of it.
pub(super) fn parts(row: &Value) -> Vec<(String, &str)> {
    let mut out = vec![];
    for key in ["prompt", "text", "error"] {
        if let Some(text) = row[key].as_str().filter(|s| !s.is_empty() && (key != "error" || row["text"] != **s)) {
            out.push((key.to_string(), text));
        }
    }
    for item in row["steers"].as_array().into_iter().flatten().filter(|v| v["status"] != "returned") {
        if let (Some(id), Some(text)) = (item["id"].as_str(), item["text"].as_str()) {
            out.push((format!("steer:{id}"), text));
        }
    }
    out
}

/// The range of `part` in UTF-16 units, cut at character boundaries and at
/// `PASSAGE` bytes. With `version`, only the text the place was found in.
/// What goes to an agent is asked for with `guard`: `all` refuses a message
/// that shows a credential anywhere, `lines` one in the lines of the range.
/// The search of the user has none and reads the original as it is.
pub(super) fn passage(row: &Value, a: &Value) -> R<Value> {
    let part = a["part"].as_str().ok_or(INVALID)?;
    let (_, text) = parts(row).into_iter().find(|(name, _)| name == part).ok_or(CHANGED)?;
    let version = version(text);
    if a.get("version").is_some_and(|v| !v.is_null() && *v != version) {
        return Err(CHANGED.into());
    }
    if a["guard"] == "all" && tools::credential(text) {
        return Err(tools::SECRET.into());
    }
    let (from, to) = (a["from"].as_u64().unwrap_or(0), a["to"].as_u64().unwrap_or(u64::MAX));
    if from > to {
        return Err(INVALID.into());
    }
    let (mut units, mut out, mut start, mut end) = (0, String::new(), None, 0);
    let mut full = false;
    let mut first = 0;
    for (i, c) in text.char_indices() {
        let next = units + c.len_utf16() as u64;
        if units >= from && next <= to && !full {
            if out.len() + c.len_utf8() > PASSAGE {
                full = true;
            } else {
                if start.is_none() {
                    first = i;
                }
                start.get_or_insert(units);
                end = next;
                out.push(c);
            }
        }
        units = next;
    }
    if a["guard"] == "lines" && !out.is_empty() {
        let last = first + out.len();
        let top = text[..first].rfind('\n').map_or(0, |i| i + 1);
        let below = text[last..].find('\n').map_or(text.len(), |i| last + i);
        if tools::credential_near(&text[..top], &text[top..below]) {
            return Err(tools::SECRET.into());
        }
    }
    let start = start.unwrap_or(from.min(units));
    Ok(json!({"part":part,"version":version,"text":out,"from":start,"to":end.max(start),"size":units,"more":full}))
}

/// This computer's own transcript, up to `before`. The rows after it are in
/// memory of the window, which searches them itself.
pub(super) fn find(db: &Connection, session: &str, a: &Value) -> R<Value> {
    if transcript::gone(db, session)? {
        return Err(CHANGED.into());
    }
    let term = Term::new(a)?;
    let before = a["before"].as_i64().filter(|n| *n >= 0).ok_or(INVALID)?;
    let mut page = Page::new(a);
    let asked = transcript::scan(db, session, before, |row| {
        for (part, text) in parts(&row.body) {
            page.add(&term, text, json!({"pos":row.pos,"part":part}));
        }
        true
    })?;
    Ok(with_repeats(page.done(&term), a, &asked))
}

// A later attempt can straddle the boundary between the loaded tail and
// the prefix. Return only ids the caller already supplied and we saw.
pub(super) fn with_repeats(mut result: Value, a: &Value, asked: &std::collections::BTreeSet<String>) -> Value {
    if let Some(first) = a["first"].as_array() {
        let repeats: Vec<_> = first.iter().take(256).filter_map(Value::as_str).filter(|id| asked.contains(*id)).collect();
        if !repeats.is_empty() {
            result["repeats"] = json!(repeats);
        }
    }
    result
}

/// One message of this computer's transcript.
pub(super) fn read(db: &Connection, session: &str, a: &Value) -> R<Value> {
    if transcript::gone(db, session)? {
        return Err(CHANGED.into());
    }
    let pos = a["pos"].as_i64().ok_or(INVALID)?;
    let body: Option<String> = db
        .query_row("SELECT body FROM session_messages WHERE session=?1 AND pos=?2", params![session, pos], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    let body: Value = serde_json::from_str(&body.ok_or(CHANGED)?).map_err(|e| e.to_string())?;
    let mut out = passage(&body, a)?;
    out["session"] = json!(session);
    out["pos"] = json!(pos);
    Ok(out)
}
