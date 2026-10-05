// Local on-device speech-to-text: shells out to a bundled whisper.cpp CLI
// binary against a 16kHz mono PCM buffer captured in the webview (spec:
// "on-device speech-to-text" — closes the last network-egress gap in the
// voice path, since the webview's Web Speech recognizer's on-device-ness
// depends on the platform, not on JarvOS's code — see PRIVACY.md). Rust only
// spawns a prebuilt sidecar binary here, the same pattern os::run_script
// already uses for external processes — no whisper.cpp C/C++ build
// dependency is added to this crate. `stt_status` reports `available: false`
// when the binary/model aren't installed so frontend/src/audio/stt.ts falls
// back to the webview's Web Speech engine (or typed input) instead.
//
// The Windows installer ships both: desktop-release.yml runs
// scripts/fetch-speech-models.mjs before `tauri build`, which puts the pinned,
// SHA-256-verified whisper.cpp CLI and `BUNDLED_MODEL` into
// resources/whisper/, and tauri.conf.json's `resources` map carries them into
// `resource_dir()/whisper/`. Nothing is downloaded at runtime. See docs/STT.md.

use serde::Serialize;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::{AppHandle, Manager};

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const MODEL_ENV: &str = "JARVOS_WHISPER_MODEL";
const BINARY_ENV: &str = "JARVOS_WHISPER_BIN";
const RESOURCE_SUBDIR: &str = "whisper";
/// The model the release workflow bundles (scripts/fetch-speech-models.mjs).
/// Base-size English model, 5-bit quantized: base.en accuracy at less than
/// half its size — docs/STT.md has the comparison behind the choice.
const BUNDLED_MODEL: &str = "ggml-base.en-q5_1.bin";
/// The file name docs/STT.md told people to install by hand before the
/// installer bundled a model. Still honoured, after the bundled one.
const MANUAL_MODEL: &str = "ggml-base.en.bin";
/// Model files looked for in the resource dir, in order.
const MODEL_FILENAMES: &[&str] = &[BUNDLED_MODEL, MANUAL_MODEL];

#[derive(Serialize, Clone)]
pub struct SttStatus {
    pub available: bool,
    /// Human label for Settings → About / diagnostics (docs/API.md).
    pub engine: String,
    pub detail: String,
}

fn sidecar_name() -> &'static str {
    if cfg!(windows) {
        "whisper-cli.exe"
    } else {
        "whisper-cli"
    }
}

fn resource_whisper_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().resource_dir().ok().map(|d| d.join(RESOURCE_SUBDIR))
}

/// Lookup order: the env override when it names an existing file (an explicit
/// opt-in, e.g. a multilingual model — only honoured if the file is there),
/// then `resource_dir/<name>` for each of `filenames` in order: the file the
/// installer bundles first, then the name of a manual install.
///
/// `env_override`/`resource_dir` are plain inputs rather than read from the
/// process environment directly, so this stays unit-testable without
/// mutating global state — mirrors `storage.rs`'s `read_json`/`read_json_at`
/// split (real entry point vs. a pure, testable core).
fn resolve_path(env_override: Option<String>, resource_dir: Option<&Path>, filenames: &[&str]) -> Option<PathBuf> {
    if let Some(p) = env_override {
        let path = PathBuf::from(p);
        if path.is_file() {
            return Some(path);
        }
    }
    let dir = resource_dir?;
    filenames.iter().map(|name| dir.join(name)).find(|candidate| candidate.is_file())
}

fn find_binary(app: &AppHandle) -> Option<PathBuf> {
    resolve_path(env::var(BINARY_ENV).ok(), resource_whisper_dir(app).as_deref(), &[sidecar_name()])
}

fn find_model(app: &AppHandle) -> Option<PathBuf> {
    resolve_path(env::var(MODEL_ENV).ok(), resource_whisper_dir(app).as_deref(), MODEL_FILENAMES)
}

fn status(app: &AppHandle) -> SttStatus {
    let bin = find_binary(app);
    let model = find_model(app);
    if bin.is_some() && model.is_some() {
        return SttStatus {
            available: true,
            engine: "whisper.cpp (on-device)".into(),
            detail: String::new(),
        };
    }
    let detail = match (bin.is_some(), model.is_some()) {
        // The Windows installer bundles both, so on Windows this means a
        // damaged install; the macOS/Linux previews don't bundle them yet.
        (false, false) => "No local speech recognizer installed — reinstall JarvOS, or see docs/STT.md.",
        (false, true) => "Local speech recognizer binary missing — reinstall JarvOS, or see docs/STT.md.",
        (true, false) => "Local speech recognizer model missing — reinstall JarvOS, or see docs/STT.md.",
        (true, true) => unreachable!(),
    };
    SttStatus {
        available: false,
        engine: "unavailable".into(),
        detail: detail.into(),
    }
}

