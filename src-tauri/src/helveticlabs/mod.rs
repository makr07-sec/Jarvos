// The connection with the user's HelveticLabs account (docs/ASSISTANT.md):
// JarvOS signs in once in the browser, and Claude can then use the apps the
// user signs in to with HelveticLabs. Which apps there are, where they are and
// what may be asked for all comes from HelveticLabs; no app is named here.
//
//   GET  {API}/oauth/clients/jarvos-desktop   what JarvOS may ask for
//   GET  {API}/oauth/authorize                in the browser: the user allows it
//   POST {API}/oauth/token                    code or refresh token -> tokens
//   GET  {API}/oauth/apps                     the apps and their MCP addresses
//   POST {API}/oauth/revoke                   disconnect
//
// JarvOS can't keep a secret, so it has none: the sign-in is tied to it by a
// PKCE verifier. The refresh token lies in a file of its own, never in
// config.json, the log or the webview. It works once, and using it twice ends
// the connection, so all requests for tokens go through one lock. Every app
// gets a token of its own that the others don't take.
//
// Owner only, like the conversation: every command checks the owner code.

mod callback;
pub mod mcp;

use crate::lang::{tr, trf};
use crate::{claude, os, storage};
use base64::Engine;
use callback::Callback;
use mcp::{Answer, Fail, Tool};
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock, RwLock};
use std::time::{Duration, Instant};
use tauri::async_runtime::Mutex;
use tauri::{AppHandle, Manager};

const API: &str = "https://api.helveticlabs.org";
const CLIENT: &str = "jarvos-desktop";
const FILE: &str = "helveticlabs.json";
/// For signing in and pressing "Allow" in the browser.
const CONNECT_TIME: Duration = Duration::from_secs(5 * 60);
const REQUEST_TIME: Duration = Duration::from_secs(20);
/// The apps' tools are looked up again after this long.
const FRESH: Duration = Duration::from_secs(10 * 60);
/// The background look: at once, and again while there is a problem.
const RETRIES: [Duration; 4] = [Duration::ZERO, Duration::from_secs(20), Duration::from_secs(90), Duration::from_secs(240)];
/// A token is replaced this long before it ends.
const EARLY: Duration = Duration::from_secs(90);

/// What the file holds.
#[derive(Clone, Serialize, Deserialize)]
struct Saved {
    refresh_token: String,
    /// Everything the user allowed.
    scope: String,
}

/// An app as HelveticLabs lists it.
#[derive(Debug, Clone, Deserialize)]
struct App {
    slug: String,
    name: String,
    mcp_url: String,
    scopes: Vec<String>,
}

/// An app with its tools, or with the reason there are none.
#[derive(Debug, Clone)]
struct Loaded {
    app: App,
    tools: Vec<Tool>,
    problem: Option<String>,
}

#[derive(Default)]
struct Found {
    apps: Vec<Loaded>,
    at: Option<Instant>,
    /// Counts up when a connection ends: a look that began before it doesn't count.
    connection: u64,
}

/// For Settings.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct AppStatus {
    name: String,
    /// JarvOS can create or tick off something there, not only read.
    writes: bool,
    problem: Option<String>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Status {
    connected: bool,
    apps: Vec<AppStatus>,
    /// Why the apps couldn't be looked up.
    problem: Option<String>,
}

struct Token {
    text: String,
    until: Instant,
}

#[derive(Default)]
struct Tokens {
    /// Access tokens by their scope.
    access: HashMap<String, Token>,
    /// Newer than the file, because writing it failed.
    unsaved: Option<Saved>,
}

pub struct Hub {
    api: String,
    folder: PathBuf,
    http: Client,
    /// Held while a new token is fetched, so there is one request at a time.
    tokens: Mutex<Tokens>,
    found: RwLock<Found>,
    /// Counts up with every try to connect; an older one gives up.
    tries: AtomicU64,
    /// A background look is running (`load_soon`).
    looking: AtomicBool,
}

fn no_hub() -> Fail {
    Fail::Said(tr("HelveticLabs can't be reached right now. Try again in a moment.", "HelveticLabs ist gerade nicht erreichbar. Versuch es gleich nochmals.").into())
}

/// "a=1&b=2", escaped.
fn form(fields: &[(&str, &str)]) -> String {
    Url::parse_with_params("http://x/", fields).ok().and_then(|u| u.query().map(String::from)).unwrap_or_default()
}

