//! Text that shows a credential in one of the usual forms: a header, a
//! connection string, an assignment, a known key format. A match keeps the text
//! from being quoted to an agent. No match is no proof that there is none.
//! Prose and code about tokens or passwords have to stay usable, so a name
//! alone never counts, only a name with something that looks like its value.

/// Names whose value may be any word.
const PASSWORDS: &[&str] = &[
    "password", "passwd", "pwd", "passphrase", "비밀번호", "패스워드", "암호", "パスワード", "密码", "密碼", "contraseña",
];
/// Names that ordinary text uses as well, so the value has to look like a key.
const KEYS: &[&str] = &[
    "token", "secret", "api_key", "apikey", "api-key", "api key", "access_key", "accesskey", "access-key", "access key",
    "private_key", "privatekey", "private-key", "secret_key", "secretkey", "secret-key", "secret key", "credential", "credentials",
    "sessionid", "토큰", "인증키", "시크릿", "api 키", "액세스 키", "トークン", "令牌", "密钥",
];
const PREFIXES: &[&str] = &[
    "ghp_", "gho_", "ghs_", "ghu_", "ghr_", "github_pat_", "glpat-", "xoxa-", "xoxb-", "xoxp-", "xapp-", "sk-ant-", "sk-proj-",
    "sk_live_", "rk_live_",
];
/// Values that say something about the field instead of filling it.
const WORDS: &[&str] = &[
    "string", "str", "&str", "option", "bool", "boolean", "number", "int", "integer", "text", "varchar", "none", "null", "nil",
    "undefined", "true", "false", "yes", "no", "required", "optional", "missing", "empty", "changed", "expired", "invalid",
    "valid", "redacted", "hidden", "masked", "unset", "include", "omit", "same-origin", "token", "password", "secret",
    "없음", "있음", "필수", "선택", "만료", "변경", "숨김", "제외", "완료",
];
/// What a value in source code usually starts from.
const CODE: &[&str] = &[
    "process", "os", "env", "self", "this", "req", "request", "config", "ctx", "settings", "import", "options", "args", "params",
    "secrets", "vars", "data",
];

fn marked(c: char) -> bool {
    c.is_ascii_digit() || "_!@#$%^*+=~".contains(c)
}
/// Looks made up by a machine, or by somebody who was asked for a digit.
fn opaque(v: &str, least: usize) -> bool {
    v.len() >= least && v.is_ascii() && v.chars().any(marked) && !v.chars().all(|c| c.is_ascii_digit() || ".-~%".contains(c))
}
fn placeholder(v: &str) -> bool {
    v.is_empty()
        || v.starts_with(['<', '$', '{', '%', '[', '(', '…'])
        || v.chars().all(|c| "*x.-•?_".contains(c))
        || WORDS.contains(&v)
        || v.contains("://")
        || code(v)
}
fn code(v: &str) -> bool {
    let end = v.find(|c: char| !(c.is_alphanumeric() || c == '_')).unwrap_or(v.len());
    end > 0 && (v[end..].starts_with(['(', '[']) || v[end..].starts_with("::") || v[end..].starts_with('.') && CODE.contains(&&v[..end]))
}
const QUOTES: [char; 6] = ['"', '\'', '`', '\\', '*', ' '];

