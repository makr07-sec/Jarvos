// Optional Claude reasoning core: opt-in, off by default.
//
// Claude never gets tools here. It returns the same structured intent the
// local model does (or a short spoken answer), and JarvOS' own allowlist
// decides what runs (frontend/src/llm/intent.ts decide()).
//
// Two ways to reach it:
// - The user's own Anthropic API key, POST /v1/messages. The key lives in its
//   own owner-only file (storage::write_private_json), like the SignalForge
//   key: Settings can set it, clear it and ask whether one is set, nothing can
//   read it back. It is not part of config.json and never logged.
// - The owner's own signed-in Claude Code CLI (`claude -p`). This works only
//   after the owner code was entered under the developer options, so it is
//   never offered to other users: third-party apps may not offer claude.ai
//   sign-in or its usage limits.

use crate::lang::{tr, trf};
use crate::{helveticlabs, storage};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::AppHandle;

const KEY_FILE: &str = "anthropic.json";
const OWNER_FILE: &str = "owner.json";
const API_URL: &str = "https://api.anthropic.com/v1/messages";
const API_VERSION: &str = "2026-10-21";
const KEY_PREFIX: &str = "sk-ant-";
/// Fast and cheap: a voice command needs a short structured answer.
const MODEL: &str = "claude-haiku-5-5";
const CLI_MODEL: &str = "haiku";
const MAX_TOKENS: u32 = 2048;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(25);
const CLI_TIMEOUT: Duration = Duration::from_secs(60);
/// SHA-256 of the owner code. The code itself is not in the source; it is a
/// random 20-character code (about 99 bits), so the public hash can't be
/// reversed by guessing.
const OWNER_CODE_SHA256: &str = "b68a64f4d46dd4d152321520c2ce0fdbfd4a3272d5f96916fd93d362e6f26db5";

// What the webview may send. Generous for a skill list, far below anything
// that would be a mistake to pay for.
const MAX_SYSTEM_CHARS: usize = 60_000;
const MAX_MESSAGE_CHARS: usize = 4_000;
const MAX_MESSAGES: usize = 6;
const MAX_SCHEMA_CHARS: usize = 20_000;

fn no_key_hint() -> &'static str {
    tr("No Anthropic API key is set. Create one in the Anthropic Console under \
API keys and paste it into JarvOS Settings under Claude.", "Es ist kein Anthropic-API-Schlüssel gespeichert. Erstelle in der Anthropic Console unter API keys einen und füge ihn in den JarvOS-Einstellungen unter Claude ein.")
}

// ---------- API key ----------

/// Shape check only (Anthropic keys start with `sk-ant-`); it keeps a pasted
/// password or half a key out of the file and out of a header.
fn valid_key(key: &str) -> bool {
    key.len() > KEY_PREFIX.len()
        && key.len() <= 300
        && key.starts_with(KEY_PREFIX)
        && key.chars().all(|c| c.is_ascii_graphic())
}

fn read_key(app: &AppHandle) -> Option<String> {
    storage::read_json(app, KEY_FILE)
        .ok()
        .flatten()
        .and_then(|v| v.get("api_key").and_then(|k| k.as_str().map(String::from)))
        .filter(|k| valid_key(k))
}

// ---------- owner code ----------

