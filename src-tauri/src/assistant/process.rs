// One running Claude Code process and the conversation with it.
//
// `claude -p` with stream-json in both directions stays open between requests:
// the next answer starts sooner and it remembers what was said. Requests to us
// arrive on the same pipe:
//
// - `hook_callback`   before EVERY tool call, even one that is allowed by a
//                     setting: `Gate::blocks` can stop it here
// - `can_use_tool`    for tools that need permission: `Gate::permit`
// - `mcp_message`     calls of our own tools (`Gate::call`), so they need no
//                     open port and no second program
//
// A gate may wait for the user's yes, so each of these runs in its own thread.

use super::guard::secret_variable;
use crate::lang::tr;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// What our own tools are called for Claude: `mcp__jarvos__open`.
pub const SERVER: &str = "jarvos";
const HOOK_ID: &str = "guard";
const SERVERS_ID: &str = "servers-";
const PROTOCOL: &str = "2025-06-18";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Output {
    /// The next piece of the spoken answer.
    Text(String),
    /// Claude started a tool; the name, for a caption.
    Tool(String),
    /// The answer is complete; `Err` holds a sentence for the user.
    Done(Result<String, String>),
    /// The MCP servers Claude Code has and how far they are, e.g.
    /// ("claude.ai Gmail", "connected"); asked for with `ask_servers`.
    Servers(Result<Vec<(String, String)>, String>),
    /// The process ended.
    Closed,
}

/// The answer of one of our own tools.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ToolAnswer {
    pub text: String,
    /// A PNG, base64.
    pub image: Option<String>,
    pub failed: bool,
}

impl ToolAnswer {
    pub fn ok(text: impl Into<String>) -> Self {
        Self { text: text.into(), ..Self::default() }
    }
    pub fn no(text: impl Into<String>) -> Self {
        Self { text: text.into(), failed: true, ..Self::default() }
    }
}

impl From<Result<String, String>> for ToolAnswer {
    fn from(r: Result<String, String>) -> Self {
        match r {
            Ok(text) => Self::ok(text),
            Err(text) => Self::no(text),
        }
    }
}

pub trait Gate: Send + Sync + 'static {
    /// Seen before every tool call; `Some(reason)` stops it.
    fn blocks(&self, tool: &str, input: &Value) -> Option<String>;
    /// A tool asks for permission: the input it may run with, or the reason
    /// it may not. May wait for the user.
    fn permit(&self, tool: &str, input: &Value) -> Result<Value, String>;
    /// Our own tools (name, description, inputSchema); empty for none.
    fn tools(&self) -> Vec<Value>;
    /// Runs one of our own tools. May wait for the user.
    fn call(&self, tool: &str, args: &Value) -> ToolAnswer;
    fn output(&self, out: Output);
}

pub struct Options {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub folder: PathBuf,
}

struct Shared {
    stdin: Mutex<Option<ChildStdin>>,
    gate: Arc<dyn Gate>,
    /// Answers that are still to come but were interrupted.
    dropped: AtomicU32,
    /// Requests whose answer is still to come.
    open: AtomicU32,
    next: AtomicU64,
}

impl Shared {
    fn send(&self, message: &Value) -> Result<(), String> {
        let gone = || tr("Claude Code stopped unexpectedly.", "Claude Code hat unerwartet aufgehört.").to_string();
        let mut stdin = self.stdin.lock().map_err(|_| gone())?;
        let pipe = stdin.as_mut().ok_or_else(gone)?;
        writeln!(pipe, "{message}").and_then(|()| pipe.flush()).map_err(|_| gone())
    }

    fn respond(&self, request_id: &str, response: Value) {
        let _ = self.send(&json!({
            "type": "control_response",
            "response": { "subtype": "success", "request_id": request_id, "response": response },
        }));
    }
}

pub struct Session {
    shared: Arc<Shared>,
    child: Mutex<Child>,
}

