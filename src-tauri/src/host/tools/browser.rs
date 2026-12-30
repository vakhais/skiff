//! Local preview authority and user-approved, conversation-scoped images.
//! No application data or Tauri command bridge is exposed to the page.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use policy::Op;

const MAX_BYTES: usize = 1024 * 1024;
const IMAGE_ERROR: &str = "대화의 화면 첨부를 확인할 수 없습니다.";
const DENIED: &str = "이 연결의 웹 탐색 또는 직접 조작 권한을 확인하세요.";

pub(super) fn origin(profile: &Profile) -> Result<String> {
    let scheme = match profile.driver {
        Driver::Http => "http",
        Driver::Https => "https",
        _ => return Err(INVALID.into()),
    };
    let address = if profile.address.contains(':') {
        format!("[{}]", profile.address)
    } else {
        profile.address.clone()
    };
    Ok(format!(
        "{scheme}://{address}:{}",
        profile.port.ok_or(INVALID)?
    ))
}

// Older address bars saved a first-revision personal development site.
// There was no migration flag. Only recognize the original generated name
// together with the full unedited, single-repository user-only policy.
pub(super) fn personal_shortcut(c: &Connection, repo: &str) -> bool {
    let p = &c.profile;
    c.revision == 1 && p.web() && p.enabled && p.environment == policy::Environment::Development
        && p.repos.len() == 1 && p.repos[0] == repo && !p.computer_wide
        && !p.main && !p.workers && !p.automation && !p.shared && !p.peer_user && !p.peer_browser
        && p.overrides.is_empty() && c.credential_ref.is_none()
        && p.name == format!("{} {}", p.address.replace(':', "-").chars().take(70).collect::<String>(), p.port.unwrap_or_default())
}

pub(super) fn shortcut(c: &Connection) -> bool {
    c.profile.repos.first().is_some_and(|repo| personal_shortcut(c, repo))
}

// Auto-generated bookmarks are not access rules. Never reuse a profile or
// its cookies in this case, and never apply this exception to an agent.
pub(super) fn personal_destination(rows: &[Connection], site: &str) -> bool {
    !rows.iter().any(|c| c.profile.web() && !shortcut(c)
        && builtin::origin(c).is_ok_and(|known| known == site))
}

fn access(h: &Host, a: &Value) -> Result<Value> {
    let (id, revision) = owned(h, a)?;
    let repo = field(a, "repo")?;
    // A local-only WebView in a paired conversation has no checkout on
    // this machine. It can neither reference a profile nor export pixels.
    let device = repo == "@computer" && a.get("previewOrigin").is_some();
    if !device {
        check_repo(h, repo, 2)?;
    }
    // An address typed into the local WebView is not a project registration.
    // Recheck the whole catalog, including disabled and out-of-scope sites.
    if let Some(site) = a.get("previewOrigin") {
        let site = site.as_str().ok_or(INVALID)?;
        // A routed tab gets no saved credentials, local session, project
        // grant or attachment handle. The remote host checks the pairing
        // before creating the network path and enforces site restrictions.
        if a.get("via").is_some() {
            if !device || revision!=0 || builtin::parse(site)?.origin().ascii_serialization()!=site
                || !a["via"].as_str().is_some_and(|s| uuid::Uuid::parse_str(s).is_ok())
                || !crate::host::remote::web::valid_reference(a) {
                return Err(DENIED.into());
            }
            return Ok(json!({"origin":site,"ask":false,"capture":"deny","personal":true,"routed":true}));
        }
        if revision != 0 || builtin::parse(site)?.origin().ascii_serialization() != site
            || !list(h).is_ok_and(|rows| personal_destination(&rows, site))
        {
            return Err(DENIED.into());
        }
        return Ok(json!({"origin":site,"ask":false,"prompt":false,"capture":if device {"deny"} else {"auto"},"personal":true}));
    }
    let c = get(h, &id, revision)?;
    let scope = Scope {
        repo: repo.into(),
        actor: Actor::User,
        tier: 2,
        plan: false,
    };
    let profile = &c.profile;
    // A live, interactive user surface can submit forms. We cannot reliably
    // separate JS-driven submits from clicks inside arbitrary applications.
    let mut ask = false;
    let mut prompt = false;
    for op in [Op::Inspect, Op::Navigate, Op::Interact, Op::Submit] {
        match profile.decision(&scope, op) {
            Policy::Deny => return Err(DENIED.into()),
            Policy::Ask => {
                ask = true;
                // Directly opening a development preview is already a user
                // gesture. Never infer consent for a custom rule or other tier.
                prompt |= profile.environment != policy::Environment::Development
                    || profile.overrides.contains_key(&op);
            }
            Policy::Auto => (),
        }
    }
    Ok(json!({"origin":origin(profile)?,"ask":ask,"prompt":prompt,"personal":personal_shortcut(&c,repo),
        "capture":profile.decision(&scope, Op::Capture)}))
}