fn sha256_hex(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn code_matches(code: &str, expected_sha256: &str) -> bool {
    sha256_hex(code.trim()) == expected_sha256
}

/// The code itself is kept (owner-only file) and checked on every use, so a
/// hand-made file without it unlocks nothing.
pub(crate) fn owner_unlocked(app: &AppHandle) -> bool {
    storage::read_json(app, OWNER_FILE)
        .ok()
        .flatten()
        .and_then(|v| v.get("code").and_then(|c| c.as_str().map(String::from)))
        .is_some_and(|c| code_matches(&c, OWNER_CODE_SHA256))
}

#[derive(Serialize)]
pub struct ClaudeStatus {
    key_set: bool,
    owner: bool,
}

#[tauri::command]
pub fn claude_status(app: AppHandle) -> ClaudeStatus {
    ClaudeStatus {
        key_set: read_key(&app).is_some(),
        owner: owner_unlocked(&app),
    }
}

#[tauri::command]
pub fn claude_set_key(app: AppHandle, key: String) -> Result<(), String> {
    let key = key.trim();
    if !valid_key(key) {
        return Err(trf!(
            "That doesn't look like an Anthropic API key (they start with {KEY_PREFIX}).", "Das sieht nicht nach einem Anthropic-API-Schlüssel aus (er beginnt mit {KEY_PREFIX})."
        ));
    }
    storage::write_private_json(&app, KEY_FILE, &json!({ "api_key": key }))
}

#[tauri::command]
pub fn claude_clear_key(app: AppHandle) -> Result<(), String> {
    storage::remove_file(&app, KEY_FILE)
}

#[tauri::command]
pub fn owner_unlock(app: AppHandle, code: String) -> Result<(), String> {
    let code = code.trim();
    if !code_matches(code, OWNER_CODE_SHA256) {
        return Err(tr("That code isn't right.", "Dieser Code stimmt nicht.").into());
    }
    storage::write_private_json(&app, OWNER_FILE, &json!({ "code": code }))
}

/// Everything that needs the code ends with it, the connection with
/// HelveticLabs too: without the code nobody could end it here any more.
#[tauri::command]
pub async fn owner_lock(app: AppHandle) -> Result<(), String> {
    let left = helveticlabs::leave(&app).await;
    storage::remove_file(&app, OWNER_FILE)?;
    left
}

// ---------- the request ----------

#[derive(Deserialize, Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    User,
    Assistant,
}

#[derive(Deserialize, Serialize, Debug, Clone)]
pub struct ChatMessage {
    role: Role,
    content: String,
}

#[derive(Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Via {
    ApiKey,
    ClaudeCode,
}

#[derive(Deserialize, Debug)]
pub struct IntentRequest {
    /// The stable part of the prompt (rules + skill list): cached.
    system: String,
    /// What changes per request (the clock line): after the cache breakpoint.
    context: String,
    messages: Vec<ChatMessage>,
    /// JSON schema the answer must follow.
    schema: Value,
    via: Via,
}

fn check_request(req: &IntentRequest) -> Result<(), String> {
    let too_big = req.system.chars().count() + req.context.chars().count() > MAX_SYSTEM_CHARS
        || req.messages.is_empty()
        || req.messages.len() > MAX_MESSAGES
        || req
            .messages
            .iter()
            .any(|m| m.content.trim().is_empty() || m.content.chars().count() > MAX_MESSAGE_CHARS)
        || req.messages.last().map(|m| m.role) != Some(Role::User)
        || !req.schema.is_object()
        || req.schema.to_string().len() > MAX_SCHEMA_CHARS;
    if too_big {
        Err(tr("That request is too long for Claude.", "Diese Anfrage ist zu lang für Claude.").into())
    } else {
        Ok(())
    }
}

/// Body for `POST /v1/messages`. The stable prompt carries the cache
/// breakpoint, so the clock line after it never invalidates the cache.
fn api_body(req: &IntentRequest) -> Value {
    json!({
        "model": MODEL,
        "max_tokens": MAX_TOKENS,
        "system": [
            { "type": "text", "text": req.system, "cache_control": { "type": "ephemeral" } },
            { "type": "text", "text": req.context },
        ],
        "messages": req.messages,
        "output_config": {
            "effort": "low",
            "format": { "type": "json_schema", "schema": req.schema },
        },
    })
}

