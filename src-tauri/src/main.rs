// Prevents an extra console window on Windows in release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// JarvOS desktop shell: background daemon with a tray icon; activation summons
// the full-screen always-on-top orb overlay (window "main"), Settings is a
// separate conventional window. Spec: handoff/JarvOS-spec.md §4.

mod autostart;
mod claude;
mod connector;
mod inbox;
mod lang;
mod os;
mod pull;
mod rewrite;
mod storage;
mod store;
mod wakeword;
mod stt;
mod tts;

use crate::lang::{tr, trf};
use serde_json::Value;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tauri_plugin_log::{Target, TargetKind};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::UpdaterExt;

const DEFAULT_HOTKEY: &str = "Ctrl+Shift+J";

// ---------- config / skills ----------

#[tauri::command]
fn get_config(app: AppHandle) -> Result<Option<Value>, String> {
    storage::read_json(&app, "config.json")
}

#[tauri::command]
fn set_config(app: AppHandle, config: Value) -> Result<(), String> {
    storage::write_json(&app, "config.json", &config)
}

#[tauri::command]
fn get_skills(app: AppHandle) -> Result<Option<Value>, String> {
    storage::read_json(&app, "skills.json")
}

#[tauri::command]
fn set_skills(app: AppHandle, skills: Value) -> Result<(), String> {
    storage::write_json(&app, "skills.json", &skills)
}

// ---------- action dispatch (through the OS adapter) ----------

/// `config.json`'s `script_policy` (spec §7 Config, §10), read fresh on
/// every dispatch rather than cached — the value the webview last saw could
/// be stale relative to what Settings just wrote. Missing/unreadable config
/// falls back to `registered_only`, the safe default (spec §8.3), never to
/// `off`/`prompt` which would either brick a fresh install or silently
/// widen the permission surface.
fn script_policy(app: &AppHandle) -> String {
    storage::read_json(app, "config.json")
        .ok()
        .flatten()
        .and_then(|v| {
            v.get("script_policy")
                .and_then(|s| s.as_str().map(String::from))
        })
        .unwrap_or_else(|| "registered_only".to_string())
}

/// `config.json`'s `audit_log_enabled` (opt-in, default off — spec §11
/// "no interaction written to durable history by default"). Read fresh per
/// dispatch, same reasoning as `script_policy` above.
fn audit_log_enabled(app: &AppHandle) -> bool {
    storage::read_json(app, "config.json")
        .ok()
        .flatten()
        .and_then(|v| v.get("audit_log_enabled").and_then(|b| b.as_bool()))
        .unwrap_or(false)
}

#[tauri::command]
async fn dispatch_action(
    app: AppHandle,
    action_type: String,
    target: String,
    skill_id: Option<String>,
) -> Result<(), String> {
    let adapter = os::adapter();
    let result = match action_type.as_str() {
        "launch_app" => adapter.launch_app(&target),
        "open_url" => adapter.open_url(&target),
        // Re-checked in Rust (os::run_script_guarded), not trusted from the
        // caller: dispatch_action is a Tauri command the webview can invoke
        // directly, so the frontend's script_policy gate in
        // frontend/src/llm/intent.ts is not sufficient on its own (spec §10).
        "run_script" => os::run_script_guarded(&script_policy(&app), &target),
        other => Err(trf!("Unknown action type: {other}", "Unbekannte Aktionsart: {other}")),
    };
    if audit_log_enabled(&app) {
        let record = serde_json::json!({
            "timestamp": chrono::Utc::now().to_rfc3339(),
            "skill_id": skill_id,
            "action_type": action_type,
            "target": target,
            "result": match &result {
                Ok(()) => "ok".to_string(),
                Err(e) => e.clone(),
            },
        });
        let _ = storage::append_audit_log(&app, &record);
    }
    result
}

/// Settings → Permissions "Clear log" — wipes the live file and all rotated
/// backups. Available regardless of the toggle so a previously-recorded log
/// can still be purged after audit logging is turned back off.
#[tauri::command]
fn clear_audit_log(app: AppHandle) -> Result<(), String> {
    storage::clear_audit_log(&app)
}

