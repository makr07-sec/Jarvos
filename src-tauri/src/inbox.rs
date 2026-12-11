// "Remember / remind me ..." -> the user's SignalForge inbox, and "what do my
// notes say about ..." -> a search of their notes, through SignalForge's
// public v1 API (POST /api/v1/notes, GET /api/v1/search, Bearer sf_live_ key).
//
// JarvOS talks to SignalForge only when the user pasted an API key and asked
// to save or look up something. The key lives in its
// own owner-only file (storage::write_private_json) and never crosses back
// into the webview: Settings can set it, clear it and ask whether one is
// set, nothing can read it. It is not part of config.json, so settings
// backups never carry it, and it is never logged.

use crate::lang::{tr, trf};
use crate::storage;
use serde::Serialize;
use serde_json::{json, Value};
use std::time::Duration;
use tauri::AppHandle;

const KEY_FILE: &str = "signalforge.json";
const API_BASE: &str = "https://api.signalforge.it.com";
const KEY_PREFIX: &str = "sf_live_";
/// Anything longer than a spoken or typed note is almost certainly a mistake
/// (and would only bounce off the server's own limits).
const MAX_NOTE_CHARS: usize = 4000;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(12);
/// A spoken topic is a few words; anything longer is a misheard sentence.
const MAX_QUERY_CHARS: usize = 200;
/// The best match is read out with its excerpt, the next ones by title.
const SEARCH_LIMIT: usize = 3;
const FETCH_LIMIT: usize = 8;
const TITLE_MAX_CHARS: usize = 120;
const EXCERPT_MAX_CHARS: usize = 280;

fn no_key_hint() -> &'static str {
    tr("No SignalForge API key is set. In SignalForge open Settings, then \
API Keys, create a key, and paste it into JarvOS Settings under SignalForge inbox.", "Es ist kein SignalForge-API-Schlüssel gespeichert. Öffne in SignalForge Einstellungen, dann API Keys, erstelle einen Schlüssel und füge ihn in den JarvOS-Einstellungen unter SignalForge-Inbox ein.")
}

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

/// First line of the note, as the note's title.
fn title_for(text: &str) -> &str {
    text.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("")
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
        401 | 403 => tr("SignalForge rejected the API key. Create a new one in SignalForge \
under Settings, API Keys, and paste it into JarvOS Settings.", "SignalForge hat den API-Schlüssel abgelehnt. Erstelle in SignalForge unter Einstellungen, API Keys, einen neuen und füge ihn in den JarvOS-Einstellungen ein.")
            .into(),
        402 => tr("Your SignalForge storage is full, so the note wasn't saved.", "Dein SignalForge-Speicher ist voll, darum wurde die Notiz nicht gespeichert.").into(),
        429 => tr("SignalForge is rate limiting this key. Try again in a minute.", "SignalForge bremst diesen Schlüssel gerade. Versuch es in einer Minute nochmals.").into(),
        500..=599 => trf!("SignalForge had a problem (HTTP {status}). Try again later.", "Bei SignalForge gab es ein Problem (HTTP {status}). Versuch es später nochmals."),
        _ => trf!("SignalForge didn't accept the note (HTTP {status}).", "SignalForge hat die Notiz nicht angenommen (HTTP {status})."),
    }
}

/// One note found by the search, as JarvOS reads it out.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NoteHit {
    pub title: String,
    pub excerpt: String,
}

/// What a search found: the best open notes, and how many PIN-locked notes
/// matched besides. Locked notes are never named: their titles would say
/// out loud that a private note mentions the topic.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Default)]
pub struct NotesFound {
    pub hits: Vec<NoteHit>,
    pub locked: usize,
}

/// Whitespace collapsed, at most `max` characters (an ellipsis marks a cut).
fn clip(text: &str, max: usize) -> String {
    let words = collapse(text);
    if words.chars().count() <= max {
        return words;
    }
    let cut: String = words.chars().take(max - 1).collect();
    format!("{}\u{2026}", cut.trim_end())
}

fn collapse(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// `text` without a leading `prefix`, ignoring case; None if it doesn't start so.
fn without_prefix<'a>(text: &'a str, prefix: &str) -> Option<&'a str> {
    if prefix.is_empty() {
        return None;
    }
    let mut chars = text.char_indices();
    for p in prefix.chars() {
        let (_, c) = chars.next()?;
        if !c.to_lowercase().eq(p.to_lowercase()) {
            return None;
        }
    }
    Some(chars.next().map_or("", |(at, _)| &text[at..]))
}

