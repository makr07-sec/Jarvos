// "Remember / remind me ..." -> the user's SignalForge inbox, through
// SignalForge's public v1 API (POST /api/v1/notes, Bearer sf_live_ key).
//
// This is the one place JarvOS talks to a remote host, and only when the
// user pasted an API key and asked to save something. The key lives in its
// own owner-only file (storage::write_private_json) and never crosses back
// into the webview: Settings can set it, clear it and ask whether one is
// set, nothing can read it. It is not part of config.json, so settings
// backups never carry it, and it is never logged.

use crate::storage;
use serde_json::{json, Value};
use std::time::Duration;
use tauri::AppHandle;

const KEY_FILE: &str = "signalforge.json";
const API_BASE: &str = "https://api.signalforge.it.com";
const KEY_PREFIX: &str = "sf_live_";
/// Anything longer than a spoken or typed note is almost certainly a mistake
/// (and would only bounce off the server's own limits).
const MAX_NOTE_CHARS: usize = 4000;
const MAX_TITLE_CHARS: usize = 80;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(12);

const NO_KEY_HINT: &str = "No SignalForge API key is set. In SignalForge open Settings, then \
API Keys, create a key, and paste it into JarvOS Settings under SignalForge inbox.";

fn read_key(app: &AppHandle) -> Option<String> {
    storage::read_json(app, KEY_FILE)
        .ok()
        .flatten()
        .and_then(|v| v.get("api_key").and_then(|k| k.as_str().map(String::from)))
        .filter(|k| valid_key(k))
}

/// Shape check only (SignalForge keys start with `sf_live_`); it keeps a
/// pasted password or half a key out of the file and out of a header.
fn valid_key(key: &str) -> bool {
    key.len() > KEY_PREFIX.len()
        && key.len() <= 200
        && key.starts_with(KEY_PREFIX)
        && key.chars().all(|c| c.is_ascii_graphic())
}

fn html_escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

/// First line of the note, capped, as the note's title. The full text is
/// always in the body, so the cap only shortens the list entry.
fn title_for(text: &str) -> String {
    let first = text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    let mut title: String = first.chars().take(MAX_TITLE_CHARS).collect();
    if first.chars().count() > MAX_TITLE_CHARS {
        title.push('\u{2026}');
    }
    title
}

/// Request body for `POST /api/v1/notes`. `content` is HTML, so the spoken
/// text is escaped, one paragraph per line.
fn note_body(text: &str) -> Value {
    let content: String = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(|l| format!("<p>{}</p>", html_escape(l)))
        .collect();
    json!({
        "title": title_for(text),
        "content": content,
        "folder": "inbox",
        "tags": ["jarvos"],
    })
}

/// A sentence the user can act on, never the raw response body.
fn describe_status(status: u16) -> String {
    match status {
        401 | 403 => "SignalForge rejected the API key. Create a new one in SignalForge \
under Settings, API Keys, and paste it into JarvOS Settings."
            .into(),
        402 => "Your SignalForge storage is full, so the note wasn't saved.".into(),
        429 => "SignalForge is rate limiting this key. Try again in a minute.".into(),
        500..=599 => format!("SignalForge had a problem (HTTP {status}). Try again later."),
        _ => format!("SignalForge didn't accept the note (HTTP {status})."),
    }
}

#[tauri::command]
pub fn inbox_status(app: AppHandle) -> bool {
    read_key(&app).is_some()
}

#[tauri::command]
pub fn inbox_set_key(app: AppHandle, key: String) -> Result<(), String> {
    let key = key.trim();
    if !valid_key(key) {
        return Err(format!(
            "That doesn't look like a SignalForge API key (they start with {KEY_PREFIX})."
        ));
    }
    storage::write_private_json(&app, KEY_FILE, &json!({ "api_key": key }))
}

#[tauri::command]
pub fn inbox_clear_key(app: AppHandle) -> Result<(), String> {
    storage::remove_file(&app, KEY_FILE)
}

#[tauri::command]
pub async fn inbox_add(app: AppHandle, text: String) -> Result<(), String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("There was nothing to save.".into());
    }
    if text.chars().count() > MAX_NOTE_CHARS {
        return Err(format!(
            "That's too long for a note (over {MAX_NOTE_CHARS} characters)."
        ));
    }
    let Some(key) = read_key(&app) else {
        return Err(NO_KEY_HINT.into());
    };
    let client = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|_| "Couldn't start the request to SignalForge.".to_string())?;
    let res = client
        .post(format!("{API_BASE}/api/v1/notes"))
        .bearer_auth(&key)
        .json(&note_body(text))
        .send()
        .await
        // The error text of a failed request can name the URL but never the
        // key; still, only a fixed sentence goes back to the caller.
        .map_err(|_| "Couldn't reach SignalForge. Check your internet connection.".to_string())?;
    let status = res.status();
    if status.is_success() {
        Ok(())
    } else {
        Err(describe_status(status.as_u16()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_sf_live_keys() {
        assert!(valid_key("sf_live_abc123"));
        assert!(!valid_key("sf_live_"));
        assert!(!valid_key("hunter2"));
        assert!(!valid_key("sf_live_has space"));
        assert!(!valid_key("sf_live_line\nbreak"));
        assert!(!valid_key(&format!("sf_live_{}", "x".repeat(300))));
    }

    #[test]
    fn escapes_html_in_the_note_body() {
        let body = note_body("call <b>Anna</b> & \"Bob\"\nsecond line");
        assert_eq!(
            body["content"],
            "<p>call &lt;b&gt;Anna&lt;/b&gt; &amp; &quot;Bob&quot;</p><p>second line</p>"
        );
        assert_eq!(body["folder"], "inbox");
        assert_eq!(body["tags"], json!(["jarvos"]));
    }

    #[test]
    fn title_is_the_first_line_and_only_long_ones_are_shortened() {
        assert_eq!(title_for("  buy milk \nlater"), "buy milk");
        assert_eq!(title_for("\n\nremind me"), "remind me");
        let long = "a".repeat(120);
        let title = title_for(&long);
        assert_eq!(title.chars().count(), MAX_TITLE_CHARS + 1);
        assert!(title.ends_with('\u{2026}'));
        assert_eq!(
            title_for(&"b".repeat(MAX_TITLE_CHARS)),
            "b".repeat(MAX_TITLE_CHARS)
        );
    }

    #[test]
    fn status_messages_never_echo_a_body() {
        assert!(describe_status(401).contains("API key"));
        assert!(describe_status(402).contains("storage"));
        assert!(describe_status(429).contains("rate limiting"));
        assert!(describe_status(503).contains("503"));
        assert!(describe_status(418).contains("418"));
    }
}
