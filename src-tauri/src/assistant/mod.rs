// The assistant: a spoken conversation with the owner's own, signed-in Claude
// Code (docs/ASSISTANT.md). Owner-only like the Claude Code path in claude.rs:
// every command here checks the owner code first, so it is never offered to
// other users.
//
// This file connects the parts to the app's windows. What Claude may do is
// decided in guard.rs and tools.rs, never in the webview.

mod apps;
mod briefing;
mod command;
mod courier;
mod files;
mod guard;
mod jobs;
mod memory;
mod process;
mod prompt;
mod reflex;
mod screen;
mod sound;
mod timers;
mod tools;

use crate::lang::{tr, trf};
use crate::helveticlabs::{self, mcp};
use crate::{claude, connector, inbox, os, rewrite, storage};
use briefing::{WishFile, Wishes};
use courier::Courier;
use guard::Places;
use jobs::{Job, Jobs};
use memory::{Fact, Memory};
use process::{claude_program, Options, Output, Session};
use reflex::{Hands, Music, Reflex, Reply, Sound};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use timers::{Timer, Timers};
use tools::{App, Calls, Host, Question, Skill, Toolbox, BUILT_IN};

const EVENT: &str = "jarvos://assistant";
/// Quick, and good with tools and spoken German; measured in docs/ASSISTANT.md.
const MODEL: &str = "sonnet";
/// No answer to a yes/no question in this time counts as a no.
const ANSWER_TIME: Duration = Duration::from_secs(60);
const MAX_SAID_CHARS: usize = 4_000;
/// A page for the briefing has to answer in this time, and isn't longer.
const FETCH_TIME: Duration = Duration::from_secs(4);
const MAX_PAGE_BYTES: usize = 1_000_000;
/// What JarvOS did by itself and Claude hears about with the next message.
const MAX_DID: usize = 6;

/// Second net under guard.rs, inside Claude Code itself: its file tools and
/// its search leave these out.
const DENY_SETTINGS: &str = r#"{"permissions":{"deny":["Read(**/.env)","Read(**/.env.*)","Read(**/*.env)","Read(**/*.pem)","Read(**/*.key)","Read(**/*.p8)","Read(**/*.p12)","Read(**/*.pfx)","Read(**/*.jks)","Read(**/*.keystore)","Read(**/*.kdbx)","Read(**/*secret*)","Read(**/*credential*)","Read(~/.ssh/**)","Read(~/.aws/**)","Read(~/.claude/**)","Read(~/.*/**)"]}}"#;

/// What the windows get to know.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Event {
    Text { text: String },
    Tool { name: String },
    Done { error: Option<String> },
    Ask { id: u64, question: Question },
    /// The question is over: answered, timed out or the talk ended.
    AskOver { id: u64 },
    /// `run`: a routine whose text is a request to carry out now.
    Timer { text: String, late: bool, run: bool },
    Job { job: Job },
    /// The list of timers changed without Claude.
    Timers,
    Closed,
}

#[derive(Default)]
struct Asks {
    next: AtomicU64,
    open: Mutex<HashMap<u64, Sender<bool>>>,
}

impl Asks {
    fn answer(&self, id: u64, yes: bool) {
        if let Ok(mut open) = self.open.lock() {
            if let Some(waiting) = open.remove(&id) {
                let _ = waiting.send(yes);
            }
        }
    }

    /// The talk ended or was interrupted: nobody answers any more.
    fn drop_all(&self) {
        if let Ok(mut open) = self.open.lock() {
            open.clear();
        }
    }
}

/// The conversation's instructions with everything the user asked JarvOS to
/// remember. Claude Code reads the file once at its start; it goes with the
/// first answer, and at the latest with the conversation.
struct PromptFile(PathBuf);

