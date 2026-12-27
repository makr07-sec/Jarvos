// A small MCP client: what tools an app has, and calling one. HelveticLabs'
// apps speak MCP over plain HTTP without sessions, so every request stands on
// its own. Everything an app sends is checked for its shape and cut to size.

use crate::lang::{tr, trf};
use reqwest::{Client, Url};
use serde_json::{json, Value};
use std::time::Duration;

const MAX_TOOLS: usize = 20;
const MAX_DESCRIPTION: usize = 1_500;
/// An app sends a long note in parts of up to 30,000 characters.
const MAX_TEXT: usize = 80_000;
/// The apps may wait for their own limits before they answer.
const CALL_TIME: Duration = Duration::from_secs(60);
/// About 6 MB of picture as base64.
const MAX_IMAGE: usize = 8_000_000;

/// A tool of an app, as Claude gets to see it.
#[derive(Debug, Clone, PartialEq)]
pub struct Tool {
    /// The app's short name, e.g. "notes".
    pub app: String,
    pub app_name: String,
    pub name: String,
    pub title: String,
    pub description: String,
    pub schema: Value,
    /// It changes something, so the user is asked first.
    pub asks: bool,
}

#[derive(Debug)]
pub enum Fail {
    /// The token doesn't count any more.
    SignedOut,
    /// A sentence for the user or for Claude.
    Said(String),
}

impl Fail {
    pub fn text(self) -> String {
        match self {
            Fail::SignedOut => tr("The connection with HelveticLabs has ended. Connect again in Settings → Conversation.", "Die Verbindung mit HelveticLabs ist beendet. Verbinde dich unter Einstellungen → Gespräch neu.").into(),
            Fail::Said(text) => text,
        }
    }
}

/// An app's address: public https, nothing hidden in it.
pub fn valid_address(url: &str) -> Option<Url> {
    let url = Url::parse(url).ok()?;
    let named = url.host_str().is_some_and(|h| h.contains('.') && h.parse::<std::net::IpAddr>().is_err());
    let test = cfg!(test) && url.host_str() == Some("127.0.0.1");
    ((url.scheme() == "https" && named) || test).then_some(url).filter(|u| u.username().is_empty() && u.password().is_none())
}

pub fn unreachable(name: &str) -> String {
    trf!("{name} can't be reached right now.", "{name} ist gerade nicht erreichbar.")
}

/// A change was sent, but whether it was made isn't known.
fn unsure(name: &str) -> String {
    trf!(
        "{name} didn't answer. It may have been done all the same: look there before trying again.",
        "{name} hat nicht geantwortet. Vielleicht ist es trotzdem passiert: Schau dort nach, bevor du es nochmals versuchst."
    )
}

async fn ask(http: &Client, app_name: &str, url: Url, token: &str, method: &str, params: Value, changes: bool) -> Result<Value, Fail> {
    let lost = || Fail::Said(if changes { unsure(app_name) } else { unreachable(app_name) });
    let answer = http
        .post(url)
        .timeout(CALL_TIME)
        .bearer_auth(token)
        .header("Accept", "application/json, text/event-stream")
        .header("Accept-Language", tr("en", "de"))
        .json(&json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }))
        .send()
        .await
        .map_err(|e| if e.is_connect() { Fail::Said(unreachable(app_name)) } else { lost() })?;
    let status = answer.status().as_u16();
    let stream = answer.headers().get("content-type").and_then(|v| v.to_str().ok()).is_some_and(|t| t.starts_with("text/event-stream"));
    let body = answer.text().await.map_err(|_| lost())?;
    if status == 401 {
        return Err(Fail::SignedOut);
    }
    let body = if stream { last_event(&body) } else { serde_json::from_str(&body).unwrap_or(Value::Null) };
    if status != 200 {
        log::warn!("{app_name} answered HTTP {status}");
        // A 5xx without a sentence comes from something between here and the app.
        return Err(refusal(&body).map(Fail::Said).unwrap_or_else(|| if status >= 500 { lost() } else { Fail::Said(unreachable(app_name)) }));
    }
    if !body["result"].is_object() {
        return Err(Fail::Said(trf!("{app_name} sent no answer JarvOS can read.", "{app_name} hat keine lesbare Antwort geschickt.")));
    }
    Ok(body["result"].clone())
}

