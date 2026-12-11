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

use crate::lang::{tr, trf};
use serde::Serialize;
use serde_json::Value;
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
/// The English model the release workflow bundles
/// (scripts/fetch-speech-models.mjs). Base-size, 5-bit quantized: base.en
/// accuracy at less than half its size — docs/STT.md has the comparison.
const BUNDLED_MODEL: &str = "ggml-base.en-q5_1.bin";
/// The multilingual model bundled next to it, for German and for English +
/// German detected per command. docs/STT.md has the measurement behind base:
/// small is clearly more accurate in German but about three times slower.
const MULTILINGUAL_MODEL: &str = "ggml-base-q5_1.bin";
/// Not bundled: put it into the same folder by hand for better German at the
/// cost of speed (docs/STT.md); it then wins over the bundled one.
const ACCURATE_MULTILINGUAL_MODEL: &str = "ggml-small-q5_1.bin";
/// The file name docs/STT.md told people to install by hand before the
/// installer bundled a model. Still honoured, after the bundled one.
const MANUAL_MODEL: &str = "ggml-base.en.bin";
/// Model files for English, in order: the English model is the most accurate
/// there; the multilingual one also works.
const MODEL_FILENAMES: &[&str] = &[BUNDLED_MODEL, MANUAL_MODEL, MULTILINGUAL_MODEL];
/// Model files for every other language and for "auto": multilingual only.
const MULTILINGUAL_FILENAMES: &[&str] = &[ACCURATE_MULTILINGUAL_MODEL, MULTILINGUAL_MODEL];
/// The languages "auto" chooses between. Anything else whisper thinks it
/// heard (a short Swiss German command can read as Dutch or Afrikaans) is
/// transcribed again as `AUTO_FALLBACK`.
const AUTO_LANGUAGES: &[&str] = &["en", "de"];
const AUTO_FALLBACK: &str = "de";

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

/// The Linux bundle's whisper-cli is built for x86-64 with AVX2, FMA and F16C
/// (scripts/fetch-speech-models.mjs). On a processor without them it would
/// crash on every command, so there the bundled one counts as missing and
/// JarvOS takes typed commands. Windows picks a CPU variant at runtime, and
/// every Apple Silicon Mac runs the macOS build.
fn cpu_runs_bundled_cli() -> bool {
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        std::arch::is_x86_feature_detected!("avx2")
            && std::arch::is_x86_feature_detected!("fma")
            && std::arch::is_x86_feature_detected!("f16c")
            && std::arch::is_x86_feature_detected!("bmi2")
    }
    #[cfg(not(all(target_os = "linux", target_arch = "x86_64")))]
    {
        true
    }
}

fn find_binary(app: &AppHandle) -> Option<PathBuf> {
    // A CLI named in JARVOS_WHISPER_BIN is the user's own and always counts.
    let bundled = if cpu_runs_bundled_cli() { resource_whisper_dir(app) } else { None };
    resolve_path(env::var(BINARY_ENV).ok(), bundled.as_deref(), &[sidecar_name()])
}

/// The model for `lang` ("en", "de", "auto", ...): an English-only model can
/// only do English.
fn find_model(app: &AppHandle, lang: &str) -> Option<PathBuf> {
    let names = if is_english(lang) { MODEL_FILENAMES } else { MULTILINGUAL_FILENAMES };
    resolve_path(env::var(MODEL_ENV).ok(), resource_whisper_dir(app).as_deref(), names)
}

fn is_english(lang: &str) -> bool {
    let lang = lang.trim();
    lang.is_empty() || lang.eq_ignore_ascii_case("en") || lang.to_ascii_lowercase().starts_with("en-")
}

/// whisper.cpp's code for a setting: "de-CH" → "de", "" → "en".
fn whisper_lang(lang: &str) -> String {
    let lang = lang.trim().to_ascii_lowercase();
    if lang.is_empty() {
        return "en".into();
    }
    lang.split(['-', '_']).next().unwrap_or("en").to_string()
}