/// The CLI must use its own sign-in, not an API key from the environment, and
/// must not think it runs inside another Claude Code. Keys of other programs
/// are none of its business either.
fn clean_env(cmd: &mut Command) {
    for (name, _) in std::env::vars_os() {
        let name = name.to_string_lossy().into_owned();
        if name.starts_with("CLAUDE") || name.starts_with("ANTHROPIC_") || secret_variable(&name) {
            cmd.env_remove(name);
        }
    }
}

impl Session {
    pub fn start(options: Options, gate: Arc<dyn Gate>) -> Result<Self, String> {
        let mut cmd = Command::new(&options.program);
        cmd.args(&options.args)
            .current_dir(&options.folder)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        clean_env(&mut cmd);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = cmd.spawn().map_err(|_| {
            tr(
                "Claude Code wasn't found. Install it from claude.com/claude-code and sign in once.",
                "Claude Code wurde nicht gefunden. Installiere es von claude.com/claude-code und melde dich einmal an.",
            )
            .to_string()
        })?;
        let stdout = child.stdout.take();
        let shared = Arc::new(Shared {
            stdin: Mutex::new(child.stdin.take()),
            gate,
            dropped: AtomicU32::new(0),
            open: AtomicU32::new(0),
            next: AtomicU64::new(1),
        });
        let servers: Vec<&str> = if shared.gate.tools().is_empty() { vec![] } else { vec![SERVER] };
        shared.send(&json!({
            "type": "control_request",
            "request_id": "init",
            "request": {
                "subtype": "initialize",
                "hooks": { "PreToolUse": [{ "matcher": null, "hookCallbackIds": [HOOK_ID] }] },
                "sdkMcpServers": servers,
            },
        }))?;
        if let Some(stdout) = stdout {
            let shared = shared.clone();
            std::thread::spawn(move || {
                for line in BufReader::new(stdout).lines() {
                    let Ok(line) = line else { break };
                    if let Ok(message) = serde_json::from_str::<Value>(&line) {
                        handle(&shared, message);
                    }
                }
                shared.gate.output(Output::Closed);
            });
        }
        Ok(Self { shared, child: Mutex::new(child) })
    }

    pub fn say(&self, text: &str) -> Result<(), String> {
        self.shared.open.fetch_add(1, Ordering::SeqCst);
        self.shared.send(&json!({ "type": "user", "message": { "role": "user", "content": text } })).inspect_err(|_| {
            self.shared.open.fetch_sub(1, Ordering::SeqCst);
        })
    }

    /// Stops the current answer; the conversation goes on. What still comes of
    /// that answer is dropped.
    pub fn interrupt(&self) {
        let open = self.shared.open.swap(0, Ordering::SeqCst);
        if open == 0 {
            return;
        }
        self.shared.dropped.fetch_add(open, Ordering::SeqCst);
        let id = format!("jarvos-{}", self.shared.next.fetch_add(1, Ordering::Relaxed));
        let _ = self.shared.send(&json!({ "type": "control_request", "request_id": id, "request": { "subtype": "interrupt" } }));
    }

    /// The answer comes as `Output::Servers`.
    pub fn ask_servers(&self) -> Result<(), String> {
        let id = format!("{SERVERS_ID}{}", self.shared.next.fetch_add(1, Ordering::Relaxed));
        self.shared.send(&json!({ "type": "control_request", "request_id": id, "request": { "subtype": "mcp_status" } }))
    }

    pub fn alive(&self) -> bool {
        self.child.lock().is_ok_and(|mut c| matches!(c.try_wait(), Ok(None)))
    }