// ---------- file logging (opt-in, local file only, warn+ — spec §11) ----------
//
// tauri-plugin-log is registered once at startup with a fixed Warn threshold
// and a single LogDir target (no stdout/webview/network sinks). The
// Settings toggle doesn't reconfigure the plugin — it flips the `log` crate's
// global max level between Off (default) and Warn, so nothing is written
// unless the user has opted in, in either direction, without restarting.

/// `config.json`'s `log_to_file` (default off). Read once at startup so the
/// logger starts in the state Settings last saved, same pattern as
/// `stored_hotkey` above.
fn log_to_file_enabled(app: &AppHandle) -> bool {
    storage::read_json(app, "config.json")
        .ok()
        .flatten()
        .and_then(|v| v.get("log_to_file").and_then(|b| b.as_bool()))
        .unwrap_or(false)
}

/// The tray menu's items with their English and German texts, so they can
/// follow Settings → Language (`set_tray_language`, which also sets the
/// language of the shell's own messages, `lang.rs`).
struct TrayItems(Vec<(MenuItem<tauri::Wry>, &'static str, &'static str)>);

const TRAY_TEXTS: [(&str, &str, &str); 3] = [
    ("summon", "Summon JarvOS", "JarvOS rufen"),
    ("settings", "Settings", "Einstellungen"),
    ("quit", "Quit JarvOS", "JarvOS beenden"),
];

/// `config.json`'s `language` is "de": the tray starts in German. "auto"
/// follows the system language, which the orb window knows and sends.
fn stored_language_is_german(app: &AppHandle) -> bool {
    storage::read_json(app, "config.json")
        .ok()
        .flatten()
        .and_then(|v| v.get("language").and_then(|l| l.as_str()).map(|l| l == "de"))
        .unwrap_or(false)
}

/// Called by the orb window with the language of JarvOS's windows (i18n/ui.ts).
#[tauri::command]
fn set_tray_language(app: AppHandle, lang: String) -> Result<(), String> {
    let german = lang == "de";
    lang::set_german(german);
    if let Some(items) = app.try_state::<TrayItems>() {
        for (item, en, de) in &items.0 {
            item.set_text(if german { *de } else { *en }).map_err(|e| e.to_string())?;
        }
    }
    // An open Settings window keeps its title in step.
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.set_title(lang::tr("JarvOS Settings", "JarvOS Einstellungen"));
    }
    Ok(())
}

#[tauri::command]
fn set_file_logging(enabled: bool) -> Result<(), String> {
    log::set_max_level(if enabled {
        log::LevelFilter::Warn
    } else {
        log::LevelFilter::Off
    });
    Ok(())
}

/// Called from the overlay's `toError` (frontend/src/state/useJarvos.ts).
/// Goes through the standard `log` crate macros (not the plugin's raw
/// `log()` command) so the global max-level toggle above is what actually
/// gates whether anything reaches the file.
#[tauri::command]
fn log_frontend_error(message: String) {
    log::error!(target: "jarvos::frontend", "{message}");
}

