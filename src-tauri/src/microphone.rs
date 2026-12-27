// The question for the microphone, asked by JarvOS itself. Without this,
// Windows' web view asks on its own, in the language of Edge and in the name
// of "http://tauri.localhost", an address nobody knows. The web view keeps a
// yes, so this is asked once per computer.

use crate::lang::tr;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::async_runtime::{spawn_blocking, Mutex};
use tauri::{State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

#[derive(Default)]
pub struct MicrophoneState {
    allowed: AtomicBool,
    /// The answer in this run. Held during the question, so windows that ask
    /// at the same time share one answer.
    answer: Mutex<Option<bool>>,
}

/// May JarvOS use the microphone? `again`: the user just asked for it, so an
/// earlier no doesn't count.
#[tauri::command]
pub async fn microphone_allow(window: WebviewWindow, state: State<'_, MicrophoneState>, again: bool) -> Result<bool, String> {
    if !cfg!(windows) {
        return Ok(true); // macOS asks by itself, in the name of JarvOS.
    }
    let mut answer = state.answer.lock().await;
    if let Some(known) = *answer {
        if known || !again {
            return Ok(known);
        }
    }
    let text = tr(
        "JarvOS would like to use your microphone, so that it can hear you. The sound stays on this computer.",
        "JarvOS möchte dein Mikrofon benutzen, damit es dich hören kann. Der Ton bleibt auf diesem Computer.",
    );
    let buttons = MessageDialogButtons::OkCancelCustom(tr("Allow", "Erlauben").into(), tr("Don't allow", "Ablehnen").into());
    let mut question = window.dialog().message(text).title("JarvOS").buttons(buttons);
    // The orb lies on top of everything; its question has to lie on the orb.
    if window.is_visible().unwrap_or(false) {
        question = question.parent(&window);
    }
    let yes = spawn_blocking(move || question.blocking_show()).await.map_err(|e| e.to_string())?;
    *answer = Some(yes);
    state.allowed.store(yes, Ordering::SeqCst);
    Ok(yes)
}

/// What the web view gets to hear when a page wants something.
#[cfg(windows)]
pub fn permission(webview: tauri::Webview, kind: tauri::webview::PermissionKind) -> tauri::webview::PermissionResponse {
    use tauri::webview::{PermissionKind, PermissionResponse};
    use tauri::Manager;
    let allowed = webview.state::<MicrophoneState>().allowed.load(Ordering::SeqCst);
    match kind {
        PermissionKind::Microphone if allowed => PermissionResponse::Allow,
        _ => PermissionResponse::Default,
    }
}