/// The answer in an event stream: the last `data:` that is a JSON object.
fn last_event(body: &str) -> Value {
    body.lines()
        .rev()
        .filter_map(|line| line.strip_prefix("data:"))
        .find_map(|data| serde_json::from_str::<Value>(data.trim()).ok().filter(Value::is_object))
        .unwrap_or(Value::Null)
}

/// The sentence an app refuses with: `{"message": ...}` or `{"error": {"message": ...}}`.
fn refusal(body: &Value) -> Option<String> {
    let text = body["message"].as_str().or(body["error"]["message"].as_str())?.trim();
    (!text.is_empty()).then(|| cut(text, 300))
}

pub fn cut(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let kept: String = text.chars().take(max).collect();
    format!("{kept} [... cut]")
}

/// The beginning and the end of a long text. The end says how a command went,
/// or where an app's answer goes on.
pub fn ends(text: &str, max: usize) -> String {
    let count = text.chars().count();
    if count <= max {
        return text.to_string();
    }
    let half = max / 2;
    let head: String = text.chars().take(half).collect();
    let tail: String = text.chars().skip(count - half).collect();
    format!("{head}\n[... {} characters left out ...]\n{tail}", count - 2 * half)
}

pub async fn tools(http: &Client, app: &str, app_name: &str, url: Url, token: &str) -> Result<Vec<Tool>, Fail> {
    let result = ask(http, app_name, url, token, "tools/list", json!({}), false).await?;
    Ok(result["tools"].as_array().into_iter().flatten().filter_map(|t| tool_from(app, app_name, t)).take(MAX_TOOLS).collect())
}