/// The structured answer from a Messages API response: the text blocks (a
/// response can start with thinking blocks), checked for a refusal or a cut.
fn api_output(body: &Value) -> Result<String, String> {
    match body.get("stop_reason").and_then(Value::as_str) {
        Some("refusal") => return Err(tr("Claude declined that request.", "Claude hat diese Anfrage abgelehnt.").into()),
        Some("max_tokens") => {
            return Err(tr("Claude's answer was cut off. Try a shorter request.", "Claudes Antwort wurde abgeschnitten. Versuch es mit einer kürzeren Anfrage.").into())
        }
        _ => {}
    }
    let text: String = body
        .get("content")
        .and_then(Value::as_array)
        .map(|blocks| {
            blocks
                .iter()
                .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                .filter_map(|b| b.get("text").and_then(Value::as_str))
                .collect()
        })
        .unwrap_or_default();
    if text.trim().is_empty() {
        Err(tr("Claude returned an empty answer.", "Claude hat leer geantwortet.").into())
    } else {
        Ok(text)
    }
}

/// A sentence the user can act on, never the raw response body.
fn describe_status(status: u16, api_message: &str) -> String {
    match status {
        400 if api_message.to_lowercase().contains("credit balance") => {
            tr("Your Anthropic credit balance is too low. Add credit in the Anthropic Console.", "Dein Anthropic-Guthaben reicht nicht. Lade in der Anthropic Console Guthaben nach.").into()
        }
        401 | 403 => tr("Anthropic rejected the API key. Create a new one in the Anthropic Console \
under API keys and paste it into JarvOS Settings under Claude.", "Anthropic hat den API-Schlüssel abgelehnt. Erstelle in der Anthropic Console unter API keys einen neuen und füge ihn in den JarvOS-Einstellungen unter Claude ein.")
            .into(),
        429 => tr("Anthropic is rate limiting this key. Try again in a minute.", "Anthropic bremst diesen Schlüssel gerade. Versuch es in einer Minute nochmals.").into(),
        529 => tr("Claude is overloaded right now. Try again shortly.", "Claude ist gerade überlastet. Versuch es gleich nochmals.").into(),
        500..=599 => trf!("Anthropic had a problem (HTTP {status}). Try again later.", "Bei Anthropic gab es ein Problem (HTTP {status}). Versuch es später nochmals."),
        _ => trf!("Claude didn't accept the request (HTTP {status}).", "Claude hat die Anfrage nicht angenommen (HTTP {status})."),
    }
}

async fn via_api(key: &str, req: &IntentRequest) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|_| tr("Couldn't start the request to Claude.", "Die Anfrage an Claude liess sich nicht starten.").to_string())?;
    let res = client
        .post(API_URL)
        .header("x-api-key", key)
        .header("anthropic-version", API_VERSION)
        .json(&api_body(req))
        .send()
        .await
        // The error text of a failed request can name the URL but never the
        // key; still, only a fixed sentence goes back to the caller.
        .map_err(|e| {
            if e.is_timeout() {
                tr("Claude took too long to answer.", "Claude hat zu lange für die Antwort gebraucht.").to_string()
            } else {
                tr("Couldn't reach Claude. Check your internet connection.", "Claude ist nicht erreichbar. Prüf deine Internetverbindung.").to_string()
            }
        })?;
    let status = res.status();
    let body: Value = res.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        let message = body
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("");
        log::warn!("Claude API answered HTTP {}: {message}", status.as_u16());
        return Err(describe_status(status.as_u16(), message));
    }
    api_output(&body)
}

// ---------- Claude Code CLI (owner only) ----------