fn status(app: &AppHandle) -> SttStatus {
    let bin = find_binary(app);
    let model = find_model(app, "en").or_else(|| find_model(app, "auto"));
    if bin.is_some() && model.is_some() {
        return SttStatus {
            available: true,
            engine: "whisper.cpp (on-device)".into(),
            detail: String::new(),
        };
    }
    let detail = match (bin.is_some(), model.is_some()) {
        (false, _) if !cpu_runs_bundled_cli() => {
            tr("This processor lacks AVX2, which the bundled speech recognizer needs — type your commands, or see docs/STT.md.", "Diesem Prozessor fehlt AVX2, das die mitgelieferte Spracherkennung braucht – tippe deine Befehle oder lies docs/STT.md.")
        }
        // Every installer bundles both, so this means a damaged install (or a
        // preview whose engine build failed on the release runner).
        (false, false) => tr("No local speech recognizer installed — reinstall JarvOS, or see docs/STT.md.", "Keine lokale Spracherkennung installiert – installiere JarvOS neu oder lies docs/STT.md."),
        (false, true) => tr("Local speech recognizer binary missing — reinstall JarvOS, or see docs/STT.md.", "Das Programm der Spracherkennung fehlt – installiere JarvOS neu oder lies docs/STT.md."),
        (true, false) => tr("Local speech recognizer model missing — reinstall JarvOS, or see docs/STT.md.", "Das Modell der Spracherkennung fehlt – installiere JarvOS neu oder lies docs/STT.md."),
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
    fs::write(path, buf).map_err(|e| trf!("Couldn't write temp audio: {e}", "Die Tondatei liess sich nicht zwischenspeichern: {e}"))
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

/// What `stt_transcribe` returns: the text and the language it was heard in.
#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct Transcript {
    pub text: String,
    /// "de", "en", ...: what whisper detected, or the language it was told.
    pub language: Option<String>,
}

/// whisper-cli's `-oj` file: the segments' text and the detected language.
fn parse_json_transcript(json: &str) -> Option<Transcript> {
    let v: Value = serde_json::from_str(json).ok()?;
    let text = v
        .get("transcription")?
        .as_array()?
        .iter()
        .filter_map(|seg| seg.get("text").and_then(Value::as_str))
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let language = v
        .pointer("/result/language")
        .and_then(Value::as_str)
        .map(str::to_string);
    Some(Transcript { text, language })
}

fn temp_wav_path() -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    env::temp_dir().join(format!("jarvos-stt-{}-{nanos}.wav", std::process::id()))
}

/// One whisper-cli run with `-l lang_arg` ("auto" lets it detect). The JSON
/// file it writes next to the audio carries the detected language; it is
/// deleted right after, like the audio.
fn run_whisper_cli(bin: &Path, model: &Path, wav_path: &Path, lang_arg: &str) -> Result<Transcript, String> {
    let prefix = wav_path.with_extension("");
    let json_path = prefix.with_extension("json");
    let mut cmd = Command::new(bin);
    cmd.arg("-m")
        .arg(model)
        .arg("-f")
        .arg(wav_path)
        .arg("-l")
        .arg(lang_arg)
        .arg("-nt")
        .arg("-np")
        .arg("-oj")
        .arg("-of")
        .arg(&prefix);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd.output();
    let json = fs::read_to_string(&json_path).ok();
    let _ = fs::remove_file(&json_path);
    let output = output.map_err(|e| trf!("Local speech recognizer failed to start: {e}", "Die lokale Spracherkennung liess sich nicht starten: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(trf!(
            "Local speech recognizer exited with an error: {}", "Die lokale Spracherkennung endete mit einem Fehler: {}",
            stderr.trim()
        ));
    }
    let told = (lang_arg != "auto").then(|| lang_arg.to_string());
    Ok(match json.as_deref().and_then(parse_json_transcript) {
        Some(mut t) => {
            if t.language.is_none() {
                t.language = told;
            }
            t
        }
        // An older CLI without -oj: the plain text, and the language it was told.
        None => Transcript {
            text: parse_transcript(&String::from_utf8_lossy(&output.stdout)),
            language: told,
        },
    })
}

/// "auto" with a multilingual model: detect, and transcribe again in
/// `AUTO_FALLBACK` when the detected language is neither English nor German.
fn transcribe(bin: &Path, model: &Path, wav_path: &Path, lang: &str) -> Result<Transcript, String> {
    if lang.trim() != "auto" {
        return run_whisper_cli(bin, model, wav_path, &whisper_lang(lang));
    }
    let first = run_whisper_cli(bin, model, wav_path, "auto")?;
    if needs_fallback(&first) {
        run_whisper_cli(bin, model, wav_path, AUTO_FALLBACK)
    } else {
        Ok(first)
    }
}