#[tauri::command]
pub fn stt_status(app: AppHandle) -> SttStatus {
    status(&app)
}

fn write_wav_pcm16_mono(path: &Path, pcm: &[u8], sample_rate: u32) -> Result<(), String> {
    let data_len = pcm.len() as u32;
    let byte_rate = sample_rate * 2;
    let mut buf = Vec::with_capacity(44 + pcm.len());
    buf.extend_from_slice(b"RIFF");
    buf.extend_from_slice(&(36 + data_len).to_le_bytes());
    buf.extend_from_slice(b"WAVE");
    buf.extend_from_slice(b"fmt ");
    buf.extend_from_slice(&16u32.to_le_bytes()); // fmt chunk size
    buf.extend_from_slice(&1u16.to_le_bytes()); // PCM
    buf.extend_from_slice(&1u16.to_le_bytes()); // mono
    buf.extend_from_slice(&sample_rate.to_le_bytes());
    buf.extend_from_slice(&byte_rate.to_le_bytes());
    buf.extend_from_slice(&2u16.to_le_bytes()); // block align
    buf.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    buf.extend_from_slice(b"data");
    buf.extend_from_slice(&data_len.to_le_bytes());
    buf.extend_from_slice(pcm);
    fs::write(path, buf).map_err(|e| format!("Couldn't write temp audio: {e}"))
}

/// whisper-cli's `-nt`/`--no-timestamps` output is plain transcript text,
/// one segment per line; blank lines are model/init logging that leaked
/// through despite `-np`/`--no-prints`.
fn parse_transcript(stdout: &str) -> String {
    stdout
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn temp_wav_path() -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    env::temp_dir().join(format!("jarvos-stt-{}-{nanos}.wav", std::process::id()))
}

fn run_whisper_cli(bin: &Path, model: &Path, wav_path: &Path, lang: &str) -> Result<String, String> {
    let lang = lang.trim();
    let lang_arg = if lang.is_empty() { "auto" } else { lang };
    let mut cmd = Command::new(bin);
    cmd.arg("-m")
        .arg(model)
        .arg("-f")
        .arg(wav_path)
        .arg("-l")
        .arg(lang_arg)
        .arg("-nt")
        .arg("-np");
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd
        .output()
        .map_err(|e| format!("Local speech recognizer failed to start: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "Local speech recognizer exited with an error: {}",
            stderr.trim()
        ));
    }
    Ok(parse_transcript(&String::from_utf8_lossy(&output.stdout)))
}

