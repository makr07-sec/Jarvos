// Local on-device text-to-speech fallback: shells out to a bundled Piper CLI
// binary (github.com/OHF-Voice/piper1-gpl) when the webview has no offline
// system voice at all (frontend/src/audio/tts.ts's `hasOfflineVoice()` is
// false — see PRIVACY.md). Same sidecar pattern stt.rs uses for whisper.cpp:
// Rust only spawns a prebuilt binary, no Piper build dependency is added to
// this crate, and neither the binary nor the voice model is committed to the
// repo or shipped in the official installer (GPL-3.0, license-bearing —
// see src-tauri/resources/piper/README.md and docs/TTS.md). `tts_status`
// reports `available: false` when the binary/model aren't installed so
// tts.ts's composite `speak()` leaves spoken replies disabled (caption-only)
// instead of falling back further.

use crate::lang::{tr, trf};
use serde::Serialize;
use std::env;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::{AppHandle, Manager};

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const MODEL_ENV: &str = "JARVOS_PIPER_MODEL";
const BINARY_ENV: &str = "JARVOS_PIPER_BIN";
const RESOURCE_SUBDIR: &str = "piper";
const MODEL_FILENAME: &str = "voice.onnx";

#[derive(Serialize, Clone)]
pub struct TtsStatus {
    pub available: bool,
    /// Human label for Settings → About / diagnostics (docs/API.md).
    pub engine: String,
    pub detail: String,
}

fn sidecar_name() -> &'static str {
    if cfg!(windows) {
        "piper.exe"
    } else {
        "piper"
    }
}

fn resource_piper_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().resource_dir().ok().map(|d| d.join(RESOURCE_SUBDIR))
}

/// Mirrors stt.rs's `resolve_path`: plain inputs rather than reading the
/// process environment directly, so this stays unit-testable without
/// mutating global state.
fn resolve_path(env_override: Option<String>, resource_dir: Option<&Path>, filename: &str) -> Option<PathBuf> {
    if let Some(p) = env_override {
        let path = PathBuf::from(p);
        if path.is_file() {
            return Some(path);
        }
    }
    let dir = resource_dir?;
    let candidate = dir.join(filename);
    candidate.is_file().then_some(candidate)
}

fn find_binary(app: &AppHandle) -> Option<PathBuf> {
    resolve_path(env::var(BINARY_ENV).ok(), resource_piper_dir(app).as_deref(), sidecar_name())
}

/// Piper also needs a `<model>.onnx.json` config file next to the model —
/// checked for existence here (not just the `.onnx` itself) so `tts_status`
/// doesn't report available when the pair is incomplete.
fn find_model(app: &AppHandle) -> Option<PathBuf> {
    let model = resolve_path(env::var(MODEL_ENV).ok(), resource_piper_dir(app).as_deref(), MODEL_FILENAME)?;
    let config = PathBuf::from(format!("{}.json", model.to_string_lossy()));
    config.is_file().then_some(model)
}

fn status(app: &AppHandle) -> TtsStatus {
    let bin = find_binary(app);
    let model = find_model(app);
    if bin.is_some() && model.is_some() {
        return TtsStatus {
            available: true,
            engine: "Piper (on-device)".into(),
            detail: String::new(),
        };
    }
    let detail = match (bin.is_some(), model.is_some()) {
        (false, false) => tr("No local TTS fallback installed — see docs/TTS.md.", "Keine lokale Ersatzstimme installiert – lies docs/TTS.md."),
        (false, true) => tr("Local TTS fallback binary missing — see docs/TTS.md.", "Das Programm der Ersatzstimme fehlt – lies docs/TTS.md."),
        (true, false) => tr("Local TTS fallback voice model missing (or its .onnx.json is) — see docs/TTS.md.", "Das Stimmmodell der Ersatzstimme (oder seine .onnx.json) fehlt – lies docs/TTS.md."),
        (true, true) => unreachable!(),
    };
    TtsStatus {
        available: false,
        engine: "unavailable".into(),
        detail: detail.into(),
    }
}

#[tauri::command]
pub fn tts_status(app: AppHandle) -> TtsStatus {
    status(&app)
}

fn temp_wav_path() -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    env::temp_dir().join(format!("jarvos-tts-{}-{nanos}.wav", std::process::id()))
}