/// The value at the start of `rest`, whether it was quoted, and what follows.
fn value(rest: &str) -> (&str, bool, &str) {
    let start = rest.trim_start();
    let v = start.trim_start_matches(QUOTES);
    let quoted = v.len() < start.len();
    let end = v.find(|c: char| c.is_whitespace() || "\"'`\\,;&)}]<>".contains(c)).unwrap_or(v.len());
    (v[..end].trim_end_matches(['.', ':', '*']), quoted, &v[end..])
}
fn assigned(line: &str, key: &str, password: bool) -> bool {
    line.match_indices(key).any(|(at, _)| {
        let rest = line[at + key.len()..].trim_start_matches(|c: char| c.is_ascii_digit());
        // --token VALUE
        let word = line[..at].rfind(char::is_whitespace).map_or(0, |i| i + 1);
        if line[word..at].trim_start_matches(QUOTES).starts_with("--") && rest.starts_with(' ') {
            let (v, _, _) = value(rest);
            return !v.starts_with('-') && !placeholder(v) && (password || opaque(v, 6));
        }
        let named = rest.trim_start_matches(|c: char| QUOTES.contains(&c) || c == ']' || c == '\t');
        let Some(sep) = named.chars().next().filter(|c| matches!(c, '=' | ':' | '：' | '＝')) else { return false };
        let mut after = &named[sep.len_utf8()..];
        // := and => assign, == and :: do not.
        after = match (sep, after.chars().next()) {
            (':', Some('=')) | ('=', Some('>')) => &after[1..],
            (':', Some(':')) | ('=', Some('=')) => return false,
            _ => after,
        };
        let (v, quoted, next) = value(after);
        if placeholder(v) || key == "pwd" && (v.starts_with('/') || v.get(1..2) == Some(":")) {
            return false;
        }
        let digits = v.chars().all(|c| c.is_ascii_digit());
        let sole = quoted && next.starts_with(['"', '\'', '`', '\\'])
            || next.starts_with(['&', ';'])
            || !next.chars().any(char::is_alphanumeric);
        if digits {
            return if password { sole || v.len() >= 4 } else { v.len() >= 10 };
        }
        // KEY=value, as in a shell, an .env file or a query.
        if sep == '=' && rest.starts_with('=') && !after.starts_with(char::is_whitespace) {
            return true;
        }
        if password {
            sole || opaque(v, 4)
        } else {
            opaque(v, 6) || sole && (quoted && v.len() >= 8 || v.len() >= 20)
        }
    })
}
fn header<'a>(line: &'a str, name: &str) -> impl Iterator<Item = &'a str> {
    let ends: Vec<usize> = line
        .match_indices(name)
        .filter(|(at, _)| !line[..*at].ends_with(char::is_alphanumeric))
        .map(|(at, _)| at + name.len())
        .collect();
    ends.into_iter().filter_map(move |end| {
        let rest = line[end..].trim_start_matches(QUOTES).strip_prefix([':', '：', '='])?;
        Some(rest.trim_start_matches(|c: char| QUOTES.contains(&c) || matches!(c, '[' | '\t')))
    })
}
fn cookie(line: &str) -> bool {
    header(line, "cookie").any(|v| {
        v.split(';').any(|pair| {
            pair.trim().split_once('=').is_some_and(|(name, v)| {
                !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || "_-.".contains(c)) && !placeholder(value(v).0)
            })
        })
    })
}
fn authorization(line: &str) -> bool {
    const SCHEMES: &[&str] = &["basic", "bearer", "digest", "token", "apikey", "negotiate", "ntlm", "aws4-hmac-sha256"];
    header(line, "authorization").any(|v| {
        let (first, _, rest) = value(v);
        let (second, _, last) = value(rest);
        let plain = ["auth", "authentication", "credentials", "header"].contains(&second);
        if SCHEMES.contains(&first) && !placeholder(second) && !plain {
            return opaque(second, 4) || second.len() >= 16 || !last.chars().any(char::is_alphanumeric);
        }
        !placeholder(first) && (opaque(first, 8) || first.is_ascii() && first.len() >= 20)
            || !placeholder(second) && opaque(second, 6)
    })
}
fn bearer(line: &str) -> bool {
    line.match_indices("bearer ").any(|(at, k)| {
        let v = value(&line[at + k.len()..]).0;
        !placeholder(v) && v.len() >= 8 && (v.starts_with("ey") || opaque(v, 8) && v.chars().any(|c| c.is_ascii_digit()))
    })
}
fn known(line: &str) -> bool {
    let run = |s: &str| s.bytes().take_while(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')).count();
    let own = |at: usize| !line[..at].ends_with(|c: char| c.is_ascii_alphanumeric());
    PREFIXES.iter().any(|k| line.match_indices(k).any(|(at, _)| own(at) && run(&line[at + k.len()..]) >= 6))
        || line.match_indices("akia").any(|(at, _)| own(at) && run(&line[at..]) == 20)
}
/// scheme://user:password@host
fn address(line: &str) -> bool {
    line.split("://").skip(1).any(|rest| {
        let host = rest.split(|c: char| c.is_whitespace() || "/?#\"'`<>".contains(c)).next().unwrap_or("");
        host.rsplit_once('@').and_then(|(who, _)| who.split_once(':')).is_some_and(|(_, pw)| {
            !pw.is_empty() && !pw.starts_with(['$', '{', '%']) && !pw.chars().all(|c| "*x.•".contains(c))
        })
    })
}

pub(in crate::host) fn shows(text: &str) -> bool {
    text.lines().any(|line| {
        let line = line.to_lowercase();
        line.contains("private key-----")
            || known(&line)
            || address(&line)
            || cookie(&line)
            || authorization(&line)
            || bearer(&line)
            || PASSWORDS.iter().any(|k| assigned(&line, k, true))
            || KEYS.iter().any(|k| assigned(&line, k, false))
    })
}
/// A selection. `lines` are the whole lines it touches: what names the value
/// may be outside of the selection. `before` is the text above them, where a
/// private key may have begun.
pub(in crate::host) fn near(before: &str, lines: &str) -> bool {
    shows(lines) || {
        let before = before.to_lowercase();
        before.rfind("-----begin").is_some_and(|at| {
            let block = &before[at..];
            block.lines().next().is_some_and(|l| l.contains("private key-----")) && !block.contains("-----end")
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_usual_forms_are_found() {
        for yes in [
            "MAILRULE example api_key=EXAMPLE_INERT_000", "MAILRULE example Cookie: qa=EXAMPLE_INERT_001",
            "MAILRULE example password: EXAMPLE_INERT_002", "MAILRULE example Authorization: test EXAMPLE_INERT_003",
            "MAILRULE example postgres://qa:EXAMPLE_INERT_004@sample.invalid/store",
            // Headers, also as code and commands write them.
            "Set-Cookie: sid=abc; HttpOnly", "{\"Cookie\": \"theme=dark; sid=abc\"}", "curl -H 'Authorization: Basic cWE6cGFzcw=='",
            "Proxy-Authorization: Bearer abcdefghijklmnop", "x-api-key: 12ab34cd", "sent Bearer eyJhbGciOi.payload",
            // Assignments in a file, JSON, a query and a command.
            "DB_PASSWORD=abc", "password = hunter", "\"clientSecret\": \"q1w2e3r4\"", "{\\\"access_token\\\":\\\"ab12cd34\\\"}",
            "https://sample.invalid/cb?state=1&access_token=abc&x=1", "Server=db;Uid=qa;Pwd=abc;", "tool --token ab12cd34 run",
            "tool --password hunter run", "**password**: `hunter2`",
            // Other languages and wide punctuation.
            "비밀번호: 1234", "비밀번호 = 가나다라", "관리자 암호：abcd12", "액세스 토큰: ab12cd34", "パスワード：himitsu1", "密码: abc123",
            // Other addresses and known formats.
            "mongodb+srv://qa:pw@sample.invalid", "redis://:pw@sample.invalid:6379", "clone with ghp_abcdef123", "AKIAABCDEFGH12345678",
            "ok\n-----BEGIN RSA PRIVATE KEY-----\nAAAA",
        ] {
            assert!(shows(yes), "{yes}");
        }
    }

    #[test]
    fn text_and_code_about_credentials_stay_usable() {
        for no in [
            "MAILRULE meeting at noon", "Authentication tests: 12 passed", "The token expires after 10 minutes", "Token: refresh after 10 minutes",
            "tokens: 1200", "max_token: 100", "Password:", "password: must be 12 characters", "Password reset: done", "password: required",
            "Authorization: admin only", "Authorization: Bearer <token>", "Authorization header: missing", "bearer token is required",
            "Bearer authentication", "Cookie: 동의 배너 문구", "Set-Cookie: HttpOnly", "비밀번호: 8자 이상", "비밀번호 재설정: 완료",
            "토큰: 만료되면 재발급", "토큰 만료", "암호화: AES256", "api_key=<your key>", "api_key=$API_KEY", "password: ****",
            "let token = uid();", "if token == expected {", "Token::new(value)", "password: String,", "const password = process.env.DB_PASSWORD;",
            "fetch(url, {credentials: 'include'})", "token = first[\"value\"]", "https://example.com/a@b", "ssh://git@sample.invalid/app",
            "postgres://user:<password>@host/db", "PWD=/home/app", "the ghp_ prefix", "build finished: ok",
        ] {
            assert!(!shows(no), "{no}");
        }
    }

    #[test]
    fn a_selection_is_judged_by_its_lines() {
        assert!(near("", "password: hunter2") && !near("password: hunter2\n", "next line"));
        let key = "-----BEGIN PRIVATE KEY-----\nAAAA\n";
        assert!(near(key, "BBBB") && !near(&format!("{key}-----END PRIVATE KEY-----\n"), "after"));
    }
}
