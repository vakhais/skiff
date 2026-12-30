//! An ephemeral loopback endpoint for exactly one native tab. SOCKS5
//! CONNECT only, no listening, datagrams, proxy discovery or local DNS.
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use tokio::{
    io::{self, AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};

#[derive(Clone)]
pub(super) struct Owner {
    #[cfg(windows)]
    pub desktop: u32,
    #[cfg(target_os = "macos")]
    pub password: String,
    #[cfg(target_os = "macos")]
    pub tab: String,
}

fn refused() -> io::Error {
    io::ErrorKind::PermissionDenied.into()
}
pub(super) async fn negotiate(s: &mut TcpStream, owner: Owner) -> io::Result<String> {
    let from = s.peer_addr()?;
    if !from.ip().is_loopback() {
        return Err(refused());
    }
    #[cfg(windows)]
    {
        let dest = s.local_addr()?.port();
        if !tokio::task::spawn_blocking(move || {
            crate::host::windows_process::webview_socket(owner.desktop, from.port(), dest)
        })
        .await
        .unwrap_or(false)
        {
            return Err(refused());
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = owner;
        return Err(refused());
    }

    let version = s.read_u8().await?;
    let count = s.read_u8().await?;
    if version != 5 || count == 0 {
        return Err(refused());
    }
    let mut methods = vec![0; count as usize];
    s.read_exact(&mut methods).await?;
    let method = if cfg!(target_os = "macos") { 2 } else { 0 };
    if !methods.contains(&method) {
        s.write_all(&[5, 255]).await?;
        return Err(refused());
    }
    s.write_all(&[5, method]).await?;
    #[cfg(target_os = "macos")]
    {
        if s.read_u8().await? != 1
            || field(s).await? != b"skiff"
            || field(s).await? != owner.password.as_bytes()
        {
            s.write_all(&[1, 1]).await?;
            return Err(refused());
        }
        s.write_all(&[1, 0]).await?;
    }
    let mut command = [0u8; 4];
    s.read_exact(&mut command).await?;
    if command[..3] != [5, 1, 0] {
        return Err(refused());
    }
    let name = match command[3] {
        1 => Ipv4Addr::from(s.read_u32().await?).to_string(),
        3 => String::from_utf8(field(s).await?).map_err(|_| refused())?,
        4 => Ipv6Addr::from(s.read_u128().await?).to_string(),
        _ => return Err(refused()),
    };
    #[cfg(target_os = "macos")]
    let name = super::Route::loopback(&owner.tab, &name).unwrap_or(name);
    Ok(format!("{}:{}", name, s.read_u16().await?))
}
async fn field(s: &mut TcpStream) -> io::Result<Vec<u8>> {
    let mut v = vec![0; s.read_u8().await? as usize];
    s.read_exact(&mut v).await?;
    Ok(v)
}
pub(super) async fn reply(s: &mut TcpStream, ok: bool) -> io::Result<()> {
    s.write_all(&[5, if ok { 0 } else { 4 }, 0, 1, 0, 0, 0, 0, 0, 0])
        .await
}

pub(super) fn destination(bytes: &[u8]) -> Option<(&str, u16)> {
    let (host, port) = std::str::from_utf8(bytes).ok()?.rsplit_once(':')?;
    let port = port.parse::<u16>().ok()?;
    let host = host.trim_end_matches('.');
    if !matches!(port, 80 | 443 | 1024..=65535)
        || host.is_empty()
        || host.len() > 253
        || matches!(
            host.to_ascii_lowercase().as_str(),
            "metadata"
                | "metadata.google.internal"
                | "metadata.goog"
                | "instance-data"
                | "instance-data.ec2.internal"
                | "tauri.localhost"
                | "ipc.localhost"
        )
    {
        return None;
    }
    if host.parse::<IpAddr>().is_err()
        && !host.split('.').all(|part| {
            !part.is_empty()
                && part.len() <= 63
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        })
    {
        return None;
    }
    Some((host, port))
}

// Check the exact resolved socket address used for connect, not just the
// requested name. Loopback dev servers are intentionally on the selected PC.
pub(super) fn allowed(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            !v.is_link_local()
                && !v.is_multicast()
                && !v.is_broadcast()
                && v.octets()[0] != 0
                && v.octets() != [100, 100, 100, 200]
        }
        IpAddr::V6(v) => {
            let p = v.segments();
            if v.is_unicast_link_local()
                || v.is_multicast()
                || v.is_unspecified()
                || p == [0xfd00, 0xec2, 0, 0, 0, 0, 0, 0x254]
            {
                return false;
            }
            if let Some(mapped) = v.to_ipv4_mapped() {
                return allowed(mapped.into());
            }
            if p[..6] == [0x64, 0xff9b, 0, 0, 0, 0] || p[..6] == [0; 6] && !v.is_loopback() {
                return allowed(Ipv4Addr::from(v.to_bits() as u32).into());
            }
            if p[0] == 0x2002 {
                return allowed(Ipv4Addr::from((v.to_bits() >> 80) as u32).into());
            }
            true
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn browser_destinations_are_checked_again_after_resolution() {
        for name in [
            "127.0.0.1:5173",
            "app.example.invalid:443",
            "::1:5000",
            "localhost:80",
        ] {
            assert!(destination(name.as_bytes()).is_some(), "{name}");
        }
        for name in [
            "",
            "server:22",
            "a:0",
            "a:65536",
            "a/b:80",
            "user@host:80",
            "a..b:80",
            "metadata.google.internal.:80",
            "ipc.localhost:443",
            "a\r\n:80",
        ] {
            assert!(destination(name.as_bytes()).is_none(), "{name}");
        }
        for ip in [
            "169.254.169.254",
            "::ffff:169.254.169.254",
            "fe80::5",
            "fd00:ec2::254",
            "64:ff9b::a9fe:a9fe",
            "0.0.0.0",
            "224.0.0.1",
            "ff02::1",
            "::",
        ] {
            assert!(!allowed(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["127.0.0.1", "::1", "192.168.1.100"] {
            assert!(allowed(ip.parse().unwrap()), "{ip}");
        }
    }
}