    /// Closing its input ends the process; it is killed if it doesn't.
    pub fn close(&self) {
        if let Ok(mut stdin) = self.shared.stdin.lock() {
            stdin.take();
        }
        if let Ok(mut child) = self.child.lock() {
            for _ in 0..20 {
                if !matches!(child.try_wait(), Ok(None)) {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.close();
    }
}

fn handle(shared: &Arc<Shared>, message: Value) {
    match message.get("type").and_then(Value::as_str) {
        Some("control_request") => {
            let shared = shared.clone();
            std::thread::spawn(move || answer_request(&shared, &message));
        }
        Some("control_response") if message["response"]["request_id"].as_str().is_some_and(|id| id.starts_with(SERVERS_ID)) => {
            let (response, text) = (&message["response"], |v: &Value| v.as_str().unwrap_or("").to_string());
            let servers = response["response"]["mcpServers"].as_array();
            shared.gate.output(Output::Servers(match servers {
                Some(list) if response["subtype"] != "error" => Ok(list.iter().map(|s| (text(&s["name"]), text(&s["status"]))).collect()),
                _ => Err(text(&response["error"])),
            }));
        }
        Some("stream_event") => {
            // Only the assistant's own words, not a subagent's.
            if message.get("parent_tool_use_id").is_some_and(|p| !p.is_null()) || shared.dropped.load(Ordering::SeqCst) > 0 {
                return;
            }
            let event = &message["event"];
            match event["type"].as_str() {
                Some("content_block_delta") => {
                    if let Some(text) = event["delta"]["text"].as_str() {
                        shared.gate.output(Output::Text(text.to_string()));
                    }
                }
                // A new block of text starts a new sentence.
                Some("content_block_start") if event["content_block"]["type"] == "text" => {
                    shared.gate.output(Output::Text("\n".into()));
                }
                Some("content_block_start") if event["content_block"]["type"] == "tool_use" => {
                    let name = event["content_block"]["name"].as_str().unwrap_or("");
                    shared.gate.output(Output::Tool(short_name(name).to_string()));
                }
                _ => {}
            }
        }
        Some("result") => {
            if shared.dropped.load(Ordering::SeqCst) > 0 {
                shared.dropped.fetch_sub(1, Ordering::SeqCst);
                return;
            }
            // One less, but never below zero: an interrupt may have set it to zero just now.
            let mut open = shared.open.load(Ordering::SeqCst);
            while open > 0 {
                match shared.open.compare_exchange(open, open - 1, Ordering::SeqCst, Ordering::SeqCst) {
                    Ok(_) => break,
                    Err(now) => open = now,
                }
            }
            shared.gate.output(Output::Done(result_of(&message)));
        }
        _ => {}
    }
}

/// `mcp__jarvos__open` → `open`.
pub fn short_name(tool: &str) -> &str {
    tool.strip_prefix("mcp__jarvos__").unwrap_or(tool)
}

fn result_of(message: &Value) -> Result<String, String> {
    let text = message["result"].as_str().unwrap_or("").to_string();
    if message["is_error"].as_bool() != Some(true) {
        return Ok(text);
    }
    let lower = text.to_lowercase();
    if ["log in", "login", "logged in", "oauth", "authenticat"].iter().any(|w| lower.contains(w)) {
        return Err(tr(
            "Claude Code isn't signed in. Run claude in a terminal and sign in.",
            "Claude Code ist nicht angemeldet. Starte claude in einem Terminal und melde dich an.",
        )
        .into());
    }
    if ["limit", "quota", "429"].iter().any(|w| lower.contains(w)) {
        return Err(tr(
            "Your Claude plan's limit is used up for now. Try again later.",
            "Das Limit deines Claude-Abos ist im Moment aufgebraucht. Versuch es später nochmals.",
        )
        .into());
    }
    Err(tr("Claude couldn't answer that.", "Claude konnte darauf nicht antworten.").into())
}

fn answer_request(shared: &Arc<Shared>, message: &Value) {
    let id = message["request_id"].as_str().unwrap_or("");
    let request = &message["request"];
    match request["subtype"].as_str() {
        Some("hook_callback") => {
            let input = &request["input"];
            let blocked = shared.gate.blocks(input["tool_name"].as_str().unwrap_or(""), &input["tool_input"]);
            shared.respond(id, hook_answer(blocked));
        }
        Some("can_use_tool") => {
            let allowed = shared.gate.permit(request["tool_name"].as_str().unwrap_or(""), &request["input"]);
            shared.respond(id, permission_answer(allowed));
        }
        Some("mcp_message") => {
            let rpc = &request["message"];
            shared.respond(id, json!({ "mcp_response": mcp_answer(shared.gate.as_ref(), rpc) }));
        }
        _ => {
            let _ = shared.send(&json!({
                "type": "control_response",
                "response": { "subtype": "error", "request_id": id, "error": "not supported" },
            }));
        }
    }
}

fn hook_answer(blocked: Option<String>) -> Value {
    match blocked {
        None => json!({}),
        Some(reason) => json!({
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "deny",
                "permissionDecisionReason": reason,
            },
        }),
    }
}

fn permission_answer(allowed: Result<Value, String>) -> Value {
    match allowed {
        Ok(input) => json!({ "behavior": "allow", "updatedInput": input }),
        Err(reason) => json!({ "behavior": "deny", "message": reason }),
    }
}

fn mcp_answer(gate: &dyn Gate, rpc: &Value) -> Value {
    let id = rpc.get("id").cloned().unwrap_or(json!(0));
    let result = match rpc["method"].as_str() {
        Some("initialize") => json!({
            "protocolVersion": rpc["params"]["protocolVersion"].as_str().unwrap_or(PROTOCOL),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": SERVER, "version": env!("CARGO_PKG_VERSION") },
        }),
        Some("tools/list") => json!({ "tools": gate.tools() }),
        Some("tools/call") => {
            let answer = gate.call(rpc["params"]["name"].as_str().unwrap_or(""), &rpc["params"]["arguments"]);
            let mut content = vec![json!({ "type": "text", "text": answer.text })];
            if let Some(image) = answer.image {
                // Base64 of a JPEG's first bytes; the screen is a PNG.
                let kind = if image.starts_with("/9j/") { "image/jpeg" } else { "image/png" };
                content.push(json!({ "type": "image", "data": image, "mimeType": kind }));
            }
            json!({ "content": content, "isError": answer.failed })
        }
        Some(m) if m == "ping" || m.starts_with("notifications/") => json!({}),
        _ => return json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "unknown method" } }),
    };
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

