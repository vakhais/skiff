//! Model options are facts about the executing computer. Only explicit choices
//! travel with a turn. Absence keeps the CLI's own configuration intact.
use serde_json::{json, Value};
use std::{
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};

pub(crate) const UNAVAILABLE: &str =
    "실행 컴퓨터에서 이 모델과 추론 강도를 사용할 수 없어요. 모델 메뉴에서 다시 선택하세요.";
pub(crate) const TTL: Duration = Duration::from_secs(300);

type Cache = Mutex<Option<(Instant, Value)>>;
static CODEX: Cache = Mutex::new(None);
static CLAUDE: Cache = Mutex::new(None);
static AGY: Cache = Mutex::new(None);

pub(super) fn invalidate(provider: &str) {
    let slot = match provider {
        "codex" => &CODEX,
        "claude" => &CLAUDE,
        "antigravity" => &AGY,
        _ => return,
    };
    *slot.lock().unwrap() = None;
}

pub(crate) fn catalog(registry: &std::path::Path, provider: &str) -> Result<Value, String> {
    // A scripted host must not start an installed CLI, even for discovery.
    // Never cache a test catalog across profiles.
    #[cfg(any(test, feature = "smoke"))]
    {
        let dir = registry.with_extension("fake");
        if dir.exists() {
            let list = std::fs::read(dir.join("models.json"))
                .ok()
                .and_then(|s| serde_json::from_slice::<Value>(&s).ok())
                .and_then(|mut v| v[provider].as_array_mut().map(std::mem::take))
                .ok_or(UNAVAILABLE)?;
            return Ok(Value::Array(if provider == "antigravity" {
                list.into_iter().map(variant).collect()
            } else {
                list
            }));
        }
    }
    #[cfg(not(any(test, feature = "smoke")))]
    let _ = registry;
    super::real()?;
    let (slot, load): (&Cache, fn() -> Result<Value, String>) = match provider {
        "codex" => (&CODEX, crate::codex::list_models),
        "claude" => (&CLAUDE, crate::claude::list_models),
        "antigravity" => (&AGY, crate::antigravity::list_models),
        _ => return Err("연결되지 않은 에이전트입니다.".into()),
    };
    // A concurrent worker can reuse this lookup. Never hold a session lock here.
    let mut value = slot.lock().unwrap();
    if let Some((at, list)) = value.as_ref() {
        if at.elapsed() < TTL {
            return Ok(list.clone());
        }
    }
    let list = load()?;
    if list.as_array().is_some_and(|a| !a.is_empty()) {
        *value = Some((Instant::now(), list.clone()));
    }
    Ok(list)
}

pub(crate) fn allowed(entries: &Value, id: &str, level: &str) -> bool {
    entries.as_array().is_some_and(|models| {
        models.iter().any(|m| {
            m["id"] == id
                && m["efforts"]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|e| e == level))
        })
    })
}

pub(super) fn verify(
    db: &std::path::Path,
    provider: &str,
    model: &str,
    level: &str,
) -> Result<(), String> {
    if matches!(provider, "codex" | "claude")
        && valid(level)
        && allowed(&catalog(db, provider)?, model, level)
    {
        return Ok(());
    }
    Err(UNAVAILABLE.into())
}

pub(crate) fn valid(s: &str) -> bool {
    matches!(
        s,
        "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
    )
}

pub(crate) fn options(mut model: Value, source: &Value, codex: bool) -> Value {
    let (levels, names) = if codex {
        (
            &source["supportedReasoningEfforts"],
            &["none", "minimal", "low", "medium", "high", "xhigh"][..],
        )
    } else {
        (
            &source["supportedEffortLevels"],
            &["low", "medium", "high", "xhigh", "max"][..],
        )
    };
    if let Some(items) = levels.as_array() {
        let levels: Vec<_> = names
            .iter()
            .copied()
            .filter(|level| {
                items
                    .iter()
                    .any(|v| (if codex { &v["reasoningEffort"] } else { v }) == *level)
            })
            .collect();
        if !levels.is_empty() {
            if let Some(default) = source["defaultReasoningEffort"]
                .as_str()
                .filter(|s| codex && levels.contains(s))
            {
                model["defaultEffort"] = json!(default);
            }
            model["efforts"] = json!(levels);
        }
    }
    model
}

