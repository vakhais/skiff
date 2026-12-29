//! The planner and the final application check read the same instructions.
//! Never rewrite the actual message, the saved request or the model input.
//! tests/team-intent.json also runs against prototype/team.js.
use regex::Regex;
use std::{borrow::Cow, sync::LazyLock};

/// Remove a restriction on *further* delegation only when a separate
/// instruction names the first-level workers. A standalone veto still wins.
pub(super) fn outer_team(text: &str) -> Cow<'_, str> {
    if !text.contains("하위") {
        return Cow::Borrowed(text);
    }
    static CHILD: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"하위\s*워커(?:를|는|도)?\s*(?:없이|(?:만들|쓰|사용하|생성하)지\s*(?:마|말고|말아))",
        )
        .unwrap()
    });
    static PARENT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"워커(?:에게|한테|(?:를|는)?\s*(?:[1-5]|한|두|세|네|다섯)\s*[명개])|(?:[1-5]|한|두|세|네|다섯)\s*[명개]의?\s*워커").unwrap()
    });
    let outer = CHILD.replace_all(text, " ");
    if PARENT.is_match(&outer) {
        outer
    } else {
        Cow::Borrowed(text)
    }
}

pub(super) fn routing_preamble(text: &str) -> bool {
    static PREAMBLE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)워커|하위\s*에이전트|병렬\s*작업|^\s*(?:(?:이\s*)?(?:일|작업)(?:을|은)?\s*)?(?:둘|셋|넷|다섯|(?:[0-9]+|두|세|네|다섯)\s*(?:개|갈래|부분))(?:으)?로\s*(?:나눕|나눠|나누|분담|분배)|(?:\d+|한|두|세|네|다섯)\s*(?:명|개\s*작업)|(?-u:\b)(?:workers?|subagents?)(?-u:\b)").unwrap()
    });
    PREAMBLE.is_match(text)
}

pub(super) fn main_only(text: &str) -> bool {
    static MENTION: LazyLock<Regex> = LazyLock::new(|| Regex::new(
        r"(?i)워커|에이전트|[명개]에게|[명개]한테|병렬|분배|맡겼|시켰|workers?|agents?"
    ).unwrap());
    static QUESTION: LazyLock<Regex> = LazyLock::new(|| Regex::new(
        r"(?i)(?:맡겼|시켰|했|나눴|썼|진행 중이|완료됐|끝났)(?:어|나요|니|지|나|어요)[?？.!…\s]*$|(?:누가|몇 명|어디까지)[^.!?]*[?？]\s*$|^\s*(?:why (?:did|are|were)|how many|who (?:is|did)|what are)\b"
    ).unwrap());
    static NEGATIVE: LazyLock<Regex> = LazyLock::new(|| Regex::new(
        r"(?i)(?:(?:[0-9]+|한|두|세|네|다섯)\s*명(?:에게|한테|을|은)?|(?:워커|에이전트)\s*(?:[0-9]+|한|두|세|네|다섯)\s*개(?:를|는)?)\s*(?:쓰지|시키지|맡기지|사용하지|배정하지|나누지)|\b(?:do not|don['’]t|never)\s+use\s+(?:\d+|one|two|three|four|five)\s+workers?\b"
    ).unwrap());
    if NEGATIVE.is_match(text) || (MENTION.is_match(text) && QUESTION.is_match(text)) {
        return true;
    }
    static NO_WORKERS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"워커(?:를|는|도)?\s*(?:(?:[1-5]|한|두|세|네|다섯)\s*[명개][을를은는도]?\s*)?(?:없이|쓰지|사용하지|만들지|생성하지)").unwrap()
    });
    static SOLO: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)혼자서|(?:^|[^가-힣])메인\s*(?:세션|에이전트)?\s*만|(?:위임|분배)\s*(?:없이|하지\s*마)|(?-u:\b)(?:no|without)\s+workers?(?-u:\b)|(?-u:\b)(?:do\s+not|don['’]t)\s+delegate(?-u:\b)").unwrap()
    });
    let outer = outer_team(text);
    NO_WORKERS.is_match(&outer) || SOLO.is_match(&outer)
}

/// Keep the subject for a new hold in the same sentence. Without both
/// markers of an earlier task, leave the original prohibition intact.
pub(super) fn current_merge(text: &str) -> Cow<'_, str> {
    if !text.contains("보류") {
        return Cow::Borrowed(text);
    }
    static PAST: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?:이전|지난번|기존|전)에?\s*(?:자동\s*)?병합(?:을|이|은)?\s*보류(?:했던|됐던|한|된)\s+(작업|변경|결과|수정|내용|코드|건|팀|요청)").unwrap()
    });
    PAST.replace_all(text, "병합 $1")
}

pub(super) fn hold_team_merge(text: &str) -> bool {
    static HOLD: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)병합.{0,6}(?:하지|금지|보류|말고)|(?-u:\b)(?:no|do\s+not|don['’]t|never)\s+merges?(?-u:\b)|(?-u:\b)without\s+merging(?-u:\b)").unwrap()
    });
    let current = current_merge(text);
    (current != text && current.contains("보류")) || HOLD.is_match(&current)
}
