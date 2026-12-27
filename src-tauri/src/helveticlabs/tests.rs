// HelveticLabs and one app, played by a small server on this computer.

use super::*;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::Mutex as Lock;

#[derive(Debug, Clone)]
struct Asked {
    path: String,
    token: String,
    body: String,
}

impl Asked {
    fn field(&self, name: &str) -> String {
        let url = Url::parse(&format!("http://x/?{}", self.body)).unwrap();
        let found = url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());
        found.unwrap_or_default()
    }
}

/// The connection breaks off instead.
const NO_ANSWER: u16 = 0;

type Reply = dyn Fn(&Asked) -> (u16, Value) + Send + Sync;

struct World {
    hub: Hub,
    folder: PathBuf,
    asked: Arc<Lock<Vec<Asked>>>,
}

fn read_request(stream: &mut std::net::TcpStream) -> Option<Asked> {
    let (mut all, mut part) = (Vec::new(), [0u8; 4096]);
    loop {
        let n = stream.read(&mut part).ok().filter(|n| *n > 0)?;
        all.extend_from_slice(&part[..n]);
        let text = String::from_utf8_lossy(&all).into_owned();
        let Some((head, body)) = text.split_once("\r\n\r\n") else { continue };
        let header = |name: &str| head.lines().find_map(|l| l.split_once(": ").filter(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.to_string()));
        if body.len() >= header("content-length").and_then(|l| l.parse().ok()).unwrap_or(0) {
            let path = head.split(' ').nth(1)?.to_string();
            let token = header("authorization").unwrap_or_default().trim_start_matches("Bearer ").to_string();
            return Some(Asked { path, token, body: body.to_string() });
        }
    }
}

fn world(name: &str, reply: impl Fn(&Asked) -> (u16, Value) + Send + Sync + 'static) -> World {
    crate::install_tls_provider();
    let folder = std::env::temp_dir().join(format!("jarvos-hub-{}-{name}", std::process::id()));
    std::fs::remove_dir_all(&folder).ok();
    std::fs::create_dir_all(&folder).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let api = format!("http://{}", listener.local_addr().unwrap());
    let asked: Arc<Lock<Vec<Asked>>> = Arc::default();
    let (seen, reply): (_, Arc<Reply>) = (asked.clone(), Arc::new(reply));
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let (seen, reply) = (seen.clone(), reply.clone());
            std::thread::spawn(move || {
                let mut stream = stream;
                let Some(request) = read_request(&mut stream) else { return };
                seen.lock().unwrap().push(request.clone());
                let (status, body) = reply(&request);
                if status == NO_ANSWER {
                    return;
                }
                let body = body.to_string();
                let _ = write!(stream, "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            });
        }
    });
    World { hub: Hub::new(&api, folder.clone()).unwrap(), folder, asked }
}

impl World {
    fn save(&self, refresh: &str) {
        let saved = json!({ "refresh_token": refresh, "scope": "openid notes:read notes:write" });
        storage::write_private_json_at(&self.folder, FILE, &saved).unwrap();
    }

    fn refresh_token(&self) -> Option<String> {
        self.hub.saved().map(|s| s.refresh_token)
    }

    fn paths(&self, path: &str) -> Vec<Asked> {
        self.asked.lock().unwrap().iter().filter(|a| a.path.starts_with(path)).cloned().collect()
    }
}

impl Drop for World {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.folder).ok();
    }
}

fn run<T>(work: impl std::future::Future<Output = T>) -> T {
    tauri::async_runtime::block_on(work)
}

/// A HelveticLabs with the app "Notes" at this server's /mcp. Every refresh
/// token counts one up: r1 -> r2 -> r3; the access token names its scope.
fn helveticlabs() -> impl Fn(&Asked) -> (u16, Value) + Send + Sync + 'static {
    move |a: &Asked| match a.path.as_str() {
        "/oauth/clients/jarvos-desktop" => (200, json!({ "scopes": ["openid", "notes:read", "notes:write"] })),
        "/oauth/token" => {
            let next = a.field("refresh_token").trim_start_matches('r').parse().unwrap_or(0) + 1;
            let scope = if a.field("scope").is_empty() { "openid notes:read notes:write".into() } else { a.field("scope") };
            (200, json!({ "access_token": format!("{scope}#{next}"), "refresh_token": format!("r{next}"), "expires_in": 3600, "scope": scope }))
        }
        "/oauth/revoke" => (200, json!({})),
        "/mcp" => {
            let rpc: Value = serde_json::from_str(&a.body).unwrap();
            let result = if rpc["method"] == "tools/list" {
                json!({ "tools": [
                    { "name": "find", "description": "Finds.", "annotations": { "readOnlyHint": true } },
                    { "name": "add", "description": "Adds.", "annotations": { "readOnlyHint": false, "destructiveHint": false } },
                    { "name": "wipe", "description": "Wipes.", "annotations": { "destructiveHint": true } },
                ] })
            } else {
                json!({ "content": [{ "type": "text", "text": format!("did {}", rpc["params"]["name"]) }] })
            };
            (200, json!({ "jsonrpc": "2.0", "id": 1, "result": result }))
        }
        _ => (404, json!({})),
    }
}

