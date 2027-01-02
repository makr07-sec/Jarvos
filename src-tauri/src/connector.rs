// Custom connection (developer options): the user's own service behind a
// small, fixed HTTP contract, so a voice command can read a briefing, list what
// waits for a decision, decide it, or hand over a task.
//
//   GET  {base}/jarvos/v1/briefing?lang=de      -> { speech }
//   GET  {base}/jarvos/v1/approvals?lang=de     -> { speech, items: [{ id, title }] }
//   POST {base}/jarvos/v1/approvals/{id}        { decision: "approve"|"reject", lang } -> { speech }
//   POST {base}/jarvos/v1/tasks                 { text, lang } -> { speech }
//   Authorization: Bearer <key>
//
// The address and the key are saved together in one owner-only file
// (storage::write_private_json): the key only ever goes to the address it was
// saved with, and the webview can set or clear them but never read the key.
// Changing the address means entering the key again. https only, except a
// loopback address for testing a service on this computer.

use crate::lang::{tr, trf};
use crate::storage;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::AppHandle;

const FILE: &str = "connector.json";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_SPEECH_CHARS: usize = 2000;
const MAX_ITEMS: usize = 20;
const MAX_TITLE_CHARS: usize = 300;
const MAX_TASK_CHARS: usize = 2000;

fn not_set_up() -> &'static str {
    tr("The custom connection isn't set up. Add it under Settings → Developer options.", "Die eigene Verbindung ist nicht eingerichtet. Richte sie unter Einstellungen → Entwickleroptionen ein.")
}

#[derive(Clone)]
struct Saved {
    base: String,
    key: String,
}

fn valid_key(key: &str) -> bool {
    (8..=500).contains(&key.len()) && key.chars().all(|c| c.is_ascii_graphic())
}

/// "https://host[:port][/path]" without query, fragment or credentials; plain
/// http only for this computer. Returns the base without a trailing slash.
fn valid_base(url: &str) -> Option<String> {
    let url = url.trim().trim_end_matches('/');
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://").filter(|r| is_loopback(r)))?;
    let host = rest.split('/').next().unwrap_or("");
    let ok = !host.is_empty()
        && !rest.contains(['?', '#', '@', '\\'])
        && url.chars().all(|c| c.is_ascii_graphic())
        && url.len() <= 300;
    ok.then(|| url.to_string())
}

fn is_loopback(rest: &str) -> bool {
    let host = rest.split('/').next().unwrap_or("");
    // "[::1]" or "[::1]:8010": the bracket ends the address, then only a port.
    let name = match host.find(']') {
        Some(end) if host.starts_with('[') && (host.len() == end + 1 || host[end + 1..].starts_with(':')) => {
            &host[..=end]
        }
        _ => host.split(':').next().unwrap_or(host),
    };
    matches!(name, "localhost" | "127.0.0.1" | "[::1]")
}

fn read_saved(app: &AppHandle) -> Option<Saved> {
    let v = storage::read_json(app, FILE).ok().flatten()?;
    let base = valid_base(v.get("base")?.as_str()?)?;
    let key = v.get("key")?.as_str()?.to_string();
    valid_key(&key).then_some(Saved { base, key })
}

#[derive(Serialize)]
pub struct ConnectorStatus {
    /// The saved address (not secret), or null when nothing is saved.
    base: Option<String>,
}

#[tauri::command]
pub fn connector_status(app: AppHandle) -> ConnectorStatus {
    ConnectorStatus { base: read_saved(&app).map(|s| s.base) }
}

#[tauri::command]
pub fn connector_set(app: AppHandle, base: String, key: String) -> Result<(), String> {
    let Some(base) = valid_base(&base) else {
        return Err(tr("Use an https:// address (plain http only for this computer), without ? or #.", "Nimm eine https://-Adresse (einfaches http nur für diesen Computer), ohne ? und #.").into());
    };
    let key = key.trim();
    if !valid_key(key) {
        return Err(tr("That key looks wrong: 8 to 500 characters, no spaces.", "Dieser Schlüssel sieht falsch aus: 8 bis 500 Zeichen, keine Leerzeichen.").into());
    }
    storage::write_private_json(&app, FILE, &json!({ "base": base, "key": key }))
}