fn random() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    rustls::crypto::ring::default_provider()
        .secure_random
        .fill(&mut bytes)
        .map_err(|_| tr("Couldn't start the sign-in.", "Die Anmeldung liess sich nicht starten.").to_string())?;
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes))
}

fn challenge(verifier: &str) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier))
}

impl Hub {
    pub fn new(api: &str, folder: PathBuf) -> Result<Self, String> {
        // No redirects: a token must not follow a 3xx to another host.
        let http = Client::builder()
            .timeout(REQUEST_TIME)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| tr("Couldn't start the request.", "Die Anfrage liess sich nicht starten.").to_string())?;
        Ok(Self { api: api.into(), folder, http, tokens: Mutex::default(), found: RwLock::default(), tries: AtomicU64::new(0), looking: AtomicBool::new(false) })
    }

    fn saved(&self) -> Option<Saved> {
        storage::read_json_at(&self.folder, FILE).ok().flatten().and_then(|v| serde_json::from_value(v).ok())
    }

    pub fn connected(&self) -> bool {
        self.saved().is_some()
    }

    fn forget(&self, tokens: &mut Tokens) -> Result<(), String> {
        *tokens = Tokens::default();
        if let Ok(mut found) = self.found.write() {
            *found = Found { connection: found.connection + 1, ..Found::default() };
        }
        storage::remove_file_at(&self.folder, FILE)
    }

    async fn post(&self, path: &str, fields: &[(&str, &str)]) -> Result<(u16, Value), Fail> {
        let answer = self
            .http
            .post(format!("{}{path}", self.api))
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body(form(fields))
            .send()
            .await
            .map_err(|_| no_hub())?;
        let status = answer.status().as_u16();
        Ok((status, answer.json().await.unwrap_or(Value::Null)))
    }

    /// Keeps what a token request brought: the refresh token first, because the
    /// old one no longer works. If the disk refuses, it stays in memory and is
    /// written the next time.
    fn keep(&self, tokens: &mut Tokens, body: &Value, allowed: &str) -> Result<String, Fail> {
        let (Some(access), Some(refresh)) = (body["access_token"].as_str(), body["refresh_token"].as_str()) else { return Err(no_hub()) };
        let saved = Saved { refresh_token: refresh.into(), scope: allowed.into() };
        tokens.unsaved = match storage::write_private_json_at(&self.folder, FILE, &json!(saved)) {
            Ok(()) => None,
            Err(e) => {
                log::warn!("The HelveticLabs connection couldn't be saved: {e}");
                Some(saved)
            }
        };
        let time = Duration::from_secs(body["expires_in"].as_u64().unwrap_or(0)).saturating_sub(EARLY);
        let scope = body["scope"].as_str().unwrap_or(allowed);
        tokens.access.insert(scope.into(), Token { text: access.into(), until: Instant::now() + time });
        Ok(access.into())
    }

    /// An access token for exactly this scope.
    async fn token(&self, scope: &str) -> Result<String, Fail> {
        let mut tokens = self.tokens.lock().await;
        if let Some(t) = tokens.access.get(scope).filter(|t| t.until > Instant::now()) {
            return Ok(t.text.clone());
        }
        let saved = tokens.unsaved.clone().or_else(|| self.saved()).ok_or(Fail::SignedOut)?;
        let fields = [("grant_type", "refresh_token"), ("client_id", CLIENT), ("refresh_token", saved.refresh_token.as_str()), ("scope", scope)];
        let (status, body) = self.post("/oauth/token", &fields).await?;
        match status {
            200 => self.keep(&mut tokens, &body, &saved.scope),
            400 | 401 if body["error"] == "invalid_grant" || body["error"] == "invalid_client" => {
                log::info!("The connection with HelveticLabs has ended");
                let _ = self.forget(&mut tokens);
                Err(Fail::SignedOut)
            }
            _ => Err(no_hub()),
        }
    }

    /// An app no longer took this token: disconnected, or simply too old.
    async fn drop_token(&self, scope: &str) {
        self.tokens.lock().await.access.remove(scope);
    }

    /// Signs in through the browser. `open` shows an address there.
    pub async fn connect(&self, open: impl FnOnce(&str) -> Result<(), String>) -> Result<(), String> {
        let mine = self.tries.fetch_add(1, Ordering::SeqCst) + 1;
        let scope = self.offered().await.map_err(Fail::text)?;
        let (verifier, state) = (random()?, random()?);
        let callback = Callback::open().map_err(|e| trf!("Couldn't wait for the browser: {e}", "Auf den Browser liess sich nicht warten: {e}"))?;
        let (address, challenge) = (callback.address.clone(), challenge(&verifier));
        let fields = [
            ("response_type", "code"),
            ("client_id", CLIENT),
            ("redirect_uri", address.as_str()),
            ("scope", scope.as_str()),
            ("state", state.as_str()),
            ("code_challenge", challenge.as_str()),
            ("code_challenge_method", "S256"),
        ];
        open(&format!("{}/oauth/authorize?{}", self.api, form(&fields)))?;
        let code = {
            // Waiting blocks a thread; the counter tells it to give up.
            let (done, waiting) = std::sync::mpsc::channel();
            let given_up = Arc::new(AtomicBool::new(false));
            let stop = given_up.clone();
            std::thread::spawn(move || {
                let _ = done.send(callback.wait(&state, CONNECT_TIME, || stop.load(Ordering::SeqCst)));
            });
            loop {
                match waiting.try_recv() {
                    Ok(result) => break result?,
                    Err(std::sync::mpsc::TryRecvError::Disconnected) => return Err(no_hub().text()),
                    Err(std::sync::mpsc::TryRecvError::Empty) => {}
                }
                if self.tries.load(Ordering::SeqCst) != mine {
                    given_up.store(true, Ordering::SeqCst);
                }
                pause(Duration::from_millis(100)).await;
            }
        };
        let fields = [("grant_type", "authorization_code"), ("client_id", CLIENT), ("code", code.as_str()), ("redirect_uri", address.as_str()), ("code_verifier", verifier.as_str())];
        let mut tokens = self.tokens.lock().await;
        let (status, body) = self.post("/oauth/token", &fields).await.map_err(Fail::text)?;
        if status != 200 {
            log::warn!("HelveticLabs refused the sign-in: HTTP {status}");
            return Err(tr("HelveticLabs didn't confirm the sign-in. Try again.", "HelveticLabs hat die Anmeldung nicht bestätigt. Versuch es nochmals.").into());
        }
        // Connected before, with another account maybe: that one is over.
        let before = tokens.unsaved.clone().or_else(|| self.saved());
        let _ = self.forget(&mut tokens);
        let allowed = body["scope"].as_str().unwrap_or(&scope).to_string();
        self.keep(&mut tokens, &body, &allowed).map_err(Fail::text)?;
        let homeless = tokens.unsaved.take();
        if homeless.is_some() {
            let _ = self.forget(&mut tokens);
        }
        drop(tokens);
        if let Some(old) = before {
            if !self.revoked(&old).await {
                log::warn!("The connection from before couldn't be ended at HelveticLabs");
            }
        }
        if let Some(new) = homeless {
            self.revoked(&new).await;
            return Err(tr("The connection couldn't be saved on this computer.", "Die Verbindung liess sich auf diesem Computer nicht speichern.").into());
        }
        Ok(())
    }

    pub fn cancel(&self) {
        self.tries.fetch_add(1, Ordering::SeqCst);
    }

    /// Everything HelveticLabs lets JarvOS ask for.
    async fn offered(&self) -> Result<String, Fail> {
        let answer = self.http.get(format!("{}/oauth/clients/{CLIENT}", self.api)).send().await.map_err(|_| no_hub())?;
        let body: Value = answer.json().await.map_err(|_| no_hub())?;
        let scopes: Vec<&str> = body["scopes"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        if scopes.is_empty() {
            return Err(Fail::Said(tr("HelveticLabs doesn't know JarvOS yet.", "HelveticLabs kennt JarvOS noch nicht.").into()));
        }
        Ok(scopes.join(" "))
    }

    /// Ends the connection here in any case; HelveticLabs may be out of reach.
    pub async fn disconnect(&self) -> Result<(), String> {
        let mut tokens = self.tokens.lock().await;
        let saved = tokens.unsaved.clone().or_else(|| self.saved());
        self.forget(&mut tokens)?;
        if let Some(saved) = saved {
            if !self.revoked(&saved).await {
                return Err(tr(
                    "JarvOS forgot the connection, but HelveticLabs can't be reached. Disconnect JarvOS there under Connected Projects as well.",
                    "JarvOS hat die Verbindung vergessen, aber HelveticLabs ist nicht erreichbar. Trenne JarvOS dort auch unter Verbundene Projekte.",
                )
                .into());
            }
        }
        Ok(())
    }

    async fn revoked(&self, saved: &Saved) -> bool {
        let answer = self.post("/oauth/revoke", &[("client_id", CLIENT), ("token", &saved.refresh_token)]).await;
        matches!(answer, Ok((200, _)))
    }

    /// Looks up the apps and their tools, unless that was just done.
    pub async fn load(&self, again: bool) -> Result<(), Fail> {
        if !self.connected() {
            return Ok(());
        }
        let fresh = |f: &Found| f.at.is_some_and(|at| at.elapsed() < FRESH) && f.apps.iter().all(|a| a.problem.is_none());
        let (known, connection) = match self.found.read() {
            Ok(found) if !again && fresh(&found) => return Ok(()),
            Ok(found) => (found.apps.clone(), found.connection),
            Err(_) => return Err(no_hub()),
        };
        let all = self.saved().ok_or(Fail::SignedOut)?.scope;
        let mut listed = self.listed(&all).await;
        if matches!(listed, Err(Fail::SignedOut)) {
            self.drop_token(&all).await;
            listed = self.listed(&all).await;
            if matches!(listed, Err(Fail::SignedOut)) && self.connected() {
                return Err(Fail::Said(
                    tr("HelveticLabs doesn't accept the connection any more. Disconnect and connect again.", "HelveticLabs nimmt die Verbindung nicht mehr an. Trenne sie und verbinde dich neu.").into(),
                ));
            }
        }
        let mut apps = Vec::new();
        for app in listed? {
            let one = &app;
            let tools = self.with_token(one, |url, token| async move { mcp::tools(&self.http, &one.slug, &one.name, url, &token).await }).await;
            apps.push(match tools {
                Ok(tools) => Loaded { app, tools, problem: None },
                Err(fail) => {
                    // The whole connection is over, not just this app.
                    if !self.connected() {
                        return Err(Fail::SignedOut);
                    }
                    // Its tools stay: it may be back in a moment.
                    let tools = known.iter().find(|k| k.app.slug == app.slug).map(|k| k.tools.clone()).unwrap_or_default();
                    Loaded { app, tools, problem: Some(fail.text()) }
                }
            });
        }
        if let Ok(mut found) = self.found.write() {
            if found.connection == connection {
                *found = Found { apps, at: Some(Instant::now()), connection };
            }
        }
        Ok(())
    }

    async fn listed(&self, all: &str) -> Result<Vec<App>, Fail> {
        let token = self.token(all).await?;
        let answer = self.http.get(format!("{}/oauth/apps", self.api)).bearer_auth(token).send().await.map_err(|_| no_hub())?;
        match answer.status().as_u16() {
            200 => {
                let mut body: Value = answer.json().await.map_err(|_| no_hub())?;
                serde_json::from_value(body["apps"].take()).map_err(|_| no_hub())
            }
            401 | 403 => Err(Fail::SignedOut),
            _ => Err(no_hub()),
        }
    }

    /// Runs a request to an app with its token, and once more with a new one
    /// if the app didn't take it.
    async fn with_token<T, F: std::future::Future<Output = Result<T, Fail>>>(&self, app: &App, request: impl Fn(Url, String) -> F) -> Result<T, Fail> {
        let url = mcp::valid_address(&app.mcp_url).ok_or_else(|| Fail::Said(mcp::unreachable(&app.name)))?;
        let scope = app.scopes.join(" ");
        match request(url.clone(), self.token(&scope).await?).await {
            Err(Fail::SignedOut) => {
                self.drop_token(&scope).await;
                match request(url, self.token(&scope).await?).await {
                    // A brand-new token: it's the app, not the connection.
                    Err(Fail::SignedOut) => Err(Fail::Said(mcp::unreachable(&app.name))),
                    other => other,
                }
            }
            other => other,
        }
    }

    pub fn tools(&self) -> Vec<Tool> {
        self.found.read().map(|f| f.apps.iter().flat_map(|a| a.tools.clone()).collect()).unwrap_or_default()
    }

    pub async fn call(&self, tool: &Tool, args: &Value) -> Result<Answer, String> {
        let app = self.found.read().ok().and_then(|f| f.apps.iter().find(|a| a.app.slug == tool.app).map(|a| a.app.clone()));
        let app = app.ok_or_else(|| Fail::SignedOut.text())?;
        self.with_token(&app, |url, token| async move { mcp::call(&self.http, tool, url, &token, args).await }).await.map_err(Fail::text)
    }

    fn status(&self) -> Status {
        let apps = self.found.read().map(|f| f.apps.clone()).unwrap_or_default();
        Status {
            connected: self.connected(),
            apps: apps.into_iter().map(|a| AppStatus { writes: a.tools.iter().any(|t| t.asks), name: a.app.name, problem: a.problem }).collect(),
            problem: None,
        }
    }

    /// The status after a look at the apps.
    async fn seen(&self, again: bool) -> Status {
        let looked = self.load(again).await;
        Status {
            problem: match looked {
                // Ended on helveticlabs.org: simply not connected any more.
                Ok(()) | Err(Fail::SignedOut) => None,
                Err(fail) => Some(fail.text()),
            },
            ..self.status()
        }
    }
}