fn whole_world(name: &str) -> World {
    world_where(name, |_| None)
}

/// The same with the list of apps, which needs to know its own address.
/// `instead` may answer first.
fn world_where(name: &str, instead: impl Fn(&Asked) -> Option<(u16, Value)> + Send + Sync + 'static) -> World {
    let api = Arc::new(OnceLock::<String>::new());
    let (known, others) = (api.clone(), helveticlabs());
    let world = world(name, move |a| {
        if let Some(answer) = instead(a) {
            return answer;
        }
        if a.path != "/oauth/apps" {
            return others(a);
        }
        let url = format!("{}/mcp", known.get().unwrap());
        (200, json!({ "apps": [{ "slug": "notes", "name": "Notes", "mcp_url": url, "scopes": ["notes:read", "notes:write"] }] }))
    });
    api.set(world.hub.api.clone()).unwrap();
    world
}

/// What the browser does after "Allow" (or "Deny").
fn browser(answer: &'static str) -> impl FnOnce(&str) -> Result<(), String> {
    move |url| {
        let url = Url::parse(url).unwrap();
        let value = |name: &str| url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned()).unwrap();
        assert_eq!((value("client_id").as_str(), value("code_challenge_method").as_str()), (CLIENT, "S256"));
        assert_eq!(value("scope"), "openid notes:read notes:write");
        let back = Url::parse(&value("redirect_uri")).unwrap();
        let target = format!("{}?{answer}&state={}", back.path(), value("state"));
        std::thread::spawn(move || {
            let mut stream = std::net::TcpStream::connect(("127.0.0.1", back.port().unwrap())).unwrap();
            write!(stream, "GET {target} HTTP/1.1\r\n\r\n").unwrap();
            stream.read_to_end(&mut Vec::new()).unwrap();
        });
        Ok(())
    }
}

#[test]
fn connects_and_uses_an_app_with_a_token_of_its_own() {
    let w = whole_world("connect");
    assert!(!w.hub.connected());
    let challenge_sent = Lock::new(String::new());
    run(w.hub.connect(|url| {
        let url_parsed = Url::parse(url).unwrap();
        *challenge_sent.lock().unwrap() = url_parsed.query_pairs().find(|(k, _)| k == "code_challenge").unwrap().1.into_owned();
        browser("code=good")(url)
    }))
    .unwrap();
    let sent = &w.paths("/oauth/token")[0];
    assert_eq!((sent.field("grant_type").as_str(), sent.field("code").as_str()), ("authorization_code", "good"));
    assert_eq!(challenge(&sent.field("code_verifier")), *challenge_sent.lock().unwrap());
    assert!(sent.field("redirect_uri").starts_with("http://127.0.0.1:"));

    run(w.hub.load(false)).unwrap();
    let tools = w.hub.tools();
    assert_eq!(tools.iter().map(|t| (t.name.as_str(), t.asks)).collect::<Vec<_>>(), [("find", false), ("add", true)]);
    let status = w.hub.status();
    assert_eq!(status, Status { connected: true, apps: vec![AppStatus { name: "Notes".into(), writes: true, problem: None }], problem: None });
    assert_eq!(run(w.hub.call(&tools[0], &json!({ "q": 1 }))).unwrap().text, "did \"find\"");
    for asked in w.paths("/mcp") {
        assert!(asked.token.starts_with("notes:read notes:write#"), "{}", asked.token);
    }
    // Looked up a moment ago: not again.
    let before = w.asked.lock().unwrap().len();
    run(w.hub.load(false)).unwrap();
    assert_eq!(w.asked.lock().unwrap().len(), before);
}