#[tauri::command]
pub fn connector_clear(app: AppHandle) -> Result<(), String> {
    storage::remove_file(&app, FILE)
}

// ---------- the call ----------

#[derive(Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Briefing,
    Approvals,
    Decide,
    Task,
}

#[derive(Deserialize, Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    Approve,
    Reject,
}

#[derive(Deserialize, Debug)]
pub struct ConnectorRequest {
    action: Action,
    /// "en" | "de": the service may answer in it.
    lang: String,
    text: Option<String>,
    id: Option<String>,
    decision: Option<Decision>,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct Item {
    /// null when the service sent an id or title JarvOS won't use: the item
    /// keeps its number, but it can't be decided by voice.
    id: Option<String>,
    title: String,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct ConnectorReply {
    speech: String,
    items: Vec<Item>,
}

fn lang_of(lang: &str) -> &'static str {
    if lang.trim().to_ascii_lowercase().starts_with("de") {
        "de"
    } else {
        "en"
    }
}

/// An item id goes into the path, so only plain characters, and never just
/// dots ("." or ".." would change the path).
fn valid_id(id: &str) -> bool {
    (1..=100).contains(&id.len())
        && id.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
        && !id.chars().all(|c| c == '.')
}

enum Plan {
    Get(String),
    Post(String, Value),
}

/// The request for an action: fixed paths, checked inputs.
fn plan(base: &str, req: &ConnectorRequest) -> Result<Plan, String> {
    let lang = lang_of(&req.lang);
    match req.action {
        Action::Briefing => Ok(Plan::Get(format!("{base}/jarvos/v1/briefing?lang={lang}"))),
        Action::Approvals => Ok(Plan::Get(format!("{base}/jarvos/v1/approvals?lang={lang}"))),
        Action::Decide => {
            let id = req.id.as_deref().filter(|id| valid_id(id)).ok_or(tr("That item can't be decided.", "Über diesen Eintrag lässt sich nicht entscheiden."))?;
            let decision = req.decision.ok_or(tr("Approve or reject?", "Freigeben oder ablehnen?"))?;
            Ok(Plan::Post(
                format!("{base}/jarvos/v1/approvals/{id}"),
                json!({ "decision": decision, "lang": lang }),
            ))
        }
        Action::Task => {
            let text = req.text.as_deref().map(str::trim).filter(|t| !t.is_empty()).ok_or(tr("What should I pass on?", "Was soll ich weitergeben?"))?;
            if text.chars().count() > MAX_TASK_CHARS {
                return Err(tr("That's too long to pass on.", "Das ist zu lang zum Weitergeben.").into());
            }
            Ok(Plan::Post(format!("{base}/jarvos/v1/tasks"), json!({ "text": text, "lang": lang })))
        }
    }
}

fn clip(text: &str, max: usize) -> String {
    text.trim().chars().take(max).collect()
}

/// The service's answer, bounded: a reply is spoken, never run. Every list
/// entry keeps its place, so "number two" is the service's second item even
/// when an earlier one is unusable.
fn reply_from(body: &Value) -> Result<ConnectorReply, String> {
    let speech = body.get("speech").and_then(Value::as_str).map(|s| clip(s, MAX_SPEECH_CHARS));
    let items: Vec<Item> = body
        .get("items")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .take(MAX_ITEMS)
                .map(|it| {
                    let title = clip(it.get("title").and_then(Value::as_str).unwrap_or(""), MAX_TITLE_CHARS);
                    let id = it
                        .get("id")
                        .and_then(Value::as_str)
                        .filter(|id| valid_id(id) && !title.is_empty())
                        .map(str::to_string);
                    Item { id, title }
                })
                .collect()
        })
        .unwrap_or_default();
    match speech {
        Some(s) if !s.is_empty() => Ok(ConnectorReply { speech: s, items }),
        _ => Err(tr("The connection sent no answer I can read.", "Die Verbindung hat keine lesbare Antwort geschickt.").into()),
    }
}