/// `text` without a trailing `suffix`, ignoring case; None if it doesn't end so.
fn without_suffix<'a>(text: &'a str, suffix: &str) -> Option<&'a str> {
    if suffix.is_empty() {
        return None;
    }
    let mut chars = text.char_indices().rev();
    let mut at = text.len();
    for p in suffix.chars().rev() {
        let (i, c) = chars.next()?;
        if !c.to_lowercase().eq(p.to_lowercase()) {
            return None;
        }
        at = i;
    }
    Some(&text[..at])
}

/// SignalForge's excerpt as plain words for speech. The excerpt is cut from
/// the note's search text, which is its title, body and tags in one line, so
/// a leading title and trailing tags are dropped (the title is read anyway).
/// `<mark>` highlights go; HTML escapes are undone only for the fallback
/// excerpt (`escaped`), the only one SignalForge escapes, `&amp;` last.
fn plain_excerpt(snippet: &str, escaped: bool, title: &str, tags: &[String]) -> String {
    let mut text = snippet.replace("<mark>", "").replace("</mark>", "");
    if escaped {
        text = text
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&#x27;", "'")
            .replace("&#39;", "'")
            .replace("&amp;", "&");
    }
    let mut text = collapse(&text);
    if let Some(rest) = without_prefix(&text, &collapse(title)) {
        text = rest.trim_start_matches(|c: char| c.is_whitespace() || ":-\u{2013}".contains(c)).to_string();
    }
    if let Some(rest) = without_suffix(&text, &collapse(&tags.join(" "))) {
        text = rest.trim_end().to_string();
    }
    clip(&text, EXCERPT_MAX_CHARS)
}

/// The tags of a search row (`tags_json` is a JSON list in a string).
fn tags_of(row: &Value) -> Vec<String> {
    row.get("tags_json")
        .and_then(Value::as_str)
        .and_then(|raw| serde_json::from_str::<Vec<String>>(raw).ok())
        .unwrap_or_default()
}

/// A `GET /api/v1/search` answer, best first: at most SEARCH_LIMIT open
/// notes, and the count of locked ones. A row without a title is skipped,
/// never guessed.
fn found_from(body: &Value) -> NotesFound {
    let mut found = NotesFound::default();
    let Some(rows) = body.get("results").and_then(Value::as_array) else {
        return found;
    };
    for row in rows {
        if row.get("pin_locked").and_then(Value::as_bool).unwrap_or(false) {
            found.locked += 1;
            continue;
        }
        let Some(title) = row.get("title").and_then(Value::as_str) else {
            continue;
        };
        if found.hits.len() == SEARCH_LIMIT {
            continue;
        }
        let snippet = row.get("snippet").and_then(Value::as_str).unwrap_or("");
        // Only the fallback (ILIKE) rows come without a rank, and only their excerpt is escaped.
        let escaped = row.get("rank").is_none();
        found.hits.push(NoteHit {
            title: clip(title, TITLE_MAX_CHARS),
            excerpt: plain_excerpt(snippet, escaped, title, &tags_of(row)),
        });
    }
    found
}

/// A query string value, percent-encoded byte by byte (RFC 3986: only the
/// unreserved characters stay as they are). reqwest is built without its
/// `query` feature.
fn encode_query(value: &str) -> String {
    let mut out = String::with_capacity(value.len() * 3);
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(char::from(b));
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// More rows than are read out, so skipped and locked rows leave room.
fn search_url(query: &str) -> String {
    format!("{API_BASE}/api/v1/search?q={}&limit={FETCH_LIMIT}", encode_query(query))
}

/// SignalForge needs every word of a query to match. When several words
/// found nothing, the longest one is the most specific to try on its own.
fn fallback_word(query: &str) -> Option<&str> {
    let mut words = query.split_whitespace();
    let first = words.next()?;
    let longest = words.fold(first, |best, w| if w.chars().count() > best.chars().count() { w } else { best });
    (longest != query && longest.chars().count() >= 3).then_some(longest)
}

fn describe_search_status(status: u16) -> String {
    match status {
        401 | 403 | 429 | 500..=599 => describe_status(status),
        _ => trf!("SignalForge couldn't search your notes (HTTP {status}).", "SignalForge konnte deine Notizen nicht durchsuchen (HTTP {status})."),
    }
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|_| tr("Couldn't start the request to SignalForge.", "Die Anfrage an SignalForge liess sich nicht starten.").to_string())
}