impl PromptFile {
    fn remove(&self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

impl Drop for PromptFile {
    fn drop(&mut self) {
        self.remove();
    }
}

/// A name of its own for every conversation: an old one that is still ending
/// must not take the new one's file with it.
fn prompt_file(folder: &Path) -> PathBuf {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    folder.join(format!("{PROMPT_NAME}-{}-{}.md", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)))
}

const PROMPT_NAME: &str = "assistant-prompt";

/// What a crash left behind.
fn remove_prompt_files(folder: &Path) {
    for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
        if entry.file_name().to_string_lossy().starts_with(PROMPT_NAME) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// Where the Claude Code processes of JarvOS start.
fn work_folder(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(storage::data_dir(app)?.join("claude-code"))
}

struct Shell {
    app: AppHandle,
    asks: Arc<Asks>,
    prompt: PromptFile,
    answered: AtomicBool,
}

impl Shell {
    fn emit(&self, event: Event) {
        let _ = self.app.emit(EVENT, event);
    }
}

impl Host for Shell {
    fn output(&self, out: Output) {
        if !self.answered.swap(true, Ordering::SeqCst) {
            self.prompt.remove();
        }
        self.emit(match out {
            Output::Text(text) => Event::Text { text },
            Output::Tool(name) => Event::Tool { name },
            Output::Done(result) => Event::Done { error: result.err() },
            Output::Closed => Event::Closed,
            Output::Servers(_) => return,
        });
    }

    fn ask(&self, question: Question) -> Option<bool> {
        let id = self.asks.next.fetch_add(1, Ordering::Relaxed) + 1;
        let (tx, rx) = channel();
        match self.asks.open.lock() {
            Ok(mut open) => open.insert(id, tx),
            Err(_) => return None,
        };
        self.emit(Event::Ask { id, question });
        let yes = rx.recv_timeout(ANSWER_TIME).ok();
        self.asks.answer(id, false);
        self.emit(Event::AskOver { id });
        yes
    }

    fn apps(&self) -> Vec<App> {
        apps::known()
    }

    fn apps_again(&self) -> Vec<App> {
        apps::known_again()
    }

    fn start_app(&self, id: &str) -> Result<(), String> {
        os::adapter().launch_installed(id)
    }

    fn open_url(&self, url: &str) -> Result<(), String> {
        os::adapter().open_url(url)
    }

    fn open_path(&self, path: &Path) -> Result<(), String> {
        os::adapter().reveal_path(path)
    }

    fn skills(&self) -> Vec<Skill> {
        saved_skills(&self.app)
    }

    fn run_skill(&self, skill: &Skill) -> Result<(), String> {
        run_skill(&self.app, skill)
    }

    fn screenshot(&self) -> Result<String, String> {
        // JarvOS covers the screen itself; it is left out of the picture.
        let window = self.app.get_webview_window("main");
        if let Some(w) = &window {
            let _ = w.set_content_protected(true);
            std::thread::sleep(Duration::from_millis(120));
        }
        let picture = screen::picture();
        if let Some(w) = &window {
            let _ = w.set_content_protected(false);
        }
        picture
    }

    fn has_notes(&self) -> bool {
        inbox::inbox_status(self.app.clone())
    }

    fn save_note(&self, text: &str) -> Result<(), String> {
        tauri::async_runtime::block_on(inbox::inbox_add(self.app.clone(), text.to_string()))
    }

    fn search_notes(&self, query: &str) -> Result<String, String> {
        let found = tauri::async_runtime::block_on(inbox::inbox_search(self.app.clone(), query.to_string()))?;
        let mut lines: Vec<String> = found.hits.iter().map(|h| format!("{}: {}", h.title, h.excerpt)).collect();
        if found.locked > 0 {
            lines.push(format!("{} more are locked with a PIN; they can only be read in SignalForge.", found.locked));
        }
        Ok(if lines.is_empty() { "No note mentions that.".into() } else { lines.join("\n") })
    }

    fn call_app(&self, tool: &mcp::Tool, args: &Value) -> Result<mcp::Answer, String> {
        tauri::async_runtime::block_on(helveticlabs::hub(&self.app)?.call(tool, args))
    }

    fn fetch(&self, url: &str) -> Result<String, String> {
        tauri::async_runtime::block_on(fetch(url))
    }

    fn own_briefing(&self) -> Option<String> {
        tauri::async_runtime::block_on(connector::briefing(&self.app))
    }

    fn start_mail(&self) {
        let app = self.app.clone();
        std::thread::spawn(move || courier(&app).and_then(|c| c.today()));
    }

    fn ask_mail(&self, question: Option<&str>) -> Result<String, String> {
        let courier = courier(&self.app)?;
        question.map_or_else(|| courier.today(), |q| courier.ask(q))
    }

    fn sound(&self, change: &Sound) -> Result<Option<u8>, String> {
        sound::change(change)
    }

    fn music(&self, what: Music) -> Result<(), String> {
        sound::music(what)
    }

    fn copy(&self, text: &str) -> Result<(), String> {
        rewrite::put_on_clipboard(text)
    }
}

/// Weather and headlines: a plain request without cookies or anything about
/// the user.
async fn fetch(url: &str) -> Result<String, String> {
    let failed = |e: reqwest::Error| e.without_url().to_string();
    let client = reqwest::Client::builder().https_only(true).timeout(FETCH_TIME).user_agent("JarvOS").build().map_err(failed)?;
    let mut page = client.get(url).send().await.and_then(reqwest::Response::error_for_status).map_err(failed)?;
    let mut bytes = Vec::new();
    while let Some(part) = page.chunk().await.map_err(failed)? {
        bytes.extend_from_slice(&part);
        if bytes.len() > MAX_PAGE_BYTES {
            return Err("That page is too long.".into());
        }
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// The second Claude for mail and calendar, started when it isn't running.
fn courier(app: &AppHandle) -> Result<Arc<Courier>, String> {
    let state = app.state::<AssistantState>();
    let parts = parts(app, &state)?;
    if !parts.wishes.get().mail {
        return Err("Mail and calendar are switched off in Settings.".into());
    }
    let mut courier = state.courier.lock().map_err(|e| e.to_string())?;
    if let Some(running) = courier.as_ref().filter(|c| c.alive()) {
        return Ok(running.clone());
    }
    let work = work_folder(app)?;
    std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    let started = Courier::start(&parts.places.home, work)?;
    *courier = Some(started.clone());
    Ok(started)
}

/// What JarvOS can do on its own (reflex.rs).
struct Own {
    app: AppHandle,
    parts: Parts,
}

impl Hands for Own {
    fn start_timer(&self, seconds: i64, text: &str) -> Result<(), String> {
        self.parts.timers.after(seconds, text).map(|_| ())
    }

    fn timers(&self) -> Vec<Timer> {
        self.parts.timers.all()
    }

    fn cancel_timer(&self, id: u32) -> Result<(), String> {
        self.parts.timers.cancel(id).map(|_| ())
    }

    fn may_sound(&self) -> bool {
        self.parts.wishes.get().sound
    }

    fn sound(&self, change: &Sound) -> Result<Option<u8>, String> {
        sound::change(change)
    }

    fn music(&self, what: Music) -> Result<(), String> {
        sound::music(what)
    }

    /// Only what needs no question and can't be mistaken.
    fn open(&self, name: &str) -> Option<String> {
        if let Some(skill) = saved_skills(&self.app).into_iter().find(|s| s.names.iter().any(|n| n.eq_ignore_ascii_case(name))) {
            if skill.script || skill.asks {
                return None;
            }
            return run_skill(&self.app, &skill).ok().map(|()| skill.names[0].clone());
        }
        let lower = name.to_lowercase();
        let app = apps::known().into_iter().find(|a| a.name.to_lowercase() == lower)?;
        os::adapter().launch_installed(&app.id).ok().map(|()| app.name)
    }
}

fn saved_skills(app: &AppHandle) -> Vec<Skill> {
    storage::read_json(app, "skills.json").ok().flatten().map(|v| skills_from(&v)).unwrap_or_default()
}

fn run_skill(app: &AppHandle, skill: &Skill) -> Result<(), String> {
    if skill.script {
        return os::run_script_guarded(&crate::script_policy(app), &skill.target);
    }
    if skill.target.starts_with("http") {
        os::adapter().open_url(&skill.target)
    } else {
        os::adapter().launch_app(&skill.target)
    }
}

/// The user's enabled skills without spoken parameters (Claude has its own
/// tools for the ones that need a word filled in).
fn skills_from(saved: &Value) -> Vec<Skill> {
    let text = |v: &Value| v.as_str().unwrap_or("").trim().to_string();
    saved
        .as_array()
        .into_iter()
        .flatten()
        .filter(|s| s["enabled"] == true && !text(&s["target"]).is_empty() && !text(&s["target"]).contains('{'))
        .map(|s| Skill {
            names: std::iter::once(text(&s["name"])).chain(s["aliases"].as_array().into_iter().flatten().map(text)).filter(|n| !n.is_empty()).collect(),
            script: s["action_type"] == "run_script",
            target: text(&s["target"]),
            asks: s["requires_confirmation"] == true,
        })
        .filter(|s| !s.names.is_empty())
        .collect()
}

struct Talk {
    session: Session,
    toolbox: Arc<Toolbox>,
}

/// Managed by the app; the parts are made at the first use.
#[derive(Default)]
pub struct AssistantState {
    asks: Arc<Asks>,
    talk: Mutex<Option<Talk>>,
    courier: Mutex<Option<Arc<Courier>>>,
    /// What JarvOS did by itself since Claude's last message.
    did: Mutex<Vec<String>>,
    parts: OnceLock<Option<Parts>>,
}

#[derive(Clone)]
struct Parts {
    places: Places,
    timers: Arc<Timers>,
    memory: Arc<Memory>,
    noticed: Arc<Memory>,
    wishes: Arc<WishFile>,
    jobs: Arc<Jobs>,
}

fn parts(app: &AppHandle, state: &AssistantState) -> Result<Parts, String> {
    state
        .parts
        .get_or_init(|| {
            let data = storage::data_dir(app).ok()?;
            let places = Places::detect()?;
            let (for_timers, for_jobs) = (app.clone(), app.clone());
            Some(Parts {
                timers: Timers::start(data.join("assistant-timers.json"), Box::new(move |t| timer_due(&for_timers, &t))),
                memory: Arc::new(Memory::new(data.join("assistant-memory.json"))),
                noticed: Arc::new(Memory::noticed(data.join("assistant-noticed.json"))),
                wishes: Arc::new(WishFile::new(data.join("assistant-briefing.json"))),
                jobs: Jobs::new(places.clone(), Box::new(move |job| job_ended(&for_jobs, job))),
                places,
            })
        })
        .clone()
        .ok_or_else(|| tr("JarvOS couldn't open its data folder.", "JarvOS konnte seinen Datenordner nicht öffnen.").into())
}

fn timer_due(app: &AppHandle, timer: &Timer) {
    let late = chrono::Utc::now().timestamp() - timer.due > 90;
    // With nobody to say it, the notification comes even when they are off:
    // the user asked for this one.
    let heard = app.state::<AssistantState>().parts.get().and_then(Option::as_ref).is_some_and(|p| p.timers.is_listened());
    crate::toast(app, &if timer.text.is_empty() { tr("Your timer is over.", "Dein Timer ist abgelaufen.").to_string() } else { timer.text.clone() }, !heard);
    let _ = app.emit(EVENT, Event::Timer { text: timer.text.clone(), late, run: timer.run });
}

fn job_ended(app: &AppHandle, job: Job) {
    crate::toast(app, &format!("{}: {}", job.title, job.result), false);
    let _ = app.emit(EVENT, Event::Job { job });
}

fn owner_only(app: &AppHandle) -> Result<(), String> {
    if claude::owner_unlocked(app) {
        Ok(())
    } else {
        Err(tr("The assistant is a developer option that isn't unlocked here.", "Der Assistent ist eine Entwickleroption, die hier nicht freigeschaltet ist.").into())
    }
}

fn args(system_file: &Path) -> Vec<String> {
    let servers = json!({ "mcpServers": { process::SERVER: { "type": "sdk", "name": process::SERVER } } }).to_string();
    [
        "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--include-partial-messages", "--verbose",
        "--model", MODEL, "--effort", "low", "--strict-mcp-config", "--mcp-config", &servers, "--setting-sources", "",
        "--settings", DENY_SETTINGS, "--no-session-persistence", "--disable-slash-commands", "--permission-prompt-tool", "stdio",
        "--tools", BUILT_IN, "--system-prompt-file", &system_file.to_string_lossy(),
    ]
    .map(String::from)
    .to_vec()
}

/// What the apps connected through HelveticLabs offer right now.
fn app_tools(app: &AppHandle) -> Vec<mcp::Tool> {
    helveticlabs::hub(app).map(|hub| hub.tools()).unwrap_or_default()
}

fn begin(app: &AppHandle, state: &AssistantState) -> Result<Talk, String> {
    let parts = parts(app, state)?;
    let work = work_folder(app)?;
    let failed = |e: std::io::Error| trf!("Couldn't prepare the request for Claude Code: {e}", "Die Anfrage an Claude Code liess sich nicht vorbereiten: {e}");
    std::fs::create_dir_all(&work).map_err(failed)?;
    // A file, not an argument: other programs can see a process's arguments,
    // and this holds what the user asked JarvOS to remember.
    remove_prompt_files(&work);
    let system_file = prompt_file(&work);
    let host = Arc::new(Shell { app: app.clone(), asks: state.asks.clone(), prompt: PromptFile(system_file.clone()), answered: AtomicBool::new(false) });
    let apps = app_tools(app);
    let mut names: Vec<String> = apps.iter().map(|t| t.app_name.clone()).collect();
    names.dedup();
    std::fs::write(&system_file, prompt::instructions(&parts.memory.all(), &host.skills(), &names, &parts.places.home.to_string_lossy())).map_err(failed)?;
    let toolbox = Arc::new(Toolbox {
        places: parts.places.clone(),
        host,
        timers: parts.timers,
        memory: parts.memory,
        jobs: parts.jobs,
        noticed: parts.noticed,
        mail: parts.wishes.get().mail,
        wishes: parts.wishes,
        calls: Calls::default(),
        apps,
        private_seen: AtomicBool::new(false),
        looked: AtomicBool::new(false),
    });
    let options = Options { program: claude_program(&parts.places.home), args: args(&system_file), folder: work };
    let session = Session::start(options, toolbox.clone())?;
    Ok(Talk { session, toolbox })
}

/// Starts Claude Code if it isn't running, so it is ready when the user has
/// finished the first sentence. The conversation is remembered until
/// `assistant_close`.
#[tauri::command]
pub async fn assistant_open(app: AppHandle) -> Result<(), String> {
    owner_only(&app)?;
    let state = app.state::<AssistantState>();
    let mut talk = state.talk.lock().map_err(|e| e.to_string())?;
    // Connected, disconnected or switched on since it began: Claude needs the
    // new list of tools.
    let mail = parts(&app, &state)?.wishes.get().mail;
    let current = |t: &Talk| t.session.alive() && t.toolbox.mail == mail && t.toolbox.apps == app_tools(&app);
    if !talk.as_ref().is_some_and(current) {
        *talk = None;
        *talk = Some(begin(&app, &state)?);
        // For the next conversation, if the last look is a while ago.
        helveticlabs::load_soon(&app);
        // Connected before the first question about a mail: that takes seconds.
        let app = app.clone();
        std::thread::spawn(move || courier(&app).map(|_| ()));
    }
    Ok(())
}

#[tauri::command]
pub async fn assistant_say(app: AppHandle, text: String) -> Result<(), String> {
    owner_only(&app)?;
    let text = text.trim().to_string();
    if text.is_empty() || text.chars().count() > MAX_SAID_CHARS {
        return Err(tr("That request is too long for Claude.", "Diese Anfrage ist zu lang für Claude.").into());
    }
    let state = app.state::<AssistantState>();
    let talk = state.talk.lock().map_err(|e| e.to_string())?;
    let talk = talk.as_ref().ok_or_else(|| tr("Claude Code stopped unexpectedly.", "Claude Code hat unerwartet aufgehört.").to_string())?;
    talk.toolbox.next_request();
    let did = state.did.lock().map(|mut d| std::mem::take(&mut *d)).unwrap_or_default();
    talk.session.say(&prompt::request(&text, &did))
}

/// A small, clear request JarvOS answers by itself, without Claude; null when
/// Claude has to. Doesn't wait for Claude Code to start.
#[tauri::command]
pub async fn assistant_reflex(app: AppHandle, text: String, german: bool) -> Result<Option<Reply>, String> {
    owner_only(&app)?;
    let Some(wanted) = reflex::understand(&text) else { return Ok(None) };
    let own = Own { parts: parts(&app, &app.state::<AssistantState>())?, app: app.clone() };
    let timers = wanted.iter().any(|r| matches!(r, Reflex::Timer { .. } | Reflex::CancelTimer));
    let reply = tauri::async_runtime::spawn_blocking(move || reflex::run(&wanted, german, &own)).await.map_err(|e| e.to_string())?;
    if timers {
        let _ = app.emit(EVENT, Event::Timers);
    }
    if let Some(reply) = &reply {
        if let Ok(mut did) = app.state::<AssistantState>().did.lock() {
            did.push(format!("\"{}\" -> {}", text.trim(), reply.text));
            let old = did.len().saturating_sub(MAX_DID);
            did.drain(..old);
        }
    }
    Ok(reply)
}

/// The user spoke over the answer, or dismissed the orb. Open questions are a no.
#[tauri::command]
pub async fn assistant_interrupt(app: AppHandle) {
    let state = app.state::<AssistantState>();
    state.asks.drop_all();
    if let Ok(talk) = state.talk.lock() {
        if let Some(t) = talk.as_ref() {
            t.session.interrupt();
        }
    }
    if let Ok(courier) = state.courier.lock() {
        if let Some(c) = courier.as_ref() {
            c.interrupt();
        }
    };
}

#[tauri::command]
pub fn assistant_answer(app: AppHandle, id: u64, yes: bool) {
    app.state::<AssistantState>().asks.answer(id, yes);
}

/// Ends the conversation; Claude forgets it. Jobs and timers go on.
#[tauri::command]
pub async fn assistant_close(app: AppHandle) {
    let state = app.state::<AssistantState>();
    state.asks.drop_all();
    let ended = state.talk.lock().ok().and_then(|mut t| t.take());
    drop(ended);
    drop(state.courier.lock().ok().and_then(|mut c| c.take()));
    state.did.lock().map(|mut did| did.clear()).unwrap_or_default();
}

/// The orb window hears timers and jobs from now on, or no longer.
#[tauri::command]
pub fn assistant_listening(app: AppHandle, on: bool) -> Result<(), String> {
    owner_only(&app)?;
    parts(&app, &app.state::<AssistantState>())?.timers.listening(on);
    Ok(())
}

/// Timers run from the app's start, not from the first conversation.
pub fn start_timers(app: &AppHandle) {
    if owner_only(app).is_ok() {
        let _ = parts(app, &app.state::<AssistantState>());
        // Takes seconds the first time; ready before the first "open ...".
        std::thread::spawn(apps::known);
    }
}

#[derive(Serialize)]
pub struct Overview {
    memory: Vec<Fact>,
    /// Noticed by JarvOS, waiting for a yes.
    noticed: Vec<Fact>,
    timers: Vec<Timer>,
    jobs: Vec<Job>,
    wishes: Wishes,
}

/// For Settings: what JarvOS remembers and what is running.
#[tauri::command]
pub fn assistant_overview(app: AppHandle) -> Result<Overview, String> {
    owner_only(&app)?;
    let parts = parts(&app, &app.state::<AssistantState>())?;
    Ok(Overview {
        memory: parts.memory.all(),
        noticed: parts.noticed.all(),
        timers: parts.timers.all(),
        jobs: parts.jobs.all(),
        wishes: parts.wishes.get(),
    })
}

/// Keeps or drops something JarvOS noticed; a click of the user in Settings.
#[tauri::command]
pub fn assistant_settle(app: AppHandle, text: String, keep: bool) -> Result<(), String> {
    owner_only(&app)?;
    let parts = parts(&app, &app.state::<AssistantState>())?;
    if keep && parts.noticed.holds(&text) {
        parts.memory.add(&text)?;
    }
    parts.noticed.remove(&text)
}

/// Removes a timer, reminder or routine; a click of the user in Settings.
#[tauri::command]
pub fn assistant_cancel_timer(app: AppHandle, id: u32) -> Result<(), String> {
    owner_only(&app)?;
    parts(&app, &app.state::<AssistantState>())?.timers.cancel(id).map(|_| ())
}

/// What is allowed for good and what the briefing uses; only what is given
/// changes. An empty place removes it.
#[tauri::command]
pub async fn assistant_wish(app: AppHandle, mail: Option<bool>, sound: Option<bool>, news: Option<bool>, place: Option<String>) -> Result<Wishes, String> {
    owner_only(&app)?;
    let work = move || {
        let state = app.state::<AssistantState>();
        let parts = parts(&app, &state)?;
        let place = match place.as_deref().map(str::trim) {
            None => None,
            Some("") => Some(None),
            Some(name) => Some(Some(briefing::place_named(name, &|url: &str| tauri::async_runtime::block_on(fetch(url)))?)),
        };
        let wishes = parts.wishes.change(|w| {
            w.mail = mail.unwrap_or(w.mail);
            w.sound = sound.unwrap_or(w.sound);
            w.news = news.unwrap_or(w.news);
            if let Some(place) = place {
                w.place = place;
            }
        })?;
        if !wishes.mail {
            drop(state.courier.lock().ok().and_then(|mut c| c.take()));
        }
        Ok(wishes)
    };
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

/// A click of the user in Settings; Claude has no tool for this.
#[tauri::command]
pub fn assistant_forget(app: AppHandle, text: String) -> Result<(), String> {
    owner_only(&app)?;
    parts(&app, &app.state::<AssistantState>())?.memory.remove(&text)?;
    remove_prompt_files(&work_folder(&app)?);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_conversation_has_no_shell_no_settings_and_no_connectors() {
        let args = args(Path::new("/data/prompt.md"));
        let after = |flag: &str| args[args.iter().position(|a| a == flag).expect(flag) + 1].clone();
        assert_eq!(after("--tools"), "Read,WebSearch,WebFetch");
        assert_eq!(after("--setting-sources"), "");
        assert_eq!(after("--permission-prompt-tool"), "stdio");
        for flag in ["--strict-mcp-config", "--no-session-persistence", "--include-partial-messages"] {
            assert!(args.contains(&flag.to_string()), "{flag}");
        }
        assert!(!args.iter().any(|a| a.contains("dangerously")));
        let deny: Value = serde_json::from_str(DENY_SETTINGS).unwrap();
        assert!(deny["permissions"]["deny"].as_array().unwrap().len() > 10);
    }

    #[test]
    fn the_instructions_leave_with_the_conversation() {
        let folder = std::env::temp_dir().join(format!("jarvos-prompt-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let (old, new) = (prompt_file(&folder), prompt_file(&folder));
        std::fs::write(&old, "x").unwrap();
        std::fs::write(&new, "x").unwrap();
        drop(PromptFile(old.clone()));
        assert!(!old.exists() && new.exists());
        std::fs::write(folder.join("other.md"), "x").unwrap();
        remove_prompt_files(&folder);
        assert!(!new.exists() && folder.join("other.md").exists());
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn takes_over_plain_skills_only() {
        let saved = json!([
            { "name": "Notepad", "aliases": ["notes"], "action_type": "launch_app", "target": "notepad", "enabled": true, "requires_confirmation": false },
            { "name": "Search", "aliases": [], "action_type": "open_url", "target": "https://x/?q={query}", "enabled": true },
            { "name": "Off", "aliases": [], "action_type": "launch_app", "target": "off", "enabled": false },
            { "name": "Backup", "aliases": [], "action_type": "run_script", "target": "b.ps1", "enabled": true, "requires_confirmation": true },
        ]);
        let skills = skills_from(&saved);
        assert_eq!(skills.len(), 2);
        assert_eq!(skills[0].names, ["Notepad", "notes"]);
        assert!(!skills[0].script && skills[1].script && skills[1].asks);
        assert!(skills_from(&json!({})).is_empty());
    }

    #[test]
    fn an_unanswered_question_is_a_no() {
        let asks = Asks::default();
        let (tx, rx) = channel();
        asks.open.lock().unwrap().insert(1, tx);
        asks.drop_all();
        assert!(!rx.recv().unwrap_or(false));
        let (tx, rx) = channel();
        asks.open.lock().unwrap().insert(2, tx);
        asks.answer(2, true);
        assert!(rx.recv().unwrap());
        asks.answer(2, true);
    }
}