/// A sentence the user can act on, never the response body.
fn describe_status(status: u16) -> String {
    match status {
        401 | 403 => tr("The connection rejected the key. Save a new one under Settings → Developer options.", "Die Verbindung hat den Schlüssel abgelehnt. Speichere unter Einstellungen → Entwickleroptionen einen neuen.").into(),
        404 => tr("The connection doesn't offer that.", "Das bietet die Verbindung nicht an.").into(),
        409 | 422 => tr("The connection refused that (it may have changed meanwhile).", "Die Verbindung hat das abgelehnt (vielleicht hat es sich inzwischen geändert).").into(),
        429 => tr("The connection is busy. Try again in a minute.", "Die Verbindung ist gerade ausgelastet. Versuch es in einer Minute nochmals.").into(),
        500..=599 => trf!("The connection had a problem (HTTP {status}). Try again later.", "Bei der Verbindung gab es ein Problem (HTTP {status}). Versuch es später nochmals."),
        _ => trf!("The connection didn't accept the request (HTTP {status}).", "Die Verbindung hat die Anfrage nicht angenommen (HTTP {status})."),
    }
}

/// For the briefing of the spoken conversation; `None` when nothing is saved
/// or it doesn't answer.
pub async fn briefing(app: &AppHandle) -> Option<String> {
    read_saved(app)?;
    let lang = tr("en", "de").to_string();
    let request = ConnectorRequest { action: Action::Briefing, lang, text: None, id: None, decision: None };
    connector_call(app.clone(), request).await.ok().map(|reply| reply.speech)
}