/// A pause that doesn't block the async runtime.
async fn pause(time: Duration) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(time)).await;
}

// ---------- the app's side ----------

/// Managed by the app; made at the first use.
#[derive(Default)]
pub struct HubState(OnceLock<Option<Arc<Hub>>>);

pub fn hub(app: &AppHandle) -> Result<Arc<Hub>, String> {
    app.state::<HubState>()
        .0
        .get_or_init(|| storage::data_dir(app).and_then(|folder| Hub::new(API, folder)).ok().map(Arc::new))
        .clone()
        .ok_or_else(|| tr("JarvOS couldn't open its data folder.", "JarvOS konnte seinen Datenordner nicht öffnen.").into())
}

/// The owner code leaves this computer, and the connection with it.
pub async fn leave(app: &AppHandle) -> Result<(), String> {
    let hub = hub(app)?;
    if hub.connected() {
        hub.disconnect().await?;
    }
    Ok(())
}

fn owners_hub(app: &AppHandle) -> Result<Arc<Hub>, String> {
    if claude::owner_unlocked(app) {
        hub(app)
    } else {
        Err(tr("The assistant is a developer option that isn't unlocked here.", "Der Assistent ist eine Entwickleroption, die hier nicht freigeschaltet ist.").into())
    }
}

/// Looks the apps up in the background, so their tools are there when a
/// conversation begins. After a start at sign-in the network may not be up yet,
/// and HelveticLabs takes a refresh whose answer got lost once more for ten
/// minutes only: so it tries again soon.
pub fn load_soon(app: &AppHandle) {
    let Ok(hub) = owners_hub(app) else { return };
    if hub.looking.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        for wait in RETRIES {
            pause(wait).await;
            let status = hub.seen(false).await;
            let Some(problem) = status.problem.or_else(|| status.apps.into_iter().find_map(|a| a.problem)) else { break };
            log::info!("Looking up the HelveticLabs apps: {problem}");
        }
        hub.looking.store(false, Ordering::SeqCst);
    });
}

/// Opens the browser and waits until the user allowed it, refused or gave up.
#[tauri::command]
pub async fn hub_connect(app: AppHandle) -> Result<Status, String> {
    let hub = owners_hub(&app)?;
    hub.connect(|url| os::adapter().open_url(url)).await?;
    // Back from the browser, to where the user started.
    let _ = crate::open_settings_impl(&app);
    Ok(hub.seen(true).await)
}

#[tauri::command]
pub fn hub_cancel(app: AppHandle) -> Result<(), String> {
    owners_hub(&app)?.cancel();
    Ok(())
}

#[tauri::command]
pub async fn hub_disconnect(app: AppHandle) -> Result<Status, String> {
    let hub = owners_hub(&app)?;
    hub.disconnect().await?;
    Ok(hub.status())
}

#[tauri::command]
pub async fn hub_status(app: AppHandle) -> Result<Status, String> {
    Ok(owners_hub(&app)?.seen(false).await)
}

#[cfg(test)]
mod tests;
