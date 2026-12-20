//! Only the local daemon accesses the OS credential store. Plain UUIDs are
//! reserved handles from older profiles, never a request to open a keychain.
use super::*;
use keyring_core::{self as keyring, Entry};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

const SERVICE: &str = "Skiff.Database.v1";
const VAULT: &str = "컴퓨터의 자격 증명 저장소를 열 수 없습니다. 잠금을 확인하세요.";
const MISSING: &str = "이 컴퓨터에서 DB 연결을 편집하고 비밀번호를 저장하세요.";
const PREFIX: &str = "os:";

pub(super) fn saved(c: &Connection) -> bool {
    c.credential_ref
        .as_deref()
        .is_some_and(|s| s.starts_with(PREFIX))
}

fn entry(h: &Host, profile: &Profile, reference: &str) -> Result<Entry> {
    let id = reference.strip_prefix(PREFIX).ok_or(MISSING)?;
    uuid::Uuid::parse_str(id).map_err(|_| MISSING)?;
    // Bind to the host and destination, even if a catalog backup is copied.
    let target = json!([
        h.id,
        profile.driver,
        profile.address,
        profile.port,
        profile.database,
        profile.login,
        profile.environment,
        profile.tls,
        profile.ca_pem
    ]);
    let account = format!("{}-{:x}", id, Sha256::digest(target.to_string()));
    platform_entry(&account)
}
#[cfg(windows)]
fn platform_entry(account: &str) -> Result<Entry> {
    // Do not roam the credential with an enterprise Windows profile.
    let store: Arc<keyring::CredentialStore> =
        windows_native_keyring_store::Store::new().map_err(|_| VAULT)?;
    Entry::new_in_store_with_modifiers(
        &store,
        SERVICE,
        account,
        &HashMap::from([("persistence", "Local")]),
    )
    .map_err(|_| VAULT.into())
}
#[cfg(target_os = "macos")]
fn platform_entry(account: &str) -> Result<Entry> {
    let store: Arc<keyring::CredentialStore> =
        apple_native_keyring_store::keychain::Store::new().map_err(|_| VAULT)?;
    Entry::new_in_store(&store, SERVICE, account).map_err(|_| VAULT.into())
}
#[cfg(not(any(windows, target_os = "macos")))]
fn platform_entry(_: &str) -> Result<Entry> {
    Err(VAULT.into())
}

pub(super) fn password(h: &Host, c: &Connection) -> Result<Zeroizing<String>> {
    let key = entry(h, &c.profile, c.credential_ref.as_deref().ok_or(MISSING)?)?;
    key.get_password().map(Zeroizing::new).map_err(|e| match e {
        keyring::Error::NoEntry => MISSING.into(),
        _ => VAULT.into(),
    })
}

pub(super) fn retire(h: &Host, c: &Connection) -> Result<()> {
    if saved(c) {
        let key = entry(h, &c.profile, c.credential_ref.as_deref().ok_or(MISSING)?)?;
        match key.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => (),
            _ => return Err(VAULT.into()),
        }
    }
    Ok(())
}

// Never overwrite the old slot. A stale revision, duplicate command or failed
// transaction drops the candidate after releasing the SQLite lock.
pub(super) struct Candidate {
    pub reference: String,
    key: Option<Entry>,
}
impl Candidate {
    pub fn stage(h: &Host, p: &Profile, secret: &str) -> Result<Self> {
        if !p.driver.sql()
            || p.login.is_empty()
            || p.database.is_empty()
            || secret.is_empty()
            || secret.len() > 1024
            || secret.contains('\0')
        {
            return Err("DB 이름, 사용자와 비밀번호를 확인하세요.".into());
        }
        let reference = format!("{PREFIX}{}", uuid::Uuid::new_v4());
        let key = entry(h, p, &reference)?;
        key.set_password(secret).map_err(|_| VAULT)?;
        Ok(Self {
            reference,
            key: Some(key),
        })
    }
    pub fn keep(mut self) {
        self.key.take();
    }
}
impl Drop for Candidate {
    fn drop(&mut self) {
        if let Some(key) = self.key.take() {
            let _ = key.delete_credential();
        }
    }
}
#[cfg(all(test, windows))]
pub(super) fn assert_device_only(h: &Host, c: &Connection) {
    let key = entry(h, &c.profile, c.credential_ref.as_deref().unwrap()).unwrap();
    assert_eq!(
        key.get_attributes()
            .unwrap()
            .get("persistence")
            .map(String::as_str),
        Some("Local")
    )
}