/// Only what fits the owner's rules: reading goes without asking, creating or
/// ticking off after a yes. A tool that may delete or overwrite something, or
/// doesn't say, isn't offered at all.
fn tool_from(app: &str, app_name: &str, tool: &Value) -> Option<Tool> {
    let plain = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    let name = tool["name"].as_str().filter(|n| plain(n))?;
    let hints = &tool["annotations"];
    let reads = hints["readOnlyHint"] == true;
    if !reads && hints["destructiveHint"] != false {
        return None;
    }
    // Claude Code puts "mcp__jarvos__" in front; 64 characters are the limit.
    if !plain(app) || app.len() + name.len() + "mcp__jarvos____".len() > 64 {
        return None;
    }
    let title = tool["title"].as_str().or(hints["title"].as_str()).unwrap_or(name);
    Some(Tool {
        app: app.into(),
        app_name: app_name.into(),
        name: name.into(),
        title: cut(title, 80),
        description: cut(tool["description"].as_str().unwrap_or(""), MAX_DESCRIPTION),
        schema: Some(&tool["inputSchema"]).filter(|s| s["type"] == "object").cloned().unwrap_or_else(|| json!({ "type": "object" })),
        asks: !reads,
    })
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Answer {
    pub text: String,
    /// A picture, base64.
    pub image: Option<String>,
    pub failed: bool,
}

pub async fn call(http: &Client, tool: &Tool, url: Url, token: &str, args: &Value) -> Result<Answer, Fail> {
    let args = if args.is_object() { args.clone() } else { json!({}) };
    let result = ask(http, &tool.app_name, url, token, "tools/call", json!({ "name": tool.name, "arguments": args }), tool.asks).await?;
    Ok(answer_from(&result))
}

fn answer_from(result: &Value) -> Answer {
    let parts = || result["content"].as_array().into_iter().flatten();
    let texts: Vec<&str> = parts().filter(|p| p["type"] == "text").filter_map(|p| p["text"].as_str()).collect();
    let picture = |p: &&Value| p["type"] == "image" && matches!(p["mimeType"].as_str(), Some("image/png" | "image/jpeg"));
    Answer {
        text: ends(&texts.join("\n"), MAX_TEXT),
        image: parts().find(picture).and_then(|p| p["data"].as_str()).filter(|d| d.len() <= MAX_IMAGE).map(String::from),
        failed: result["isError"] == true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offers_reading_and_adding_but_nothing_that_can_destroy() {
        let from = |annotations: Value| tool_from("notes", "Notes", &json!({ "name": "x", "annotations": annotations })).map(|t| t.asks);
        assert_eq!(from(json!({ "readOnlyHint": true })), Some(false));
        assert_eq!(from(json!({ "readOnlyHint": false, "destructiveHint": false })), Some(true));
        assert_eq!(from(json!({ "destructiveHint": false })), Some(true));
        // MCP says: without a word, a tool may destroy.
        for unclear in [json!(null), json!({}), json!({ "readOnlyHint": false }), json!({ "readOnlyHint": "yes" }), json!({ "destructiveHint": true })] {
            assert_eq!(from(unclear.clone()), None, "{unclear}");
        }
    }

    #[test]
    fn a_tool_keeps_its_texts_in_bounds() {
        let read = json!({ "readOnlyHint": true, "title": "Look" });
        let tool = tool_from("notes", "Notes", &json!({ "name": "find", "description": "d".repeat(5000), "annotations": read, "inputSchema": "nonsense" })).unwrap();
        assert_eq!((tool.title.as_str(), tool.schema), ("Look", json!({ "type": "object" })));
        assert!(tool.description.chars().count() < MAX_DESCRIPTION + 20);
        for name in ["", "a b", "a/b", "ä", &"x".repeat(60)] {
            assert!(tool_from("notes", "Notes", &json!({ "name": name, "annotations": read })).is_none(), "{name}");
        }
        assert!(tool_from("no tes", "Notes", &json!({ "name": "find", "annotations": read })).is_none());
    }

    #[test]
    fn reads_answers_of_both_kinds() {
        let event = "event: message\ndata: {\"result\":{\"tools\":[]}}\n\n";
        assert!(last_event(event)["result"]["tools"].is_array());
        assert_eq!(last_event("data: nothing"), Value::Null);
        let answer = answer_from(&json!({ "isError": true, "content": [
            { "type": "text", "text": "one" },
            { "type": "image", "data": "AAAA", "mimeType": "image/svg+xml" },
            { "type": "image", "data": "BBBB", "mimeType": "image/jpeg" },
            { "type": "text", "text": "two" },
        ] }));
        assert_eq!(answer, Answer { text: "one\ntwo".into(), image: Some("BBBB".into()), failed: true });
        assert_eq!(answer_from(&json!({})), Answer::default());
        // Where to go on stands at the end of a long part.
        let part = format!("{}\"next_offset\": 30000", "x".repeat(MAX_TEXT * 2));
        let long = answer_from(&json!({ "content": [{ "type": "text", "text": part }] })).text;
        assert!(long.ends_with("\"next_offset\": 30000") && long.chars().count() < MAX_TEXT + 100);
    }

    #[test]
    fn a_refusal_is_the_apps_own_sentence() {
        assert_eq!(refusal(&json!({ "error": { "code": "x", "message": "Sign in once." } })).as_deref(), Some("Sign in once."));
        assert_eq!(refusal(&json!({ "error": "x", "message": "Not yours." })).as_deref(), Some("Not yours."));
        assert_eq!(refusal(&json!({ "error": "x" })), None);
    }

    #[test]
    fn app_addresses_are_public_https() {
        assert!(valid_address("https://api.example.org/mcp").is_some());
        for bad in ["http://api.example.org/mcp", "https://localhost/mcp", "https://10.0.0.1/mcp", "https://me@example.org/mcp", "file:///x", "x"] {
            assert!(valid_address(bad).is_none(), "{bad}");
        }
    }
}
