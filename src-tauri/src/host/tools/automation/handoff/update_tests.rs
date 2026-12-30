use super::*;
use crate::host::{daemon, tools::tests::{send, setup}};
use std::{io::Write, net::TcpListener};

#[test]
#[ignore = "opens an isolated installed Chromium"]
fn update_reclaims_only_unattended_pages() {
    let (_dir, h) = setup();
    let socket = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    socket.set_nonblocking(true).unwrap();
    let id = Uuid::new_v4().to_string();
    send(&h, &json!({"op":"save","owner":h.id,"id":id,"revision":0,
        "profile":{"name":"Example","driver":"http","address":"127.0.0.1",
        "port":socket.local_addr().unwrap().port(),"environment":"development",
        "enabled":true,"main":true,"automation":true,"repos":["app"]}})).unwrap();
    let c = get(&h, &id, 1).unwrap();
    let pool = &h.tools.browsers;
    let update = || {
        let _guard = daemon::update_barrier(&h).unwrap();
        daemon::update_reason(&h, &json!({"app":std::env::current_exe().unwrap()}))
    };
    std::thread::scope(|threads| {
        let (stop, wait) = mpsc::channel::<()>();
        threads.spawn(move || {
            while wait.try_recv() == Err(mpsc::TryRecvError::Empty) {
                if let Ok((mut stream, _)) = socket.accept() {
                    let mut request = [0; 2048];
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
                    if std::io::Read::read(&mut stream, &mut request).unwrap_or(0) == 0 {
                        continue;
                    }
                    let body = "<title>Sample</title><body>Ready</body>";
                    let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                } else {
                    std::thread::sleep(Duration::from_millis(10));
                }
            }
        });
        // An owner that disappeared after opening a page, without finish_turn.
        let open = || Action::parse(&json!({"action":"open"})).unwrap();
        let first = pool.execute("lost", &c, open(), || true).unwrap();
        assert_eq!(first["title"], "Sample");
        let grant = ToolRoom::local_page("sample".into(), "app".into());
        let seat = Seat::new(&grant);
        pool.dispatch("view", &c, open(), Permit::Personal(seat), || true).unwrap();
        assert_eq!(update(), "blocked_browser");
        let edit = |f: fn(&mut Access)| {
            let mut pages = pool.pages.lock().unwrap();
            assert_eq!(pages.len(), 2);
            f(&mut pages.get_mut("view").unwrap().access);
        };
        edit(|a| {a.seat.as_mut().unwrap().touched -= IDLE; a.busy = true});
        assert_eq!(update(), "blocked_browser");
        edit(|a| {a.busy = false; a.last_frame = Some(Instant::now())});
        assert_eq!(update(), "blocked_browser");
        edit(|a| a.last_frame = Some(Instant::now() - IDLE));
        assert!(!pool.prepare_update(|k| k == "lost"));
        assert_eq!(update(), "idle");
        assert!(!pool.active());
        assert_eq!(update(), "idle");
        drop(stop);
    });
}