fn read(h: &Host, id: &str, session: &str, repo: &str) -> Result<String> {
    let data: Vec<u8> = h
        .store
        .lock()
        .unwrap()
        .db
        .query_row(
            "SELECT jpeg FROM browser_images WHERE id=?1 AND session=?2 AND repo=?3",
            params![id, session, repo],
            |r| r.get(0),
        )
        .map_err(|_| IMAGE_ERROR)?;
    Ok(STANDARD.encode(data))
}

/// Preview tabs of this computer's window, as it told last: tab, connection,
/// revision, repository and the count of documents. In memory only. A window
/// that is gone or silent has no tabs.
#[derive(Default)]
pub(super) struct Tabs(Mutex<Option<(std::time::Instant, Vec<Value>)>>);
const TOLD: Duration = Duration::from_secs(90);
const TAB: [&str; 5] = ["tab", "id", "revision", "project", "document"];
impl Tabs {
    /// All of them at once, so that a closed tab is simply not there.
    pub(super) fn tell(&self, list: &Value) -> Result<()> {
        let list = list.as_array().filter(|l| l.len() <= 32).ok_or(INVALID)?;
        let mut tabs = vec![];
        for t in list {
            let named = t["tab"].as_str().is_some_and(|v| uuid::Uuid::parse_str(v).is_ok());
            if !named || !t["document"].is_u64() || !t["revision"].is_i64() || !t["id"].is_string() || !t["project"].is_string() {
                return Err(INVALID.into());
            }
            tabs.push(json!(TAB.map(|k| &t[k])));
        }
        *self.0.lock().unwrap() = Some((std::time::Instant::now(), tabs));
        Ok(())
    }
    pub(super) fn at(&self, repo: &str, src: &Value) -> bool {
        let want = json!([src["tab"], src["id"], src["revision"], repo, src["document"]]);
        self.0.lock().unwrap().as_ref().is_some_and(|(at, tabs)| at.elapsed() < TOLD && tabs.contains(&want))
    }
}

pub(super) fn dispatch(h: &Host, a: &Value) -> Result<Value> {
    let action = field(a, "action")?;
    if action == "tabs" {
        h.tools.tabs.tell(&a["tabs"])?;
        return Ok(json!({}));
    }
    if action == "access" {
        return access(h, a);
    }
    let session = field(a, "session")?;
    let repo = field(a, "repo")?;
    if action == "image" {
        return Ok(json!({"jpeg": read(h, field(a,"image")?, session, repo)?}));
    }
    if action == "discard" {
        let id = field(a, "image")?;
        // Never break a sent message, another draft or a saved recovery copy.
        let removed = h
            .store
            .lock()
            .unwrap()
            .db
            .execute(
                "DELETE FROM browser_images WHERE id=?1 AND session=?2 AND repo=?3
             AND NOT EXISTS(SELECT 1 FROM docs WHERE instr(value, ?1)>0)",
                params![id, session, repo],
            )
            .map_err(|_| IMAGE_ERROR)?;
        return Ok(json!({"removed":removed==1}));
    }
    if action != "attach" {
        return Err(INVALID.into());
    }
    let policy = access(h, a)?;
    if policy["capture"] == "deny" || (policy["capture"] == "ask" && a["confirmed"] != true) {
        return Err("화면 캡처 권한이 필요합니다.".into());
    }
    let encoded = a["jpeg"]
        .as_str()
        .filter(|s| s.len() <= MAX_BYTES.div_ceil(3) * 4)
        .ok_or(IMAGE_ERROR)?;
    Ok(json!({"image":save_image(h, session, repo, encoded)?}))
}