/// `~/.local/bin/claude` first (the native installer puts it there, and an app
/// started from the desktop may not have that folder on PATH), else PATH.
pub fn claude_program(home: &Path) -> PathBuf {
    let local = home.join(".local").join("bin").join(if cfg!(windows) { "claude.exe" } else { "claude" });
    if local.is_file() {
        local
    } else {
        PathBuf::from("claude")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Recorder(Mutex<Vec<Output>>);

    impl Gate for Recorder {
        fn blocks(&self, tool: &str, _: &Value) -> Option<String> {
            (tool == "Bash").then(|| "no".to_string())
        }
        fn permit(&self, tool: &str, input: &Value) -> Result<Value, String> {
            if tool == "Read" { Ok(input.clone()) } else { Err("no".into()) }
        }
        fn tools(&self) -> Vec<Value> {
            vec![json!({ "name": "open", "description": "x", "inputSchema": { "type": "object" } })]
        }
        fn call(&self, tool: &str, args: &Value) -> ToolAnswer {
            ToolAnswer { text: format!("{tool} {}", args["what"]), image: Some("AAAA".into()), failed: false }
        }
        fn output(&self, out: Output) {
            self.0.lock().unwrap().push(out);
        }
    }

    fn shared() -> (Arc<Shared>, Arc<Recorder>) {
        let gate = Arc::new(Recorder(Mutex::new(vec![])));
        let shared = Shared {
            stdin: Mutex::new(None),
            gate: gate.clone(),
            dropped: AtomicU32::new(0),
            open: AtomicU32::new(1),
            next: AtomicU64::new(1),
        };
        (Arc::new(shared), gate)
    }

    fn delta(text: &str) -> Value {
        json!({ "type": "stream_event", "event": { "type": "content_block_delta", "delta": { "type": "text_delta", "text": text } } })
    }

    #[test]
    fn streams_text_tools_and_the_end() {
        let (s, gate) = shared();
        handle(&s, json!({ "type": "stream_event", "event": { "type": "content_block_start", "content_block": { "type": "tool_use", "name": "mcp__jarvos__open" } } }));
        handle(&s, json!({ "type": "stream_event", "event": { "type": "content_block_start", "content_block": { "type": "text" } } }));
        handle(&s, delta("Hallo"));
        let mut sub = delta("subagent");
        sub["parent_tool_use_id"] = json!("toolu_1");
        handle(&s, sub);
        handle(&s, json!({ "type": "result", "is_error": false, "result": "Hallo" }));
        assert_eq!(
            *gate.0.lock().unwrap(),
            [Output::Tool("open".into()), Output::Text("\n".into()), Output::Text("Hallo".into()), Output::Done(Ok("Hallo".into()))]
        );
    }

    #[test]
    fn an_interrupted_answer_is_dropped_up_to_its_end() {
        let (s, gate) = shared();
        s.open.store(0, Ordering::SeqCst);
        s.dropped.store(1, Ordering::SeqCst);
        handle(&s, delta("old"));
        handle(&s, json!({ "type": "result", "subtype": "error_during_execution", "is_error": true }));
        s.open.store(1, Ordering::SeqCst);
        handle(&s, delta("new"));
        assert_eq!(*gate.0.lock().unwrap(), [Output::Text("new".into())]);
    }

    #[test]
    fn failures_become_sentences() {
        let err = |text: &str| result_of(&json!({ "is_error": true, "result": text })).unwrap_err();
        assert!(err("Not logged in · Please run /login").contains("signed in"));
        assert!(err("You've hit your limit").contains("limit"));
        assert!(err("<html>secret body</html>").contains("couldn't answer"));
    }

    #[test]
    fn a_blocked_tool_and_a_refused_one_say_why() {
        assert_eq!(hook_answer(None), json!({}));
        assert_eq!(hook_answer(Some("no".into()))["hookSpecificOutput"]["permissionDecision"], "deny");
        assert_eq!(permission_answer(Err("no".into())), json!({ "behavior": "deny", "message": "no" }));
        assert_eq!(permission_answer(Ok(json!({ "a": 1 })))["updatedInput"]["a"], 1);
    }

    #[test]
    fn serves_our_own_tools() {
        let (_, gate) = shared();
        let gate = gate.as_ref();
        let init = mcp_answer(gate, &json!({ "id": 1, "method": "initialize", "params": { "protocolVersion": "2030-01-01" } }));
        assert_eq!(init["result"]["protocolVersion"], "2030-01-01");
        assert_eq!(mcp_answer(gate, &json!({ "id": 2, "method": "tools/list" }))["result"]["tools"][0]["name"], "open");
        let call = mcp_answer(gate, &json!({ "id": 3, "method": "tools/call", "params": { "name": "open", "arguments": { "what": "x" } } }));
        assert_eq!(call["result"]["content"][0]["text"], "open \"x\"");
        assert_eq!(call["result"]["content"][1]["mimeType"], "image/png");
        assert_eq!(call["id"], 3);
        assert!(mcp_answer(gate, &json!({ "id": 4, "method": "resources/list" }))["error"].is_object());
    }

    #[test]
    fn tool_names_lose_our_prefix() {
        assert_eq!(short_name("mcp__jarvos__set_timer"), "set_timer");
        assert_eq!(short_name("Read"), "Read");
    }
}