/// The conversation as one prompt: `claude -p` reads a single message.
fn cli_prompt(messages: &[ChatMessage]) -> String {
    if let [only] = messages {
        return only.content.clone();
    }
    messages
        .iter()
        .map(|m| match m.role {
            Role::User => format!("User: {}", m.content),
            Role::Assistant => format!("JarvOS: {}", m.content),
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// No tools, no MCP servers, no user settings or hooks, nothing saved: the
/// CLI only answers with JSON in the given shape. The prompt goes on stdin.
fn cli_args(schema: &str, system_file: &Path) -> Vec<String> {
    vec![
        "-p".into(),
        "--output-format".into(),
        "json".into(),
        "--model".into(),
        CLI_MODEL.into(),
        "--tools".into(),
        String::new(),
        "--strict-mcp-config".into(),
        "--setting-sources".into(),
        "project".into(),
        "--no-session-persistence".into(),
        "--system-prompt-file".into(),
        system_file.to_string_lossy().into_owned(),
        "--json-schema".into(),
        schema.into(),
    ]
}

/// The structured answer from `claude -p --output-format json`.
fn cli_output(stdout: &str) -> Result<String, String> {
    let v: Value = serde_json::from_str(stdout.trim())
        .map_err(|_| tr("Claude Code didn't return an answer JarvOS can read.", "Claude Code hat keine Antwort geliefert, die JarvOS lesen kann.").to_string())?;
    if v.get("is_error").and_then(Value::as_bool) == Some(true) {
        let result = v.get("result").and_then(Value::as_str).unwrap_or("");
        let lower = result.to_lowercase();
        if lower.contains("log in") || lower.contains("login") || lower.contains("logged in") {
            return Err(
                tr("Claude Code isn't signed in. Run claude in a terminal and sign in.", "Claude Code ist nicht angemeldet. Starte claude in einem Terminal und melde dich an.").into(),
            );
        }
        let subtype = v.get("subtype").and_then(Value::as_str).unwrap_or("error");
        return Err(trf!("Claude Code couldn't answer ({subtype}).", "Claude Code konnte nicht antworten ({subtype})."));
    }
    match v.get("structured_output") {
        Some(out) if out.is_object() => Ok(out.to_string()),
        _ => Err(tr("Claude Code returned no structured answer.", "Claude Code hat keine strukturierte Antwort geliefert.").into()),
    }
}

/// `~/.local/bin/claude` first (the native installer puts it there, and an app
/// started from the desktop may not have that folder on PATH), else PATH.
fn claude_binary() -> PathBuf {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" });
    if let Some(home) = home {
        let name = if cfg!(windows) { "claude.exe" } else { "claude" };
        let local = PathBuf::from(home).join(".local").join("bin").join(name);
        if local.is_file() {
            return local;
        }
    }
    PathBuf::from("claude")
}

/// One prompt file per request, so a request still running (after the user
/// asked again) never reads the next one's prompt.
fn system_file_name() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    format!(
        "system-prompt-{}-{}.md",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}

fn run_cli(work_dir: &Path, req: &IntentRequest) -> Result<String, String> {
    let system_file = work_dir.join(system_file_name());
    std::fs::write(&system_file, format!("{}\n\n{}", req.system, req.context))
        .map_err(|e| trf!("Couldn't prepare the request for Claude Code: {e}", "Die Anfrage an Claude Code liess sich nicht vorbereiten: {e}"))?;
    let result = spawn_cli(work_dir, &system_file, req);
    let _ = std::fs::remove_file(&system_file);
    result
}

fn spawn_cli(work_dir: &Path, system_file: &Path, req: &IntentRequest) -> Result<String, String> {
    use std::io::{Read, Write};
    use std::process::{Command, Stdio};
    use std::time::Instant;

    let mut cmd = Command::new(claude_binary());
    cmd.args(cli_args(&req.schema.to_string(), system_file))
        // An empty folder: no project files or settings to pick up.
        .current_dir(work_dir)
        // The CLI must use its own sign-in, not an API key from the environment.
        .env_remove("ANTHROPIC_API_KEY")
        .env_remove("ANTHROPIC_AUTH_TOKEN")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().map_err(|_| {
        "Claude Code wasn't found. JarvOS looks for the claude program from Anthropic's installer \
(in .local/bin in your home folder) and on PATH."
            .to_string()
    })?;

    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(cli_prompt(&req.messages).as_bytes());
    }
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| tr("Couldn't read Claude Code's answer.", "Die Antwort von Claude Code liess sich nicht lesen.").to_string())?;
    let reader = std::thread::spawn(move || {
        let mut out = String::new();
        stdout.read_to_string(&mut out).map(|_| out)
    });

    let deadline = Instant::now() + CLI_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(tr("Claude Code took too long to answer.", "Claude Code hat zu lange für die Antwort gebraucht.").into());
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(tr("Couldn't wait for Claude Code.", "Auf Claude Code liess sich nicht warten.").into());
            }
        }
    }
    let out = reader
        .join()
        .map_err(|_| tr("Couldn't read Claude Code's answer.", "Die Antwort von Claude Code liess sich nicht lesen.").to_string())?
        .map_err(|_| tr("Couldn't read Claude Code's answer.", "Die Antwort von Claude Code liess sich nicht lesen.").to_string())?;
    cli_output(&out)
}

