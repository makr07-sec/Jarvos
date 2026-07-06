// Prevents an extra console window on Windows in release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// JarvOS desktop shell: background daemon with a tray icon; activation summons
// the full-screen always-on-top orb overlay (window "main"), Settings is a
// separate conventional window. Spec: handoff/JarvOS-spec.md §4.

mod os;
mod storage;

use serde_json::Value;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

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

#[tauri::command]
async fn dispatch_action(action_type: String, target: String) -> Result<(), String> {
    let adapter = os::adapter();
    match action_type.as_str() {
        "launch_app" => adapter.launch_app(&target),
        "open_url" => adapter.open_url(&target),
        "run_script" => adapter.run_script(&target),
        other => Err(format!("Unknown action type: {other}")),
    }
}

// ---------- Ollama proxy (localhost only — zero network egress) ----------

fn ensure_local(base_url: &str) -> Result<(), String> {
    let ok = ["http://127.0.0.1", "http://localhost", "http://[::1]"]
        .iter()
        .any(|p| base_url.starts_with(p));
    if ok {
        Ok(())
    } else {
        Err("JarvOS only talks to a local model (localhost).".into())
    }
}

#[tauri::command]
async fn ollama_get(base_url: String, path: String) -> Result<String, String> {
    ensure_local(&base_url)?;
    let url = format!("{}{}", base_url.trim_end_matches('/'), path);
    let res = reqwest::get(&url)
        .await
        .map_err(|e| format!("Ollama unreachable: {e}"))?;
    let status = res.status();
    let text = res.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(format!("Ollama responded {status}"));
    }
    Ok(text)
}

#[tauri::command]
async fn ollama_post(base_url: String, path: String, body: String) -> Result<String, String> {
    ensure_local(&base_url)?;
    let url = format!("{}{}", base_url.trim_end_matches('/'), path);
    let client = reqwest::Client::new();
    let res = client
        .post(&url)
        .header("Content-Type", "application/json")
        .body(body)
        .send()
        .await
        .map_err(|e| format!("Ollama unreachable: {e}"))?;
    let status = res.status();
    let text = res.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(format!("Ollama responded {status}: {text}"));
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

fn open_settings_impl(app: &AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(());
    }
    WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("index.html".into()))
        .title("JarvOS Settings")
        .inner_size(920.0, 720.0)
        .min_inner_size(640.0, 480.0)
        .build()
        .map_err(|e| format!("Couldn't open settings: {e}"))?;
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
        .map_err(|e| format!("Invalid hotkey \"{combo}\": {e}"))
}

fn stored_hotkey(app: &AppHandle) -> String {
    storage::read_json(app, "config.json")
        .ok()
        .flatten()
        .and_then(|v| v.get("hotkey").and_then(|h| h.as_str().map(String::from)))
        .unwrap_or_else(|| DEFAULT_HOTKEY.to_string())
}

#[tauri::command]
fn register_hotkey(app: AppHandle, hotkey: String) -> Result<(), String> {
    let new = parse_shortcut(&hotkey)?;
    let previous = stored_hotkey(&app);
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    if let Err(e) = gs.register(new) {
        // Keep the old binding working if the new one is rejected (e.g.
        // already bound by the system — Settings validation, spec §6.5).
        if let Ok(old) = parse_shortcut(&previous) {
            let _ = gs.register(old);
        }
        return Err(format!("Couldn't register \"{hotkey}\": {e}"));
    }
    Ok(())
}

// ---------- main ----------

fn main() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| match event.state() {
                    ShortcutState::Pressed => {
                        summon_overlay(app);
                        let _ = app.emit("jarvos://hotkey", "pressed");
                    }
                    ShortcutState::Released => {
                        let _ = app.emit("jarvos://hotkey", "released");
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
            show_overlay,
            hide_overlay,
            open_settings,
            register_hotkey
        ])
        .setup(|app| {
            let handle = app.handle().clone();

            // Tray presence — the daemon face of JarvOS (spec §4).
            let summon = MenuItem::with_id(app, "summon", "Summon JarvOS", true, None::<&str>)?;
            let settings = MenuItem::with_id(app, "settings", "Settings", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit JarvOS", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&summon, &settings, &quit])?;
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
                            eprintln!("{e}");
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
                        eprintln!("Global hotkey registration failed: {e}");
                    }
                }
                Err(e) => eprintln!("{e}"),
            }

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