#[tauri::command]
pub async fn connector_call(app: AppHandle, request: ConnectorRequest) -> Result<ConnectorReply, String> {
    let saved = read_saved(&app).ok_or(not_set_up())?;
    let plan = plan(&saved.base, &request)?;
    // No redirects: the key must not follow a 3xx to another host. A plain-http
    // address on this computer skips any system proxy, which would otherwise
    // get the key and the spoken text in clear text.
    let mut builder = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none());
    if !saved.base.starts_with("https://") {
        builder = builder.no_proxy();
    }
    let client = builder.build().map_err(|_| tr("Couldn't start the request.", "Die Anfrage liess sich nicht starten.").to_string())?;
    let builder = match plan {
        Plan::Get(url) => client.get(url),
        Plan::Post(url, body) => client.post(url).json(&body),
    };
    let res = builder
        .bearer_auth(&saved.key)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                tr("The connection took too long to answer.", "Die Verbindung hat zu lange für die Antwort gebraucht.").to_string()
            } else {
                tr("Couldn't reach the connection. Check your internet connection.", "Die Verbindung ist nicht erreichbar. Prüf deine Internetverbindung.").to_string()
            }
        })?;
    let status = res.status();
    if !status.is_success() {
        log::warn!("Custom connection answered HTTP {}", status.as_u16());
        return Err(describe_status(status.as_u16()));
    }
    let body: Value = res.json().await.map_err(|_| tr("The connection sent no answer I can read.", "Die Verbindung hat keine lesbare Antwort geschickt.").to_string())?;
    reply_from(&body)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(action: Action) -> ConnectorRequest {
        ConnectorRequest { action, lang: "de-CH".into(), text: None, id: None, decision: None }
    }

    #[test]
    fn only_https_or_this_computer() {
        assert_eq!(valid_base("https://service.example.org/").as_deref(), Some("https://service.example.org"));
        assert_eq!(valid_base(" https://x.dev/api ").as_deref(), Some("https://x.dev/api"));
        assert!(valid_base("http://localhost:8010").is_some());
        assert!(valid_base("http://127.0.0.1:8010/").is_some());
        assert!(valid_base("http://[::1]:8010").is_some());
        assert!(valid_base("http://[::1]").is_some());
        assert!(valid_base("http://[::1]/api").is_some());
        assert!(valid_base("http://localhost").is_some());
        assert!(valid_base("http://[::1].evil.com").is_none());
        assert!(valid_base("http://[::2]:8010").is_none());
        assert!(valid_base("http://service.example.org").is_none());
        assert!(valid_base("http://localhost.evil.com").is_none());
        assert!(valid_base("https://").is_none());
        assert!(valid_base("https://x.dev/?a=1").is_none());
        assert!(valid_base("https://user:pw@x.dev").is_none());
        assert!(valid_base("https://x.dev/a b").is_none());
        assert!(valid_base("ftp://x.dev").is_none());
    }

    #[test]
    fn keys_are_shape_checked() {
        assert!(valid_key("jv_0123456789abcdef"));
        assert!(!valid_key("short"));
        assert!(!valid_key("has space inside"));
        assert!(!valid_key(&"x".repeat(501)));
    }

    #[test]
    fn plans_use_fixed_paths_and_checked_inputs() {
        let base = "https://x.dev";
        match plan(base, &req(Action::Briefing)).unwrap() {
            Plan::Get(url) => assert_eq!(url, "https://x.dev/jarvos/v1/briefing?lang=de"),
            Plan::Post(..) => panic!("briefing is a GET"),
        }
        let mut decide = req(Action::Decide);
        decide.id = Some("20261112-merge-pr-7".into());
        decide.decision = Some(Decision::Approve);
        match plan(base, &decide).unwrap() {
            Plan::Post(url, body) => {
                assert_eq!(url, "https://x.dev/jarvos/v1/approvals/20261112-merge-pr-7");
                assert_eq!(body, json!({ "decision": "approve", "lang": "de" }));
            }
            Plan::Get(_) => panic!("decide is a POST"),
        }
        decide.id = Some("../admin".into());
        assert!(plan(base, &decide).is_err());
        decide.id = Some("..".into());
        assert!(plan(base, &decide).is_err());
        decide.id = Some("v1.2".into());
        assert!(plan(base, &decide).is_ok());
        decide.id = Some("ok".into());
        decide.decision = None;
        assert!(plan(base, &decide).is_err());

        let mut task = req(Action::Task);
        assert!(plan(base, &task).is_err());
        task.text = Some("  Prüf den Lasttest  ".into());
        match plan(base, &task).unwrap() {
            Plan::Post(url, body) => {
                assert_eq!(url, "https://x.dev/jarvos/v1/tasks");
                assert_eq!(body, json!({ "text": "Prüf den Lasttest", "lang": "de" }));
            }
            Plan::Get(_) => panic!("task is a POST"),
        }
        task.text = Some("x".repeat(MAX_TASK_CHARS + 1));
        assert!(plan(base, &task).is_err());
    }

    #[test]
    fn replies_are_bounded_and_items_checked() {
        let body = json!({
            "speech": "  Zwei Fragen warten.  ",
            "items": [
                { "id": "a1", "title": "Merge PR 7?" },
                { "id": "../x", "title": "bad id" },
                { "id": "b2", "title": "  " },
                { "id": "c3" },
                { "id": "d4", "title": "x".repeat(400) },
                "not an object",
            ],
        });
        let reply = reply_from(&body).unwrap();
        assert_eq!(reply.speech, "Zwei Fragen warten.");
        // Unusable entries keep their number but can't be decided.
        assert_eq!(reply.items.len(), 6);
        assert_eq!(reply.items[0], Item { id: Some("a1".into()), title: "Merge PR 7?".into() });
        assert_eq!(reply.items[1], Item { id: None, title: "bad id".into() });
        assert_eq!(reply.items[2].id, None);
        assert_eq!(reply.items[3].id, None);
        assert_eq!(reply.items[4].id.as_deref(), Some("d4"));
        assert_eq!(reply.items[4].title.chars().count(), MAX_TITLE_CHARS);
        assert_eq!(reply.items[5], Item { id: None, title: String::new() });
        assert!(reply_from(&json!({ "items": [] })).is_err());
        assert!(reply_from(&json!({ "speech": "" })).is_err());
        let many: Vec<Value> = (0..30).map(|i| json!({ "id": format!("i{i}"), "title": "t" })).collect();
        assert_eq!(reply_from(&json!({ "speech": "s", "items": many })).unwrap().items.len(), MAX_ITEMS);
    }

    #[test]
    fn status_messages_never_echo_a_body() {
        assert!(describe_status(401).contains("key"));
        assert!(describe_status(404).contains("doesn't offer"));
        assert!(describe_status(503).contains("503"));
        assert!(describe_status(418).contains("418"));
    }
}