pub(super) fn save_image(h: &Host, session: &str, repo: &str, encoded: &str) -> Result<String> {
    let data = jpeg_bytes(encoded)?;
    store_jpeg(h, session, repo, data)
}

pub(in crate::host) fn inline_images(items: &Value) -> Result<Vec<String>> {
    let rows = items
        .as_array()
        .filter(|rows| (1..=4).contains(&rows.len()))
        .ok_or(IMAGE_ERROR)?;
    rows.iter()
        .map(|item| {
            let s = item["jpeg"].as_str().ok_or(INVALID)?;
            jpeg_bytes(s)?;
            Ok(s.to_owned())
        })
        .collect()
}

fn jpeg_bytes(encoded: &str) -> Result<Vec<u8>> {
    if encoded.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err(IMAGE_ERROR.into());
    }
    let data = STANDARD.decode(encoded).map_err(|_| IMAGE_ERROR)?;
    if data.len() > MAX_BYTES
        || !data.starts_with(&[0xff, 0xd8, 0xff])
        || !data.ends_with(&[0xff, 0xd9])
    {
        return Err(IMAGE_ERROR.into());
    }
    Ok(data)
}
fn store_jpeg(h: &Host, session: &str, repo: &str, data: Vec<u8>) -> Result<String> {
    // Only user attachments and explicitly requested agent captures are saved.
    // Never put pixels, cookies or navigation URLs in document snapshots.
    let image = uuid::Uuid::new_v4().to_string();
    let store = h.store.lock().unwrap();
    if crate::host::transcript::gone(&store.db, session).unwrap_or(true) {
        return Err(IMAGE_ERROR.into());
    }
    store.db.execute_batch("CREATE TABLE IF NOT EXISTS browser_images(
       id TEXT PRIMARY KEY,session TEXT NOT NULL,repo TEXT NOT NULL,jpeg BLOB NOT NULL,created INTEGER NOT NULL
    )").map_err(|_| DB_ERROR)?;
    store
        .db
        .execute(
            "INSERT INTO browser_images VALUES(?1,?2,?3,?4,?5)",
            params![image, session, repo, data, now()],
        )
        .map_err(|_| DB_ERROR)?;
    Ok(image)
}

/// A local turn may resolve only attachments belonging to its own recipient.
/// Side questions and delegation planning use that session in chat-only mode.
pub(in crate::host) fn turn_images(h: &Host, a: &Value) -> Result<Vec<String>> {
    let Some(images) = a.get("browserImages") else {
        return Ok(vec![]);
    };
    let ids = images
        .as_array()
        .filter(|v| !v.is_empty() && v.len() <= 4)
        .ok_or(IMAGE_ERROR)?;
    let session = field(a, "session")?;
    let repo = field(a, "browserRepo")?;
    if a["remote"] == true
        || (!a["workspace"].is_null()
            && (a["workspace"]["project"] != repo || a["workspace"]["session"] != session))
    {
        return Err(IMAGE_ERROR.into());
    }
    check_repo(h, repo, 2)?;
    ids.iter()
        .map(|id| read(h, id.as_str().ok_or(IMAGE_ERROR)?, session, repo))
        .collect()
}