#[test]
fn no_means_no_and_giving_up_ends_the_wait() {
    let w = whole_world("refused");
    assert!(run(w.hub.connect(browser("error=access_denied"))).unwrap_err().contains("didn't allow"));
    assert!(run(w.hub.connect(|_| Err("no browser".into()))).unwrap_err().contains("no browser"));
    let gone = run(w.hub.connect(|_| {
        w.hub.cancel();
        Ok(())
    }));
    assert!(gone.unwrap_err().contains("cancelled"));
    assert!(!w.hub.connected() && w.paths("/oauth/token").is_empty());
}

#[test]
fn a_refresh_token_is_never_used_twice() {
    let w = Arc::new(whole_world("refresh"));
    w.save("r1");
    let threads: Vec<_> = (0..6)
        .map(|n| {
            let w = w.clone();
            std::thread::spawn(move || run(w.hub.token(&format!("scope{}", n % 3))).unwrap())
        })
        .collect();
    let tokens: Vec<String> = threads.into_iter().map(|t| t.join().unwrap()).collect();
    assert!(tokens.iter().enumerate().all(|(n, t)| t.starts_with(&format!("scope{}#", n % 3))));
    let used: Vec<String> = w.paths("/oauth/token").iter().map(|a| a.field("refresh_token")).collect();
    assert_eq!(used, ["r1", "r2", "r3"]);
    assert_eq!(w.refresh_token().as_deref(), Some("r4"));
    // The full scope stays on file, whatever a single token carried.
    assert_eq!(w.hub.saved().unwrap().scope, "openid notes:read notes:write");
}

#[test]
fn an_ended_connection_is_forgotten_but_an_outage_is_not() {
    let w = world("ended", |a| if a.field("scope") == "away" { (503, json!({})) } else { (400, json!({ "error": "invalid_grant" })) });
    w.save("r1");
    assert!(matches!(run(w.hub.token("away")), Err(Fail::Said(_))));
    assert_eq!(w.refresh_token().as_deref(), Some("r1"));
    let offline = Hub::new("http://127.0.0.1:1", w.folder.clone()).unwrap();
    let status = run(offline.seen(true));
    assert!(status.connected && status.problem.unwrap().contains("can't be reached"));
    assert!(matches!(run(w.hub.token("notes:read")), Err(Fail::SignedOut)));
    assert!(!w.hub.connected());
    assert_eq!(run(w.hub.seen(true)), Status { connected: false, apps: vec![], problem: None });
}

#[test]
fn an_app_that_no_longer_takes_the_token_gets_one_new_one() {
    let others = whole_world("retry");
    others.save("r1");
    run(others.hub.load(true)).unwrap();
    let find = others.hub.tools()[0].clone();
    // The same app, but it takes the third token only.
    let picky = world("picky", |a| match a.path.as_str() {
        "/mcp" if a.token.ends_with("#3") => (200, json!({ "result": { "content": [{ "type": "text", "text": "ok" }] } })),
        "/mcp" => (401, json!({})),
        _ => helveticlabs()(a),
    });
    picky.save("r1");
    let app = App { slug: "notes".into(), name: "Notes".into(), mcp_url: format!("{}/mcp", picky.hub.api), scopes: vec!["notes:read".into()] };
    *picky.hub.found.write().unwrap() = Found { apps: vec![Loaded { app, tools: vec![find.clone()], problem: None }], ..Found::default() };
    assert_eq!(run(picky.hub.call(&find, &json!({}))).unwrap().text, "ok");
    assert_eq!(picky.paths("/mcp").len(), 2);
    // Refused twice: the app's problem, not the end of the connection.
    picky.hub.tokens.blocking_lock().access.clear();
    assert!(run(picky.hub.call(&find, &json!({}))).unwrap_err().contains("Notes can't be reached"));
    assert!(picky.hub.connected());
}

#[test]
fn disconnecting_forgets_everything_even_offline() {
    let w = whole_world("disconnect");
    w.save("r1");
    run(w.hub.load(true)).unwrap();
    run(w.hub.disconnect()).unwrap();
    assert_eq!(w.paths("/oauth/revoke").len(), 1);
    assert_eq!(w.hub.status(), Status { connected: false, apps: vec![], problem: None });
    assert!(w.hub.tools().is_empty());

    let gone = world("offline", |_| (200, json!({})));
    gone.save("r1");
    let offline = Hub::new("http://127.0.0.1:1", gone.folder.clone()).unwrap();
    assert!(run(offline.disconnect()).unwrap_err().contains("Connected Projects"));
    assert!(!offline.connected());
}