/// Only a language whisper reported that is neither English nor German; no
/// reported language (an older CLI, an unreadable JSON file) keeps the text.
fn needs_fallback(first: &Transcript) -> bool {
    !first.text.is_empty()
        && first
            .language
            .as_deref()
            .is_some_and(|l| !AUTO_LANGUAGES.contains(&l))
}

/// `pcm` is little-endian 16-bit mono samples already resampled to
/// `sample_rate` in the webview (frontend/src/audio/stt.ts) — Rust only
/// wraps it in a WAV header, runs the sidecar, and deletes the temp file
/// immediately after, win or lose, so no utterance audio survives a
/// transcription (spec §11: no persisted transcript/history).
#[tauri::command]
pub async fn stt_transcribe(app: AppHandle, pcm: Vec<u8>, sample_rate: u32, lang: String) -> Result<Transcript, String> {
    let bin = find_binary(&app).ok_or_else(|| tr("Local speech recognizer isn't installed.", "Die lokale Spracherkennung ist nicht installiert.").to_string())?;
    // Without the multilingual model (an older install) everything is English.
    let (model, lang) = match find_model(&app, &lang) {
        Some(m) => (m, lang),
        None => (
            find_model(&app, "en").ok_or_else(|| tr("Local speech recognizer model isn't installed.", "Das Modell der Spracherkennung ist nicht installiert.").to_string())?,
            "en".to_string(),
        ),
    };
    if pcm.is_empty() {
        return Ok(Transcript { text: String::new(), language: None });
    }

    let wav_path = temp_wav_path();
    write_wav_pcm16_mono(&wav_path, &pcm, sample_rate)?;
    // NB: blocks this async command's worker thread for the duration of
    // transcription (a few seconds on CPU for a short utterance). Acceptable
    // for a single-user desktop app whose voice pipeline is inherently
    // one-interaction-at-a-time; revisit (e.g. tokio::process) if that changes.
    let result = transcribe(&bin, &model, &wav_path, &lang);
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
    fn english_prefers_the_english_model_other_languages_need_the_multilingual_one() {
        let dir = temp_dir();
        fs::write(dir.join(BUNDLED_MODEL), b"x").unwrap();
        assert_eq!(resolve_path(None, Some(&dir), MULTILINGUAL_FILENAMES), None);
        let multi = dir.join(MULTILINGUAL_MODEL);
        fs::write(&multi, b"x").unwrap();
        assert_eq!(resolve_path(None, Some(&dir), MODEL_FILENAMES), Some(dir.join(BUNDLED_MODEL)));
        assert_eq!(resolve_path(None, Some(&dir), MULTILINGUAL_FILENAMES), Some(multi));
        // A small model put there by hand wins for German.
        let small = dir.join(ACCURATE_MULTILINGUAL_MODEL);
        fs::write(&small, b"x").unwrap();
        assert_eq!(resolve_path(None, Some(&dir), MULTILINGUAL_FILENAMES), Some(small));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn language_codes_for_whisper() {
        assert!(is_english("en") && is_english("EN-gb") && is_english(""));
        assert!(!is_english("de") && !is_english("auto"));
        assert_eq!(whisper_lang("de-CH"), "de");
        assert_eq!(whisper_lang(" FR "), "fr");
        assert_eq!(whisper_lang(""), "en");
    }

    #[test]
    fn auto_falls_back_only_for_a_reported_other_language() {
        let t = |text: &str, lang: Option<&str>| Transcript { text: text.into(), language: lang.map(String::from) };
        assert!(needs_fallback(&t("Öffne mal de Editor", Some("nl"))));
        assert!(!needs_fallback(&t("open notepad", Some("en"))));
        assert!(!needs_fallback(&t("öffne den Editor", Some("de"))));
        assert!(!needs_fallback(&t("open notepad", None)));
        assert!(!needs_fallback(&t("", Some("nl"))));
    }

    #[test]
    fn json_transcript_carries_the_detected_language() {
        let json = r#"{"result":{"language":"de"},"transcription":[{"text":" Öffne den Editor."},{"text":"  "},{"text":" Bitte."}]}"#;
        assert_eq!(
            parse_json_transcript(json),
            Some(Transcript { text: "Öffne den Editor. Bitte.".into(), language: Some("de".into()) })
        );
        let no_lang = r#"{"transcription":[]}"#;
        assert_eq!(parse_json_transcript(no_lang), Some(Transcript { text: String::new(), language: None }));
        assert_eq!(parse_json_transcript("not json"), None);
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
        let text = run_whisper_cli(&bin, &model, &wav, "en").expect("whisper-cli transcribes").text;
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