// ---------- the command ----------

/// One structured answer from Claude, as JSON text in the requested shape.
#[tauri::command]
pub async fn claude_intent(app: AppHandle, request: IntentRequest) -> Result<String, String> {
    check_request(&request)?;
    match request.via {
        Via::ApiKey => {
            let Some(key) = read_key(&app) else {
                return Err(no_key_hint().into());
            };
            via_api(&key, &request).await
        }
        Via::ClaudeCode => {
            if !owner_unlocked(&app) {
                return Err(
                    tr("Claude through Claude Code is a developer option that isn't unlocked here.", "Claude über Claude Code ist eine Entwickleroption, die hier nicht freigeschaltet ist.")
                        .into(),
                );
            }
            let work_dir = storage::data_dir(&app)?.join("claude-code");
            std::fs::create_dir_all(&work_dir)
                .map_err(|e| trf!("Couldn't prepare the request for Claude Code: {e}", "Die Anfrage an Claude Code liess sich nicht vorbereiten: {e}"))?;
            tauri::async_runtime::spawn_blocking(move || run_cli(&work_dir, &request))
                .await
                .map_err(|_| tr("Claude Code stopped unexpectedly.", "Claude Code hat unerwartet aufgehört.").to_string())?
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(messages: Vec<ChatMessage>) -> IntentRequest {
        IntentRequest {
            system: "rules".into(),
            context: "clock".into(),
            messages,
            schema: json!({ "type": "object" }),
            via: Via::ApiKey,
        }
    }

    fn user(text: &str) -> ChatMessage {
        ChatMessage { role: Role::User, content: text.into() }
    }

    #[test]
    fn accepts_only_anthropic_keys() {
        assert!(valid_key("sk-ant-api03-abc"));
        assert!(!valid_key("sk-ant-"));
        assert!(!valid_key("sf_live_abc"));
        assert!(!valid_key("sk-ant-has space"));
        assert!(!valid_key("sk-ant-line\nbreak"));
        assert!(!valid_key(&format!("sk-ant-{}", "x".repeat(400))));
    }

    #[test]
    fn owner_code_is_checked_by_hash() {
        let hash = sha256_hex("abc");
        assert_eq!(hash, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert!(code_matches(" abc ", &hash));
        assert!(!code_matches("abd", &hash));
        assert!(!code_matches("", OWNER_CODE_SHA256));
    }

    #[test]
    fn requests_are_bounded() {
        assert!(check_request(&request(vec![user("open notepad")])).is_ok());
        assert!(check_request(&request(vec![])).is_err());
        assert!(check_request(&request(vec![user("   ")])).is_err());
        assert!(check_request(&request(vec![user(&"x".repeat(MAX_MESSAGE_CHARS + 1))])).is_err());
        let ends_with_assistant = vec![
            user("a"),
            ChatMessage { role: Role::Assistant, content: "b".into() },
        ];
        assert!(check_request(&request(ends_with_assistant)).is_err());
        let mut no_schema = request(vec![user("a")]);
        no_schema.schema = json!("nope");
        assert!(check_request(&no_schema).is_err());
    }

    #[test]
    fn api_body_caches_the_rules_and_asks_for_json() {
        let body = api_body(&request(vec![user("open notepad")]));
        assert_eq!(body["model"], MODEL);
        assert_eq!(body["system"][0]["text"], "rules");
        assert_eq!(body["system"][0]["cache_control"]["type"], "ephemeral");
        assert_eq!(body["system"][1]["text"], "clock");
        assert!(body["system"][1].get("cache_control").is_none());
        assert_eq!(body["messages"], json!([{ "role": "user", "content": "open notepad" }]));
        assert_eq!(body["output_config"]["format"]["type"], "json_schema");
        assert_eq!(body["output_config"]["format"]["schema"], json!({ "type": "object" }));
        assert!(body.get("temperature").is_none());
    }

    #[test]
    fn api_output_reads_text_blocks_after_thinking() {
        let body = json!({
            "stop_reason": "end_turn",
            "content": [
                { "type": "thinking", "thinking": "", "signature": "x" },
                { "type": "text", "text": "{\"kind\":" },
                { "type": "text", "text": "\"none\"}" },
            ],
        });
        assert_eq!(api_output(&body).unwrap(), "{\"kind\":\"none\"}");
    }

    #[test]
    fn api_output_refusals_and_cuts_are_errors() {
        let refusal = json!({ "stop_reason": "refusal", "content": [{ "type": "text", "text": "{}" }] });
        assert!(api_output(&refusal).unwrap_err().contains("declined"));
        let cut = json!({ "stop_reason": "max_tokens", "content": [] });
        assert!(api_output(&cut).unwrap_err().contains("cut off"));
        let empty = json!({ "stop_reason": "end_turn", "content": [] });
        assert!(api_output(&empty).unwrap_err().contains("empty"));
    }

    #[test]
    fn status_messages_never_echo_a_body() {
        assert!(describe_status(400, "Your credit balance is too low").contains("credit"));
        assert_eq!(describe_status(400, "bad schema"), "Claude didn't accept the request (HTTP 400).");
        assert!(describe_status(401, "").contains("API key"));
        assert!(describe_status(429, "").contains("rate limiting"));
        assert!(describe_status(529, "").contains("overloaded"));
        assert!(describe_status(503, "").contains("503"));
    }

    #[test]
    fn cli_runs_without_tools_settings_or_history() {
        let args = cli_args("{\"type\":\"object\"}", Path::new("/data/claude-code/system-prompt.md"));
        let pos = |flag: &str| args.iter().position(|a| a == flag).expect(flag);
        assert_eq!(args[0], "-p");
        assert_eq!(args[pos("--tools") + 1], "");
        assert_eq!(args[pos("--setting-sources") + 1], "project");
        assert_eq!(args[pos("--json-schema") + 1], "{\"type\":\"object\"}");
        assert_eq!(args[pos("--output-format") + 1], "json");
        assert!(args.contains(&"--strict-mcp-config".to_string()));
        assert!(args.contains(&"--no-session-persistence".to_string()));
    }

    #[test]
    fn cli_prompt_flattens_a_clarify_round() {
        assert_eq!(cli_prompt(&[user("open it")]), "open it");
        let round = vec![
            user("open the editor"),
            ChatMessage { role: Role::Assistant, content: "Which one?".into() },
            user("VS Code"),
        ];
        assert_eq!(cli_prompt(&round), "User: open the editor\nJarvOS: Which one?\nUser: VS Code");
    }

    #[test]
    fn cli_output_reads_structured_output() {
        let ok = r#"{"type":"result","is_error":false,"result":"","structured_output":{"kind":"none"}}"#;
        assert_eq!(cli_output(ok).unwrap(), "{\"kind\":\"none\"}");
        let login = r#"{"type":"result","is_error":true,"result":"Not logged in · Please run /login"}"#;
        assert!(cli_output(login).unwrap_err().contains("signed in"));
        let other = r#"{"type":"result","subtype":"error_max_turns","is_error":true,"result":""}"#;
        assert!(cli_output(other).unwrap_err().contains("error_max_turns"));
        assert!(cli_output("not json").is_err());
        assert!(cli_output(r#"{"is_error":false,"result":"hi"}"#).is_err());
    }
}