fn run_piper(bin: &Path, model: &Path, text: &str, wav_path: &Path) -> Result<(), String> {
    let mut cmd = Command::new(bin);
    cmd.arg("--model")
        .arg(model)
        .arg("--output_file")
        .arg(wav_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .spawn()
        .map_err(|e| trf!("Local TTS fallback failed to start: {e}", "Die lokale Ersatzstimme liess sich nicht starten: {e}"))?;
    child
        .stdin
        .take()
        .expect("piped stdin")
        .write_all(text.as_bytes())
        .map_err(|e| trf!("Couldn't send text to local TTS fallback: {e}", "Der Text kam nicht bei der Ersatzstimme an: {e}"))?;
    let output = child
        .wait_with_output()
        .map_err(|e| trf!("Local TTS fallback failed to run: {e}", "Die lokale Ersatzstimme ist abgebrochen: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(trf!("Local TTS fallback exited with an error: {}", "Die lokale Ersatzstimme endete mit einem Fehler: {}", stderr.trim()));
    }
    Ok(())
}

/// Synthesizes `text` with the bundled Piper voice and returns raw WAV bytes
/// for the webview to play from memory. The temp file Piper writes to is
/// read back and deleted immediately after — win or lose — so no spoken
/// reply audio survives on disk, matching stt_transcribe's guarantee and the
/// no-persisted-audio claim in PRIVACY.md.
#[tauri::command]
pub async fn tts_speak(app: AppHandle, text: String) -> Result<Vec<u8>, String> {
    let bin = find_binary(&app).ok_or_else(|| tr("Local TTS fallback isn't installed.", "Die lokale Ersatzstimme ist nicht installiert.").to_string())?;
    let model = find_model(&app).ok_or_else(|| tr("Local TTS fallback voice model isn't installed.", "Das Stimmmodell der Ersatzstimme ist nicht installiert.").to_string())?;
    let text = text.trim();
    if text.is_empty() {
        return Ok(Vec::new());
    }

    let wav_path = temp_wav_path();
    let result = run_piper(&bin, &model, text, &wav_path).and_then(|()| {
        fs::read(&wav_path).map_err(|e| trf!("Couldn't read synthesized audio: {e}", "Die erzeugte Sprachausgabe liess sich nicht lesen: {e}"))
    });
    let _ = fs::remove_file(&wav_path);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    fn temp_dir() -> PathBuf {
        static COUNTER: AtomicU32 = AtomicU32::new(0);
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("jarvos-tts-test-{}-{n}", std::process::id()));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn resolve_path_prefers_valid_env_override() {
        let dir = temp_dir();
        let override_path = dir.join("custom-bin");
        fs::write(&override_path, b"x").unwrap();
        let found = resolve_path(Some(override_path.to_string_lossy().to_string()), None, "irrelevant");
        assert_eq!(found, Some(override_path));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn resolve_path_falls_back_to_resource_dir_when_override_missing_file() {
        let dir = temp_dir();
        let candidate = dir.join("piper");
        fs::write(&candidate, b"x").unwrap();
        let bogus = dir.join("does-not-exist");
        let found = resolve_path(Some(bogus.to_string_lossy().to_string()), Some(&dir), "piper");
        assert_eq!(found, Some(candidate));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn resolve_path_none_when_nothing_present() {
        let dir = temp_dir();
        assert_eq!(resolve_path(None, Some(&dir), "missing"), None);
        assert_eq!(resolve_path(None, None, "missing"), None);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn find_model_requires_json_config_alongside_onnx() {
        let dir = temp_dir();
        let model = dir.join(MODEL_FILENAME);
        fs::write(&model, b"x").unwrap();
        // .onnx present without its .onnx.json config: not usable yet.
        assert_eq!(
            resolve_path(None, Some(&dir), MODEL_FILENAME).map(|p| {
                let config = PathBuf::from(format!("{}.json", p.to_string_lossy()));
                config.is_file()
            }),
            Some(false)
        );
        fs::write(dir.join(format!("{MODEL_FILENAME}.json")), b"{}").unwrap();
        assert_eq!(
            resolve_path(None, Some(&dir), MODEL_FILENAME).map(|p| {
                let config = PathBuf::from(format!("{}.json", p.to_string_lossy()));
                config.is_file()
            }),
            Some(true)
        );
        fs::remove_dir_all(&dir).ok();
    }
}