#[test]
fn a_disconnect_that_didnt_arrive_is_said() {
    let w = world_where("half", |a| (a.path == "/oauth/revoke").then(|| (503, json!({}))));
    w.save("r1");
    assert!(run(w.hub.disconnect()).unwrap_err().contains("Connected Projects"));
    assert!(!w.hub.connected());
}

#[test]
fn a_refresh_token_the_disk_refused_isnt_lost() {
    let w = whole_world("disk");
    w.save("r1");
    // Where the new file would be written first.
    let blocked = w.folder.join(format!("{FILE}.tmp"));
    std::fs::create_dir(&blocked).unwrap();
    run(w.hub.token("a")).unwrap();
    run(w.hub.token("b")).unwrap();
    assert_eq!(w.refresh_token().as_deref(), Some("r1"));
    std::fs::remove_dir(&blocked).unwrap();
    run(w.hub.token("c")).unwrap();
    let used: Vec<String> = w.paths("/oauth/token").iter().map(|a| a.field("refresh_token")).collect();
    assert_eq!(used, ["r1", "r2", "r3"]);
    assert_eq!(w.refresh_token().as_deref(), Some("r4"));

    let fresh = whole_world("disk-connect");
    std::fs::create_dir(fresh.folder.join(format!("{FILE}.tmp"))).unwrap();
    assert!(run(fresh.hub.connect(browser("code=good"))).unwrap_err().contains("couldn't be saved"));
    assert!(!fresh.hub.connected());
    assert_eq!(fresh.paths("/oauth/revoke").len(), 1);
}

#[test]
fn an_app_that_is_away_keeps_its_tools() {
    let away = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let now = away.clone();
    let w = world_where("away", move |a| (a.path == "/mcp" && now.load(Ordering::SeqCst)).then(|| (503, json!({}))));
    w.save("r1");
    run(w.hub.load(true)).unwrap();
    away.store(true, Ordering::SeqCst);
    let status = run(w.hub.seen(true));
    assert!(status.apps[0].problem.as_ref().unwrap().contains("Notes can't be reached"));
    assert_eq!(w.hub.tools().len(), 2);
    away.store(false, Ordering::SeqCst);
    // With a problem on the list it looks again at once.
    assert_eq!(run(w.hub.seen(false)).apps[0].problem, None);
}

#[test]
fn a_look_that_outlives_the_connection_doesnt_count() {
    let (arrived, seen) = std::sync::mpsc::channel();
    let (go, wait) = std::sync::mpsc::channel::<()>();
    let (arrived, wait) = (Lock::new(arrived), Lock::new(wait));
    let w = Arc::new(world_where("late", move |a| {
        if a.path == "/mcp" && arrived.lock().unwrap().send(()).is_ok() {
            let _ = wait.lock().unwrap().recv_timeout(Duration::from_secs(10));
        }
        None
    }));
    w.save("r1");
    let looking = std::thread::spawn({
        let w = w.clone();
        move || run(w.hub.load(true)).is_ok()
    });
    seen.recv_timeout(Duration::from_secs(10)).unwrap();
    run(w.hub.disconnect()).unwrap();
    drop(go);
    looking.join().unwrap();
    assert!(w.hub.tools().is_empty());
}

#[test]
fn a_refused_list_of_apps_is_a_problem_to_see() {
    let w = world_where("list", |a| (a.path == "/oauth/apps").then(|| (403, json!({}))));
    w.save("r1");
    let status = run(w.hub.seen(true));
    assert!(status.connected && status.problem.unwrap().contains("Disconnect and connect again"));
}

#[test]
fn a_change_without_an_answer_may_have_been_made() {
    let w = world_where("unsure", |a| a.body.contains("tools/call").then_some((NO_ANSWER, Value::Null)));
    w.save("r1");
    run(w.hub.load(true)).unwrap();
    let tools = w.hub.tools();
    let answer = |tool: &Tool| run(w.hub.call(tool, &json!({}))).unwrap_err();
    assert!(answer(&tools[0]).contains("can't be reached"));
    assert!(answer(&tools[1]).contains("may have been done all the same"));
}