#[tauri::command]
fn reveal_log_folder(app: AppHandle) -> Result<(), String> {
    let dir = app
        .path()
        .app_log_dir()
        .map_err(|e| trf!("No log dir: {e}", "Kein Log-Ordner: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| trf!("Couldn't create log dir: {e}", "Der Log-Ordner liess sich nicht anlegen: {e}"))?;
    os::adapter().reveal_path(&dir)
}

// ---------- Ollama proxy (localhost only — zero network egress) ----------

fn ensure_local(base_url: &str) -> Result<(), String> {
    // The host the request goes to, not a prefix of the text:
    // "http://localhost@example.com" starts like a local address but is example.com.
    let local = reqwest::Url::parse(base_url).is_ok_and(|u| {
        u.scheme() == "http" && matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
    });
    if local {
        Ok(())
    } else {
        Err(tr("JarvOS only talks to a local model (localhost).", "JarvOS spricht nur mit einem lokalen Modell (localhost).").into())
    }
}

/// Client for the local model. No proxy: the target is always loopback, and a
/// system proxy would otherwise get the transcript in plain text.
fn local_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .build()
        .map_err(|e| e.to_string())
}

/// Upper limits for one request to the local model, from connecting to the end
/// of the answer: a hung Ollama ends in an error, not in endless Thinking. The
/// chat limit leaves room for a cold model load on a slow machine. They sit on
/// the request, not on `local_client`, because model downloads (pull.rs) may
/// run for hours. The browser preview has the same two (platform.ts).
const CHAT_TIMEOUT: Duration = Duration::from_secs(300);
const TAGS_TIMEOUT: Duration = Duration::from_secs(10);

/// Sends a request to the local model and reads the whole answer within `limit`.
async fn send_local(
    request: reqwest::RequestBuilder,
    limit: Duration,
) -> Result<(reqwest::StatusCode, String), String> {
    // Without the word "Ollama": useJarvos turns that into "is Ollama running?".
    let too_long = || tr("The local model took too long to answer.", "Das lokale Modell hat zu lange für die Antwort gebraucht.").to_string();
    let res = request.timeout(limit).send().await.map_err(|e| {
        if e.is_timeout() {
            too_long()
        } else {
            trf!("Ollama unreachable: {e}", "Ollama ist nicht erreichbar: {e}")
        }
    })?;
    let status = res.status();
    let text = res
        .text()
        .await
        .map_err(|e| if e.is_timeout() { too_long() } else { e.to_string() })?;
    Ok((status, text))
}

/// The model list (`/api/tags`), hence the short limit.
#[tauri::command]
async fn ollama_get(base_url: String, path: String) -> Result<String, String> {
    ensure_local(&base_url)?;
    let url = format!("{}{}", base_url.trim_end_matches('/'), path);
    let (status, text) = send_local(local_client()?.get(&url), TAGS_TIMEOUT).await?;
    if !status.is_success() {
        return Err(trf!("Ollama responded {status}", "Ollama hat mit {status} geantwortet"));
    }
    Ok(text)
}

#[tauri::command]
async fn ollama_post(base_url: String, path: String, body: String) -> Result<String, String> {
    ensure_local(&base_url)?;
    let url = format!("{}{}", base_url.trim_end_matches('/'), path);
    let request = local_client()?
        .post(&url)
        .header("Content-Type", "application/json")
        .body(body);
    let (status, text) = send_local(request, CHAT_TIMEOUT).await?;
    if !status.is_success() {
        return Err(trf!("Ollama responded {status}: {text}", "Ollama hat mit {status} geantwortet: {text}"));
    }
    Ok(text)
}

// ---------- overlay / windows ----------

fn summon_overlay(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[tauri::command]
async fn show_overlay(app: AppHandle) -> Result<(), String> {
    summon_overlay(&app);
    Ok(())
}

#[tauri::command]
async fn hide_overlay(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("main") {
        w.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

// ---------- error notifications (tray toast when the overlay is hidden) ----------

fn notifications_enabled(app: &AppHandle) -> bool {
    storage::read_json(app, "config.json")
        .ok()
        .flatten()
        .and_then(|v| v.get("os_notifications").and_then(|b| b.as_bool()))
        .unwrap_or(true)
}

fn overlay_visible(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .map(|w| w.is_visible().unwrap_or(true))
        .unwrap_or(false)
}

/// Called from the overlay's `toError` (frontend/src/state/useJarvos.ts) so a
/// hands-free failure that happens while the orb is hidden (e.g. a wake-word
/// command) isn't silently lost. Skipped when the overlay is already showing
/// the same message, or when the user has turned notifications off.
#[tauri::command]
fn notify_failure(
    app: AppHandle,
    message: String,
    even_if_visible: Option<bool>,
) -> Result<(), String> {
    if !notifications_enabled(&app)
        || (overlay_visible(&app) && !even_if_visible.unwrap_or(false))
    {
        return Ok(());
    }
    app.notification()
        .builder()
        .title("JarvOS")
        .body(message)
        .show()
        .map_err(|e| e.to_string())
}

fn open_settings_impl(app: &AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("index.html".into()))
        .title(tr("JarvOS Settings", "JarvOS Einstellungen"))
        .inner_size(920.0, 720.0)
        .min_inner_size(640.0, 480.0)
        .build()
        .map_err(|e| trf!("Couldn't open settings: {e}", "Die Einstellungen liessen sich nicht öffnen: {e}"))?;
    Ok(())
}

// Async on purpose: window creation from a sync command can deadlock on Windows.
#[tauri::command]
async fn open_settings(app: AppHandle) -> Result<(), String> {
    open_settings_impl(&app)
}

// ---------- global hotkey ----------

/// Convert the UI's "Ctrl+Shift+J" form into the W3C-code form the shortcut
/// parser expects ("ctrl+shift+KeyJ").
fn normalize_hotkey(combo: &str) -> String {
    combo
        .split('+')
        .map(|part| {
            let p = part.trim();
            let lower = p.to_lowercase();
            match lower.as_str() {
                "ctrl" | "control" | "alt" | "shift" | "super" | "cmd" | "meta" => lower,
                "space" => "Space".into(),
                "esc" | "escape" => "Escape".into(),
                "enter" | "return" => "Enter".into(),
                "tab" => "Tab".into(),
                "up" => "ArrowUp".into(),
                "down" => "ArrowDown".into(),
                "left" => "ArrowLeft".into(),
                "right" => "ArrowRight".into(),
                _ if p.len() == 1 && p.chars().all(|c| c.is_ascii_alphabetic()) => {
                    format!("Key{}", p.to_uppercase())
                }
                _ if p.len() == 1 && p.chars().all(|c| c.is_ascii_digit()) => {
                    format!("Digit{p}")
                }
                _ if lower.starts_with('f') && lower[1..].parse::<u8>().is_ok() => {
                    lower.to_uppercase()
                }
                _ => p.to_string(),
            }
        })
        .collect::<Vec<_>>()
        .join("+")
}

fn parse_shortcut(combo: &str) -> Result<Shortcut, String> {
    normalize_hotkey(combo)
        .parse::<Shortcut>()
        .map_err(|e| trf!("Invalid hotkey \"{combo}\": {e}", "Ungültiges Tastenkürzel „{combo}“: {e}"))
}

fn stored_hotkey(app: &AppHandle) -> String {
    storage::read_json(app, "config.json")
        .ok()
        .flatten()
        .and_then(|v| v.get("hotkey").and_then(|h| h.as_str().map(String::from)))
        .unwrap_or_else(|| DEFAULT_HOTKEY.to_string())
}

/// `config.json`'s `rewrite_hotkey` ("" or missing = the feature is off).
fn stored_rewrite_hotkey(app: &AppHandle) -> String {
    storage::read_json(app, "config.json")
        .ok()
        .flatten()
        .and_then(|v| {
            v.get("rewrite_hotkey")
                .and_then(|h| h.as_str().map(String::from))
        })
        .unwrap_or_default()
}

fn stored_model(app: &AppHandle) -> Option<String> {
    storage::read_json(app, "config.json")
        .ok()
        .flatten()
        .and_then(|v| v.get("model_id").and_then(|m| m.as_str().map(String::from)))
}

#[tauri::command]
fn register_hotkey(app: AppHandle, hotkey: String) -> Result<(), String> {
    let new = parse_shortcut(&hotkey)?;
    if app.state::<rewrite::RewriteState>().is_rewrite(&new) {
        return Err(trf!(
            "\"{hotkey}\" is already the rewrite hotkey. Pick another combination.", "„{hotkey}“ ist schon das Tastenkürzel zum Umschreiben. Wähl eine andere Kombination."
        ));
    }
    let previous = parse_shortcut(&stored_hotkey(&app)).ok();
    let rewrite = app.state::<rewrite::RewriteState>().current();
    let gs = app.global_shortcut();
    // Drop whatever is live (it may differ from the stored value after a
    // backup import), then put the rewrite hotkey back alongside the new one.
    let _ = gs.unregister_all();
    let registered = gs.register(new);
    if registered.is_err() {
        // Keep the old binding working if the new one is rejected (e.g.
        // already bound by the system — Settings validation, spec §6.5).
        if let Some(old) = previous {
            let _ = gs.register(old);
        }
    }
    if let Some(r) = rewrite {
        let _ = gs.register(r);
    }
    registered.map_err(|e| trf!("Couldn't register \"{hotkey}\": {e}", "„{hotkey}“ liess sich nicht belegen: {e}"))
}

/// Binds (or, with an empty string, unbinds) the "rewrite selected text"
/// hotkey. Like `register_hotkey`, a rejected combination leaves the previous
/// binding in place.
#[tauri::command]
fn register_rewrite_hotkey(app: AppHandle, hotkey: String) -> Result<(), String> {
    let state = app.state::<rewrite::RewriteState>();
    let gs = app.global_shortcut();
    // The lock is never held across a register call: the shortcut handler
    // takes it too, and may be waiting on the same event-loop thread.
    let current = state.current();
    if hotkey.trim().is_empty() {
        if let Some(old) = current {
            let _ = gs.unregister(old);
        }
        state.set(None);
        return Ok(());
    }
    let new = parse_shortcut(&hotkey)?;
    if parse_shortcut(&stored_hotkey(&app)).ok() == Some(new) {
        return Err(trf!(
            "\"{hotkey}\" is already the summon hotkey. Pick another combination.", "„{hotkey}“ ist schon das Tastenkürzel zum Rufen. Wähl eine andere Kombination."
        ));
    }
    if let Some(old) = current {
        let _ = gs.unregister(old);
    }
    if let Err(e) = gs.register(new) {
        if let Some(old) = current {
            let _ = gs.register(old);
        }
        return Err(trf!("Couldn't register \"{hotkey}\": {e}", "„{hotkey}“ liess sich nicht belegen: {e}"));
    }
    state.set(Some(new));
    Ok(())
}

/// Hotkey press for the rewrite shortcut: runs the flow and shows a tray
/// notification if it fails (the overlay stays hidden the whole time).
fn run_rewrite(app: &AppHandle) {
    let state = app.state::<rewrite::RewriteState>();
    let notify_app = app.clone();
    rewrite::trigger(app, &state, stored_model(app), move |message| {
        if notifications_enabled(&notify_app) {
            let _ = notify_app
                .notification()
                .builder()
                .title("JarvOS")
                .body(message)
                .show();
        }
    });
}

// ---------- main ----------

/// Selects ring as the process-wide TLS provider. reqwest is built without one
/// (Cargo.toml) and panics on any client build if none is installed, even for
/// plain HTTP to Ollama, so this has to run before the first request. Err only
/// means a provider is already installed.
fn install_tls_provider() {
    let _ = rustls::crypto::ring::default_provider().install_default();
}

fn main() {
    install_tls_provider();
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            // Second launch: summon the existing overlay, don't spawn anew.
            summon_overlay(app);
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(
            // File-only sink; level fixed at Warn here, actual on/off gating
            // happens via log::set_max_level (see set_file_logging / setup below).
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Warn)
                .targets([Target::new(TargetKind::LogDir { file_name: None })])
                .build(),
        )
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if app.state::<rewrite::RewriteState>().is_rewrite(shortcut) {
                        if event.state() == ShortcutState::Pressed {
                            run_rewrite(app);
                        }
                        return;
                    }
                    match event.state() {
                        ShortcutState::Pressed => {
                            summon_overlay(app);
                            let _ = app.emit("jarvos://hotkey", "pressed");
                        }
                        ShortcutState::Released => {
                            let _ = app.emit("jarvos://hotkey", "released");
                        }
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            get_config,
            set_config,
            get_skills,
            set_skills,
            dispatch_action,
            ollama_get,
            ollama_post,
            pull::ollama_pull,
            show_overlay,
            hide_overlay,
            open_settings,
            register_hotkey,
            register_rewrite_hotkey,
            autostart::autostart_status,
            autostart::autostart_set,
            store::store_package,
            rewrite::read_clipboard_text,
            inbox::inbox_status,
            inbox::inbox_set_key,
            inbox::inbox_clear_key,
            inbox::inbox_add,
            inbox::inbox_search,
            claude::claude_status,
            claude::claude_set_key,
            claude::claude_clear_key,
            claude::claude_intent,
            claude::owner_unlock,
            claude::owner_lock,
            connector::connector_status,
            connector::connector_set,
            connector::connector_clear,
            connector::connector_call,
            notify_failure,
            clear_audit_log,
            set_file_logging,
            set_tray_language,
            log_frontend_error,
            reveal_log_folder,
            stt::stt_status,
            stt::stt_transcribe,
            tts::tts_status,
            tts::tts_speak,
            wakeword::wakeword_check_phrase,
            wakeword::wakeword_start,
            wakeword::wakeword_stop
        ])
        .manage(wakeword::WakewordState::default())
        .manage(rewrite::RewriteState::default())
        .setup(|app| {
            let handle = app.handle().clone();

            // Tray presence — the daemon face of JarvOS (spec §4).
            let german = stored_language_is_german(&handle);
            lang::set_german(german);
            let mut items = Vec::new();
            for (id, en, de) in TRAY_TEXTS {
                let text = if german { de } else { en };
                items.push((MenuItem::with_id(app, id, text, true, None::<&str>)?, en, de));
            }
            let menu = Menu::with_items(app, &[&items[0].0, &items[1].0, &items[2].0])?;
            app.manage(TrayItems(items));
            let icon = app
                .default_window_icon()
                .cloned()
                .expect("bundle icon missing");
            TrayIconBuilder::with_id("jarvos-tray")
                .tooltip("JarvOS")
                .icon(icon)
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "summon" => summon_overlay(app),
                    "settings" => {
                        if let Err(e) = open_settings_impl(app) {
                            log::warn!("{e}");
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        summon_overlay(tray.app_handle());
                    }
                })
                .build(app)?;

            // Register the persisted (or default) activation hotkey.
            match parse_shortcut(&stored_hotkey(&handle)) {
                Ok(shortcut) => {
                    if let Err(e) = handle.global_shortcut().register(shortcut) {
                        log::warn!("Global hotkey registration failed: {e}");
                    }
                }
                Err(e) => log::warn!("{e}"),
            }

            // Optional "rewrite selected text" hotkey (off until set in Settings).
            let rewrite_combo = stored_rewrite_hotkey(&handle);
            if !rewrite_combo.trim().is_empty() {
                if let Err(e) = register_rewrite_hotkey(handle.clone(), rewrite_combo) {
                    log::warn!("{e}");
                    // Unlike the summon hotkey this one is optional, so a
                    // silent failure would look like a broken feature.
                    if notifications_enabled(&handle) {
                        let _ = handle
                            .notification()
                            .builder()
                            .title("JarvOS")
                            .body(trf!("The rewrite hotkey isn't active: {e}", "Das Tastenkürzel zum Umschreiben ist nicht aktiv: {e}"))
                            .show();
                    }
                }
            }

            // File logging starts wherever Settings last left it (default off —
            // the plugin itself always registers at Warn; see set_file_logging).
            log::set_max_level(if log_to_file_enabled(&handle) {
                log::LevelFilter::Warn
            } else {
                log::LevelFilter::Off
            });

            // Auto-updater: check once on launch and emit an event for the
            // frontend to react to (Settings → About update banner) instead
            // of tauri's own dialog — `plugins.updater.dialog` is `false`.
            // A Microsoft Store copy gets its updates from the Store (store.rs).
            let updater_handle = handle.clone();
            tauri::async_runtime::spawn(async move {
                if store::is_store_package() {
                    return;
                }
                let updater = match updater_handle.updater() {
                    Ok(u) => u,
                    Err(e) => {
                        log::warn!("Updater unavailable: {e}");
                        return;
                    }
                };
                match updater.check().await {
                    Ok(Some(update)) => {
                        let _ = updater_handle.emit(
                            "jarvos://update-available",
                            serde_json::json!({
                                "version": update.version,
                                "notes": update.body.clone().unwrap_or_default(),
                            }),
                        );
                        if notifications_enabled(&updater_handle) {
                            let _ = updater_handle
                                .notification()
                                .builder()
                                .title("JarvOS")
                                .body(trf!("JarvOS {} is available.", "JarvOS {} ist da.", update.version))
                                .show();
                        }
                    }
                    Ok(None) => {}
                    Err(e) => log::warn!("Update check failed: {e}"),
                }
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the overlay dissolves it to the tray, never exits.
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    let _ = window.hide();
                    api.prevent_close();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building JarvOS")
        .run(|_app, event| {
            // Daemon semantics: hiding/closing windows never ends the process;
            // only the tray's Quit (exit code) does.
            if let RunEvent::ExitRequested { code, api, .. } = event {
                if code.is_none() {
                    api.prevent_exit();
                }
            }
        });
}

#[cfg(test)]
mod tls_tests {
    #[test]
    fn http_clients_build_once_the_provider_is_installed() {
        super::install_tls_provider();
        super::install_tls_provider(); // a second call must not panic either
        assert!(super::local_client().is_ok());
    }
}

#[cfg(test)]
mod local_model_timeout_tests {
    use super::{install_tls_provider, local_client, ollama_get, ollama_post, send_local};
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::time::Duration;
    use tauri::async_runtime::block_on;

    /// Stands in for Ollama: takes one request, sends `reply` and then keeps
    /// the connection open without another word until the client gives up.
    fn local_server(reply: &'static str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0; 1024];
            assert!(stream.read(&mut buf).unwrap() > 0);
            stream.write_all(reply.as_bytes()).unwrap();
            while stream.read(&mut buf).is_ok_and(|n| n > 0) {}
        });
        url
    }

    #[test]
    fn a_hung_model_ends_in_the_timeout_reason() {
        install_tls_provider();
        // Never answers at all, and stops in the middle of its answer.
        for reply in ["", "HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n{"] {
            let request = local_client().unwrap().post(local_server(reply)).body("{}");
            let result = block_on(send_local(request, Duration::from_millis(300)));
            assert_eq!(result, Err("The local model took too long to answer.".to_string()), "{reply}");
        }
    }

    #[test]
    fn an_answer_within_the_limit_still_arrives() {
        install_tls_provider();
        const REPLY: &str = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}";
        let chat = ollama_post(local_server(REPLY), "/api/chat".into(), "{}".into());
        assert_eq!(block_on(chat), Ok("{}".to_string()));
        let tags = ollama_get(local_server(REPLY), "/api/tags".into());
        assert_eq!(block_on(tags), Ok("{}".to_string()));
    }
}

#[cfg(test)]
mod hotkey_tests {
    use super::normalize_hotkey;

    #[test]
    fn normalizes_modifiers_and_letter_key() {
        assert_eq!(normalize_hotkey("Ctrl+Shift+J"), "ctrl+shift+KeyJ");
        assert_eq!(normalize_hotkey("Cmd+A"), "cmd+KeyA");
    }

    #[test]
    fn maps_digit_keys() {
        assert_eq!(normalize_hotkey("Alt+5"), "alt+Digit5");
    }

    #[test]
    fn maps_named_keys() {
        assert_eq!(normalize_hotkey("Ctrl+Space"), "ctrl+Space");
        assert_eq!(normalize_hotkey("Alt+Esc"), "alt+Escape");
        assert_eq!(normalize_hotkey("Ctrl+Escape"), "ctrl+Escape");
        assert_eq!(normalize_hotkey("Shift+Enter"), "shift+Enter");
        assert_eq!(normalize_hotkey("Shift+Return"), "shift+Enter");
        assert_eq!(normalize_hotkey("Ctrl+Tab"), "ctrl+Tab");
        assert_eq!(normalize_hotkey("Ctrl+Up"), "ctrl+ArrowUp");
        assert_eq!(normalize_hotkey("Ctrl+Down"), "ctrl+ArrowDown");
        assert_eq!(normalize_hotkey("Ctrl+Left"), "ctrl+ArrowLeft");
        assert_eq!(normalize_hotkey("Ctrl+Right"), "ctrl+ArrowRight");
    }

    #[test]
    fn maps_function_keys() {
        assert_eq!(normalize_hotkey("Ctrl+F5"), "ctrl+F5");
        assert_eq!(normalize_hotkey("Ctrl+f12"), "ctrl+F12");
    }

    #[test]
    fn trims_whitespace_around_parts() {
        assert_eq!(normalize_hotkey(" Ctrl + Shift + J "), "ctrl+shift+KeyJ");
    }

    #[test]
    fn passes_through_unrecognized_tokens_unchanged() {
        assert_eq!(normalize_hotkey("Ctrl+Weird"), "ctrl+Weird");
    }
}

#[cfg(test)]
mod tests {
    use super::ensure_local;

    #[test]
    fn only_loopback_hosts_count_as_local() {
        for ok in ["http://127.0.0.1:11434", "http://localhost:11434/", "http://[::1]:11434", "http://localhost"] {
            assert!(ensure_local(ok).is_ok(), "{ok}");
        }
        for bad in [
            "http://localhost@example.com",
            "http://localhost:11434@example.com",
            "http://127.0.0.1.example.com",
            "http://localhost.example.com:11434",
            "https://localhost:11434",
            "ftp://127.0.0.1",
            "localhost:11434",
            "",
        ] {
            assert!(ensure_local(bad).is_err(), "{bad}");
        }
    }
}