/// Only an explicit choice in the user's instructions can change a worker.
pub(crate) fn mentioned(goal: &str, level: &str) -> bool {
    static EXTRA: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"(?:extra|x)[\s_-]*high|매우\s*높음|(?:엑스트라|엑스)\s*하이").unwrap()
    });
    let lower = goal.to_lowercase().replace("하이쿠", "haiku");
    let text = EXTRA.replace_all(&lower, "xhigh");
    let names: &[&str] = match level {
        "minimal" => &["최소"],
        "low" => &["낮음", "로우"],
        "medium" => &["중간", "미디엄"],
        "high" => &["높음", "하이"],
        "xhigh" => &[],
        "max" => &["최대", "맥스"],
        "none" => &["추론 없음"],
        _ => return false,
    };
    text.split(|c: char| !c.is_ascii_alphanumeric())
        .any(|s| s == level)
        || names.iter().any(|s| text.contains(s))
}

// AGY accepts a concrete ACP modelId, never an effort option. Only group
// verified families, and only advertise variants actually returned by ACP.
pub(crate) fn variant(mut model: Value) -> Value {
    let id = model["id"].as_str().unwrap_or_default();
    if let Some((family, level)) = id.rsplit_once('-') {
        let known = match family {
            "gemini-4-neon" | "gemini-helium" | "gemini-4-hydrogen" => {
                &["low", "medium", "high", "xhigh"][..]
            }
            "gemini-4-carbon" | "claude-opus-5-5" | "claude-sonnet-5-5" => {
                &["low", "medium", "high"][..]
            }
            _ => &[],
        };
        if known.contains(&level) {
            let info = json!({"family":family,"level":level});
            model["variant"] = info;
        }
    }
    model
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Exercise the production discovery path without submitting a user turn.
    /// Counts only, since names and IDs can come from a private provider.
    #[test]
    #[ignore = "requires all three installed CLIs and SKIFF_REAL_PROVIDERS=1"]
    fn installed_catalogs_match_the_picker_without_sending_a_turn() {
        super::super::real().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("registry.json");
        let mut missing = Vec::new();
        for provider in ["codex", "claude", "antigravity"] {
            invalidate(provider);
            let Ok(entries) = catalog(&db, provider) else {
                missing.push(provider);
                continue;
            };
            let models = entries.as_array().unwrap();
            let mut choices = std::collections::BTreeMap::<&str, usize>::new();
            for entry in models {
                let id = entry["id"].as_str().unwrap();
                assert!(crate::agent::valid_model(id));
                if provider == "antigravity" {
                    if let Some(family) = entry["variant"]["family"].as_str() {
                        assert!(valid(entry["variant"]["level"].as_str().unwrap()));
                        *choices.entry(family).or_default() += 1;
                    }
                } else if let Some(levels) = entry["efforts"].as_array() {
                    for level in levels {
                        assert!(verify(&db, provider, id, level.as_str().unwrap()).is_ok());
                    }
                    choices.insert(id, levels.len());
                }
            }
            let selectable = choices.values().filter(|&&n| n > 1).count();
            println!("{provider} models={} adjustable={selectable}", models.len());
            if selectable == 0 {
                missing.push(provider);
            }
        }
        assert!(missing.is_empty(), "no adjustable models for {missing:?}");
    }

    #[test]
    fn distinguish_high_and_extra_high_in_worker_requests() {
        for input in [
            "extra high",
            "EXTRA_HIGH",
            "x-high",
            "엑스하이",
            "매우 높음",
            "엑스트라 하이",
        ] {
            assert!(mentioned(input, "xhigh"), "{input}");
            assert!(!mentioned(input, "high"), "{input}");
        }
        assert!(mentioned("Opus 하이로", "high"));
        assert!(!mentioned("하이쿠", "high"));
    }

    #[test]
    fn options_are_scoped_ordered_and_never_guessed() {
        let m = options(
            json!({"id":"one"}),
            &json!({"supportedReasoningEfforts":[
            {"reasoningEffort":"high"},{"reasoningEffort":"low"},{"reasoningEffort":"low"},{"reasoningEffort":"max"}],
            "defaultReasoningEffort":"medium"}),
            true,
        );
        assert_eq!(m["efforts"], json!(["low", "high"]));
        assert!(m.get("defaultEffort").is_none());
        let list = json!([
            m,
            options(
                json!({"id":"two"}),
                &json!({"supportedEffortLevels":["medium","max"]}),
                false
            )
        ]);
        assert!(allowed(&list, "two", "max"));
        assert!(!allowed(&list, "one", "max"));
        assert!(!allowed(&list, "one", "medium"));
        assert_eq!(
            variant(json!({"id":"gemini-4-neon-xhigh"}))["variant"]["level"],
            "xhigh"
        );
        for id in [
            "fake-high",
            "gemini-4-carbon-xhigh",
            "gemini-pro-orchestrator-neon",
        ] {
            assert_eq!(variant(json!({"id":id})), json!({"id":id}));
        }
    }
}