/// `pcm` is little-endian 16-bit mono samples already resampled to
/// `sample_rate` in the webview (frontend/src/audio/stt.ts) — Rust only
/// wraps it in a WAV header, runs the sidecar, and deletes the temp file
/// immediately after, win or lose, so no utterance audio survives a
/// transcription (spec §11: no persisted transcript/history).
#[tauri::command]
pub async fn stt_transcribe(app: AppHandle, pcm: Vec<u8>, sample_rate: u32, lang: String) -> Result<String, String> {
    let bin = find_binary(&app).ok_or_else(|| "Local speech recognizer isn't installed.".to_string())?;
    let model = find_model(&app).ok_or_else(|| "Local speech recognizer model isn't installed.".to_string())?;
    if pcm.is_empty() {
        return Ok(String::new());
    }

    let wav_path = temp_wav_path();
    write_wav_pcm16_mono(&wav_path, &pcm, sample_rate)?;
    // NB: blocks this async command's worker thread for the duration of
    // transcription (a few seconds on CPU for a short utterance). Acceptable
    // for a single-user desktop app whose voice pipeline is inherently
    // one-interaction-at-a-time; revisit (e.g. tokio::process) if that changes.
    let result = run_whisper_cli(&bin, &model, &wav_path, &lang);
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
        let dir = std::env::temp_dir().join(format!("jarvos-stt-test-{}-{n}", std::process::id()));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn resolve_path_prefers_valid_env_override() {
        let dir = temp_dir();
        let override_path = dir.join("custom-bin");
        fs::write(&override_path, b"x").unwrap();
        let found = resolve_path(Some(override_path.to_string_lossy().to_string()), None, &["irrelevant"]);
        assert_eq!(found, Some(override_path));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn resolve_path_falls_back_to_resource_dir_when_override_missing_file() {
        let dir = temp_dir();
        let candidate = dir.join("whisper-cli");
        fs::write(&candidate, b"x").unwrap();
        let bogus = dir.join("does-not-exist");
        let found = resolve_path(Some(bogus.to_string_lossy().to_string()), Some(&dir), &["whisper-cli"]);
        assert_eq!(found, Some(candidate));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn resolve_path_none_when_nothing_present() {
        let dir = temp_dir();
        assert_eq!(resolve_path(None, Some(&dir), &["missing"]), None);
        assert_eq!(resolve_path(None, None, &["missing"]), None);
        assert_eq!(resolve_path(None, Some(&dir), MODEL_FILENAMES), None);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn resolve_path_prefers_the_bundled_model_over_a_manual_install() {
        let dir = temp_dir();
        let manual = dir.join(MANUAL_MODEL);
        fs::write(&manual, b"x").unwrap();
        assert_eq!(resolve_path(None, Some(&dir), MODEL_FILENAMES), Some(manual.clone()));

        let bundled = dir.join(BUNDLED_MODEL);
        fs::write(&bundled, b"x").unwrap();
        assert_eq!(resolve_path(None, Some(&dir), MODEL_FILENAMES), Some(bundled));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn resolve_path_env_override_beats_the_bundled_model() {
        let dir = temp_dir();
        fs::write(dir.join(BUNDLED_MODEL), b"x").unwrap();
        let custom = dir.join("ggml-small.bin");
        fs::write(&custom, b"x").unwrap();
        let found = resolve_path(Some(custom.to_string_lossy().to_string()), Some(&dir), MODEL_FILENAMES);
        assert_eq!(found, Some(custom));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn write_wav_pcm16_mono_header_is_well_formed() {
        let dir = temp_dir();
        let path = dir.join("out.wav");
        let pcm: [u8; 6] = [1, 0, 2, 0, 3, 0]; // three little-endian i16 samples
        write_wav_pcm16_mono(&path, &pcm, 16000).unwrap();
        let bytes = fs::read(&path).unwrap();
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WAVE");
        assert_eq!(&bytes[12..16], b"fmt ");
        assert_eq!(u16::from_le_bytes([bytes[22], bytes[23]]), 1); // mono
        assert_eq!(u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]), 16000);
        assert_eq!(&bytes[36..40], b"data");
        assert_eq!(u32::from_le_bytes([bytes[40], bytes[41], bytes[42], bytes[43]]), pcm.len() as u32);
        assert_eq!(&bytes[44..], &pcm[..]);
        fs::remove_dir_all(&dir).ok();
    }

    /// Runs the real whisper.cpp CLI and model from resources/whisper/ exactly
    /// the way `stt_transcribe` does. Needs the fetched files (Windows), so CI
    /// skips it:
    ///
    ///   node scripts/fetch-speech-models.mjs
    ///   JARVOS_STT_TEST_WAV=clip.wav JARVOS_STT_TEST_EXPECT="open notepad" \
    ///     cargo test bundled_whisper -- --ignored --nocapture
    ///
    /// JARVOS_STT_TEST_EXPECT is optional; it's compared case- and
    /// punctuation-insensitively.
    #[test]
    #[ignore = "needs the fetched whisper.cpp CLI and model"]
    fn bundled_whisper_transcribes_a_recording() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources").join(RESOURCE_SUBDIR);
        let bin = resolve_path(None, Some(&dir), &[sidecar_name()]).expect("whisper-cli fetched");
        let model = resolve_path(None, Some(&dir), MODEL_FILENAMES).expect("model fetched");
        assert!(model.ends_with(BUNDLED_MODEL), "picked {}", model.display());
        let wav = PathBuf::from(env::var("JARVOS_STT_TEST_WAV").expect("set JARVOS_STT_TEST_WAV"));
        let text = run_whisper_cli(&bin, &model, &wav, "en").expect("whisper-cli transcribes");
        eprintln!("transcript: {text:?}");
        if let Ok(expected) = env::var("JARVOS_STT_TEST_EXPECT") {
            let norm = |s: &str| {
                s.to_lowercase()
                    .chars()
                    .map(|c| if c.is_alphanumeric() { c } else { ' ' })
                    .collect::<String>()
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
            };
            assert_eq!(norm(&text), norm(&expected));
        }
    }

    #[test]
    fn parse_transcript_joins_nonempty_trimmed_lines() {
        assert_eq!(parse_transcript("  hello \n\nworld  \n"), "hello world");
        assert_eq!(parse_transcript(""), "");
        assert_eq!(parse_transcript("\n \n"), "");
    }
}