#[tauri::command]
pub fn inbox_status(app: AppHandle) -> bool {
    read_key(&app).is_some()
}

#[tauri::command]
pub fn inbox_set_key(app: AppHandle, key: String) -> Result<(), String> {
    let key = key.trim();
    if !valid_key(key) {
        return Err(trf!(
            "That doesn't look like a SignalForge API key (they start with {KEY_PREFIX}).", "Das sieht nicht nach einem SignalForge-API-Schlüssel aus (er beginnt mit {KEY_PREFIX})."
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
        return Err(tr("There was nothing to save.", "Es gab nichts zu speichern.").into());
    }
    if text.chars().count() > MAX_NOTE_CHARS {
        return Err(trf!(
            "That's too long for a note (over {MAX_NOTE_CHARS} characters).", "Das ist zu lang für eine Notiz (über {MAX_NOTE_CHARS} Zeichen)."
        ));
    }
    let Some(key) = read_key(&app) else {
        return Err(no_key_hint().into());
    };
    let res = client()?
        .post(format!("{API_BASE}/api/v1/notes"))
        .bearer_auth(&key)
        .json(&note_body(text))
        .send()
        .await
        // The error text of a failed request can name the URL but never the
        // key; still, only a fixed sentence goes back to the caller.
        .map_err(|_| tr("Couldn't reach SignalForge. Check your internet connection.", "SignalForge ist nicht erreichbar. Prüf deine Internetverbindung.").to_string())?;
    let status = res.status();
    if status.is_success() {
        Ok(())
    } else {
        Err(describe_status(status.as_u16()))
    }
}

async fn search(key: &str, query: &str) -> Result<NotesFound, String> {
    let res = client()?
        .get(search_url(query))
        .bearer_auth(key)
        .send()
        .await
        .map_err(|_| tr("Couldn't reach SignalForge. Check your internet connection.", "SignalForge ist nicht erreichbar. Prüf deine Internetverbindung.").to_string())?;
    let status = res.status();
    if !status.is_success() {
        return Err(describe_search_status(status.as_u16()));
    }
    let body: Value = res
        .json()
        .await
        .map_err(|_| tr("SignalForge sent an answer JarvOS couldn't read.", "SignalForge hat eine Antwort geschickt, die JarvOS nicht lesen kann.").to_string())?;
    Ok(found_from(&body))
}

/// "What do my notes say about ...": the best matching notes, read-only.
/// Only the topic words leave the computer; what comes back is spoken and
/// shown, never stored.
#[tauri::command]
pub async fn inbox_search(app: AppHandle, query: String) -> Result<NotesFound, String> {
    let query = collapse(&query);
    if query.is_empty() {
        return Err(tr("There was nothing to search for.", "Es gab nichts zu suchen.").into());
    }
    if query.chars().count() > MAX_QUERY_CHARS {
        return Err(trf!(
            "That's too long to search for (over {MAX_QUERY_CHARS} characters).", "Das ist zu lang zum Suchen (über {MAX_QUERY_CHARS} Zeichen)."
        ));
    }
    let Some(key) = read_key(&app) else {
        return Err(no_key_hint().into());
    };
    let found = search(&key, &query).await?;
    match fallback_word(&query) {
        Some(word) if found.hits.is_empty() && found.locked == 0 => search(&key, word).await,
        _ => Ok(found),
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
    fn title_is_the_whole_first_line() {
        assert_eq!(title_for("  buy milk \nlater"), "buy milk");
        assert_eq!(title_for("\n\nremind me"), "remind me");
        let long = "a".repeat(500);
        assert_eq!(title_for(&long), long);
    }

    #[test]
    fn status_messages_never_echo_a_body() {
        assert!(describe_status(401).contains("API key"));
        assert!(describe_status(402).contains("storage"));
        assert!(describe_status(429).contains("rate limiting"));
        assert!(describe_status(503).contains("503"));
        assert!(describe_status(418).contains("418"));
        assert!(describe_search_status(401).contains("API key"));
        assert!(describe_search_status(502).contains("502"));
        assert!(describe_search_status(422).contains("search"));
    }

    #[test]
    fn search_url_encodes_every_spoken_word() {
        assert_eq!(
            search_url("Preise & Rabatte?"),
            "https://api.signalforge.it.com/api/v1/search?q=Preise%20%26%20Rabatte%3F&limit=8"
        );
        assert_eq!(encode_query("Z\u{fc}rich#1/2=x"), "Z%C3%BCrich%231%2F2%3Dx");
        assert_eq!(encode_query("a-b_c.d~e"), "a-b_c.d~e");
    }

    #[test]
    fn excerpts_are_plain_words() {
        // The ranked excerpt is SignalForge's raw text: only the highlights go.
        assert_eq!(
            plain_excerpt("the <mark>pricing</mark> for Pro &amp; Team", false, "", &[]),
            "the pricing for Pro &amp; Team"
        );
        // The fallback excerpt is escaped; an escaped "&lt;" written in the note stays.
        assert_eq!(
            plain_excerpt(
                "\u{2026}for &quot;Pro&quot; &amp; Team\n  plans, a &amp;lt; b &lt;c&gt; it&#39;s\u{2026}",
                true,
                "",
                &[]
            ),
            "\u{2026}for \"Pro\" & Team plans, a &lt; b <c> it's\u{2026}"
        );
        let long = plain_excerpt(&"word ".repeat(200), false, "", &[]);
        assert_eq!(long.chars().count(), EXCERPT_MAX_CHARS);
        assert!(long.ends_with('\u{2026}'));
    }

    #[test]
    fn excerpts_drop_the_title_and_the_tags() {
        let tags = vec!["jarvos".to_string(), "Money".to_string()];
        assert_eq!(
            plain_excerpt("<mark>Pricing</mark> 2027: Pro stays at 9 francs jarvos money", false, "Pricing  2027", &tags),
            "Pro stays at 9 francs"
        );
        // Neither one when the excerpt is cut from the middle of the note.
        assert_eq!(
            plain_excerpt("stays at 9 <mark>francs</mark> for now", false, "Pricing 2027", &tags),
            "stays at 9 francs for now"
        );
        assert_eq!(without_prefix("\u{c4}pfel und Birnen", "\u{e4}PFEL"), Some(" und Birnen"));
        assert_eq!(without_prefix("Apfel", "Apfelbaum"), None);
        assert_eq!(without_prefix("Apfel", "Apfel"), Some(""));
        assert_eq!(without_suffix("note jarvos", "JARVOS"), Some("note "));
        assert_eq!(without_suffix("vos", "jarvos"), None);
        assert_eq!(without_suffix("anything", ""), None);
    }

    #[test]
    fn found_keeps_the_order_and_never_names_locked_notes() {
        let body = json!({
            "query": "pricing",
            "results": [
                { "id": "1", "title": "  Pricing   2027 ", "snippet": "Pricing 2027 the <mark>pricing</mark> plan", "tags_json": "[]", "rank": 0.5, "pin_locked": false },
                { "id": "2", "title": "Diary", "snippet": "", "pin_locked": true },
                { "id": "3", "snippet": "no title: skipped" },
                { "id": "4", "title": "Team notes", "snippet": "", "tags_json": "not json" },
                { "id": "5", "title": "Third", "snippet": "a &amp; b" },
                { "id": "6", "title": "Fourth", "snippet": "beyond the limit" },
                { "id": "7", "title": "Secret", "pin_locked": true }
            ]
        });
        assert_eq!(
            found_from(&body),
            NotesFound {
                hits: vec![
                    NoteHit { title: "Pricing 2027".into(), excerpt: "the pricing plan".into() },
                    NoteHit { title: "Team notes".into(), excerpt: String::new() },
                    NoteHit { title: "Third".into(), excerpt: "a & b".into() },
                ],
                locked: 2,
            }
        );
        assert_eq!(found_from(&json!({ "results": [] })), NotesFound::default());
        assert_eq!(found_from(&json!({ "error": "nope" })), NotesFound::default());
    }

    #[test]
    fn a_fruitless_query_is_tried_once_by_its_longest_word() {
        assert_eq!(fallback_word("Preise 2027 Rabatte"), Some("Rabatte"));
        assert_eq!(fallback_word("Preisliste"), None);
        assert_eq!(fallback_word("a an"), None);
        assert_eq!(fallback_word("Anna Ott"), Some("Anna"));
    }

    #[test]
    fn clip_cuts_at_characters_not_bytes() {
        assert_eq!(clip("  a  b ", 10), "a b");
        assert_eq!(clip(&"\u{e4}".repeat(10), 5), "\u{e4}\u{e4}\u{e4}\u{e4}\u{2026}");
    }
}
