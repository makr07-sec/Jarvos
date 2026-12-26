// On-device wake-word engine (closes the other half of the §13 voice-pipeline
// gap `stt.rs` already closed for STT). Pipeline mirrors openWakeWord: raw
// 16kHz mic audio -> melspectrogram.onnx -> embedding_model.onnx (76-frame
// sliding window, stride 8) -> a per-phrase classifier.onnx (last 16
// embeddings) -> a 0..1 score. All three are ONNX models run locally via
// `ort`; audio comes from `cpal`'s default input device. Nothing here ever
// leaves the machine.
//
// openWakeWord ships one trained acoustic model per phrase — there's no
// phrase-independent recognizer to hand an arbitrary string to. SUPPORTED_PHRASES
// is therefore the complete set JarvOS can detect; `check_phrase` lets
// Settings surface that limitation instead of silently failing (spec §12's
// open question on custom-phrase support, resolved: no).
//
// Model weights aren't committed to the repo (license-bearing binary assets),
// but every installer ships them: desktop-release.yml runs
// scripts/fetch-speech-models.mjs before `tauri build`, which puts the pinned,
// SHA-256-verified openWakeWord v0.5.1 models into resources/wakeword/, and
// tauri.conf.json carries them into `resource_dir()/wakeword/`. Lookup: the
// `JARVOS_WAKEWORD_DIR` env override, then that bundled dir — the first one
// holding all three files a phrase needs wins. See docs/WAKEWORD.md.
// `wakeword_start` fails with an actionable error when none does.

use crate::lang::{tr, trf};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use ort::environment::Environment;
use ort::inputs;
use ort::session::{builder::GraphOptimizationLevel, Session};
use ort::value::TensorRef;
use serde::Serialize;
use std::collections::VecDeque;
use std::env;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

const SAMPLE_RATE: u32 = 16_000;
const CHUNK_SAMPLES: usize = 1280; // 80ms @ 16kHz — openWakeWord's native step
const MEL_BINS: usize = 32;
const MEL_WINDOW: usize = 76; // mel frames per embedding window
/// Samples of the previous chunk prepended to each melspectrogram call — three
/// 10ms hops, exactly what openWakeWord's streaming feature extractor carries
/// over. With them an 80ms chunk yields 8 mel frames (without them only 5: the
/// model's 25ms window can't start before the chunk does), so the mel time
/// series stays continuous at the frame rate the classifiers were trained on.
const MEL_CONTEXT_SAMPLES: usize = 480;
const EMBED_DIM: usize = 96;
const EMBED_WINDOW: usize = 16; // embeddings stacked per classifier call
const DETECTION_THRESHOLD: f32 = 0.5;
const COOLDOWN: Duration = Duration::from_millis(1500);

const DIR_ENV: &str = "JARVOS_WAKEWORD_DIR";
const RESOURCE_SUBDIR: &str = "wakeword";
const MEL_FILENAME: &str = "melspectrogram.onnx";
const EMBED_FILENAME: &str = "embedding_model.onnx";

/// phrase (normalized) -> classifier model file stem. This *is* the full
/// catalog of phrases the engine can recognize — openWakeWord has one trained
/// model per phrase, not a phrase-independent recognizer.
const SUPPORTED_PHRASES: &[(&str, &str)] = &[
    ("jarvis", "hey_jarvis_v0.1"),
    ("hey jarvis", "hey_jarvis_v0.1"),
    ("alexa", "alexa_v0.1"),
    ("hey mycroft", "hey_mycroft_v0.1"),
    ("hey rhasspy", "hey_rhasspy_v0.1"),
];

fn normalize_phrase(phrase: &str) -> String {
    phrase.trim().to_lowercase()
}

fn model_stem_for(phrase: &str) -> Option<&'static str> {
    let needle = normalize_phrase(phrase);
    SUPPORTED_PHRASES.iter().find(|(p, _)| *p == needle).map(|(_, stem)| *stem)
}

fn resource_wakeword_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().resource_dir().ok().map(|d| d.join(RESOURCE_SUBDIR))
}

/// Directories that may hold the models, in lookup order: the env override (an
/// explicit opt-in, used only when it is a directory), then the installer's
/// bundled `resource_dir()/wakeword/`.
///
/// `env_override`/`resource_dir` are plain inputs rather than read from the
/// process environment directly, so this stays unit-testable without
/// mutating global state — mirrors `stt.rs`'s `resolve_path`.
fn candidate_dirs(env_override: Option<String>, resource_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(p) = env_override {
        let path = PathBuf::from(p);
        if path.is_dir() {
            dirs.push(path);
        }
    }
    if let Some(dir) = resource_dir.filter(|d| d.is_dir()) {
        dirs.push(dir.to_path_buf());
    }
    dirs
}

fn model_dirs(app: &AppHandle) -> Vec<PathBuf> {
    candidate_dirs(env::var(DIR_ENV).ok(), resource_wakeword_dir(app).as_deref())
}

/// The three model files one phrase needs.
struct PhraseModels {
    mel: PathBuf,
    embed: PathBuf,
    classifier: PathBuf,
}

impl PhraseModels {
    fn in_dir(dir: &Path, stem: &str) -> Self {
        Self {
            mel: dir.join(MEL_FILENAME),
            embed: dir.join(EMBED_FILENAME),
            classifier: dir.join(format!("{stem}.onnx")),
        }
    }

    fn files(&self) -> [&PathBuf; 3] {
        [&self.mel, &self.embed, &self.classifier]
    }
}

/// The first of `dirs` holding all three files `stem` needs. A dir with only
/// some of them (say, an override holding one custom classifier) doesn't
/// shadow a complete set further down the list.
fn find_phrase_models(dirs: &[PathBuf], stem: &str) -> Option<PhraseModels> {
    dirs.iter()
        .map(|d| PhraseModels::in_dir(d, stem))
        .find(|m| m.files().iter().all(|p| p.is_file()))
}

#[derive(Serialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PhraseStatus {
    pub supported: bool,
    pub model_installed: bool,
    pub candidates: Vec<String>,
}

fn candidates() -> Vec<String> {
    SUPPORTED_PHRASES.iter().map(|(p, _)| p.to_string()).collect()
}

fn phrase_status(dirs: &[PathBuf], phrase: &str) -> PhraseStatus {
    let stem = model_stem_for(phrase);
    let model_installed = stem.and_then(|s| find_phrase_models(dirs, s)).is_some();
    PhraseStatus { supported: stem.is_some(), model_installed, candidates: candidates() }
}

/// Static (no audio/model loading) — safe to call on every Settings keystroke.
#[tauri::command]
pub fn wakeword_check_phrase(app: AppHandle, phrase: String) -> PhraseStatus {
    phrase_status(&model_dirs(&app), &phrase)
}

// ---------- session lifecycle ----------

#[derive(Default)]
pub struct WakewordState(Mutex<Option<Sender<()>>>);

fn stop_locked(state: &WakewordState) {
    if let Some(tx) = state.0.lock().unwrap().take() {
        let _ = tx.send(());
    }
}

#[tauri::command]
pub fn wakeword_stop(state: tauri::State<WakewordState>) {
    stop_locked(&state);
}

#[tauri::command]
pub fn wakeword_start(app: AppHandle, state: tauri::State<WakewordState>, phrase: String) -> Result<(), String> {
    stop_locked(&state);

    let stem = model_stem_for(&phrase).ok_or_else(|| {
        trf!("\"{phrase}\" isn't a wake phrase this on-device engine supports.", "„{phrase}“ ist kein Weckwort, das die Erkennung auf dem Gerät kennt.")
    })?;
    let dirs = model_dirs(&app);
    let models = find_phrase_models(&dirs, stem).ok_or_else(|| missing_models_error(&dirs, stem))?;

    let (tx, rx) = std::sync::mpsc::channel::<()>();
    *state.0.lock().unwrap() = Some(tx);

    std::thread::spawn(move || {
        if let Err(e) = run_capture(&app, models, rx) {
            eprintln!("wake word engine stopped: {e}");
        }
    });
    Ok(())
}

/// Every installer bundles the models, so a missing file means a damaged
/// install or an override pointing somewhere incomplete.
fn missing_models_error(dirs: &[PathBuf], stem: &str) -> String {
    let missing = dirs.first().and_then(|d| {
        PhraseModels::in_dir(d, stem)
            .files()
            .into_iter()
            .find(|p| !p.is_file())
            .and_then(|p| p.file_name())
            .map(|n| n.to_string_lossy().into_owned())
    });
    match missing {
        Some(name) => trf!("Wake word model \"{name}\" isn't installed — reinstall JarvOS, or see docs/WAKEWORD.md.", "Das Weckwort-Modell „{name}“ ist nicht installiert – installiere JarvOS neu oder lies docs/WAKEWORD.md."),
        None => tr("No local wake word models installed — reinstall JarvOS, or see docs/WAKEWORD.md.", "Keine lokalen Weckwort-Modelle installiert – installiere JarvOS neu oder lies docs/WAKEWORD.md.").to_string(),
    }
}

// ---------- capture + inference thread ----------

/// ort allows one environment per process, even after the first was dropped, and
/// the capture thread starts again after every command.
static ORT_ENV: Mutex<Option<Environment>> = Mutex::new(None);

pub(crate) fn ort_env() -> Result<Environment, String> {
    let mut slot = ORT_ENV.lock().map_err(|e| e.to_string())?;
    if let Some(env) = slot.as_ref() {
        return Ok(env.clone());
    }
    let env = ort::init().build().map_err(|e| e.to_string())?;
    *slot = Some(env.clone());
    Ok(env)
}

fn load_session(env: &Environment, path: &Path) -> Result<Session, String> {
    Session::builder(env)
        .map_err(|e| e.to_string())?
        .with_optimization_level(GraphOptimizationLevel::Level1)
        .map_err(|e| e.to_string())?
        .with_intra_threads(1)
        .map_err(|e| e.to_string())?
        .commit_from_file(path)
        .map_err(|e| trf!("Couldn't load {}: {e}", "{} liess sich nicht laden: {e}", path.display()))
}

fn run_capture(app: &AppHandle, models: PhraseModels, stop_rx: Receiver<()>) -> Result<(), String> {
    let env = ort_env()?;
    let mel_session = load_session(&env, &models.mel)?;
    let embed_session = load_session(&env, &models.embed)?;
    let cls_session = load_session(&env, &models.classifier)?;

    let host = cpal::default_host();
    let device = host.default_input_device().ok_or(tr("No input device available.", "Kein Eingabegerät vorhanden."))?;
    let supported = device
        .default_input_config()
        .map_err(|e| trf!("No default input config: {e}", "Keine Standard-Aufnahmeeinstellung: {e}"))?;
    let source_rate = supported.sample_rate();
    let channels = supported.channels() as usize;
    let sample_format = supported.sample_format();
    let stream_config: cpal::StreamConfig = supported.config();

    let (audio_tx, audio_rx) = std::sync::mpsc::channel::<Vec<f32>>();
    let stream = build_stream(&device, stream_config, sample_format, channels, audio_tx)?;
    stream.play().map_err(|e| trf!("Couldn't start audio stream: {e}", "Die Aufnahme liess sich nicht starten: {e}"))?;

    let mut pipeline = Pipeline::new(mel_session, embed_session, cls_session);
    let mut resampler = LinearResampler::new(source_rate, SAMPLE_RATE);
    let mut pending: Vec<f32> = Vec::with_capacity(CHUNK_SAMPLES * 2);
    let mut cooldown_until: Option<Instant> = None;

    loop {
        match stop_rx.recv_timeout(Duration::from_millis(100)) {
            Ok(()) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
        }
        while let Ok(mono) = audio_rx.try_recv() {
            resampler.push_resampled(&mono, &mut pending);
            while pending.len() >= CHUNK_SAMPLES {
                let chunk: Vec<f32> = pending.drain(..CHUNK_SAMPLES).collect();
                match pipeline.feed(&chunk) {
                    Ok(Some(score)) => {
                        let now = Instant::now();
                        let armed = cooldown_until.map(|t| now >= t).unwrap_or(true);
                        if score > DETECTION_THRESHOLD && armed {
                            cooldown_until = Some(now + COOLDOWN);
                            let _ = app.emit("jarvos://wake-detected", ());
                        }
                    }
                    Ok(None) => {}
                    Err(e) => eprintln!("wake word inference error: {e}"),
                }
            }
        }
    }

    drop(stream);
    Ok(())
}

fn build_stream(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    sample_format: cpal::SampleFormat,
    channels: usize,
    tx: Sender<Vec<f32>>,
) -> Result<cpal::Stream, String> {
    let stream = match sample_format {
        cpal::SampleFormat::F32 => device.build_input_stream(
            config,
            move |data: &[f32], _: &cpal::InputCallbackInfo| {
                let _ = tx.send(downmix_f32(data, channels));
            },
            |e| eprintln!("wake word audio stream error: {e}"),
            None,
        ),
        cpal::SampleFormat::I16 => device.build_input_stream(
            config,
            move |data: &[i16], _: &cpal::InputCallbackInfo| {
                let _ = tx.send(downmix_i16(data, channels));
            },
            |e| eprintln!("wake word audio stream error: {e}"),
            None,
        ),
        cpal::SampleFormat::U16 => device.build_input_stream(
            config,
            move |data: &[u16], _: &cpal::InputCallbackInfo| {
                let _ = tx.send(downmix_u16(data, channels));
            },
            |e| eprintln!("wake word audio stream error: {e}"),
            None,
        ),
        other => return Err(trf!("Unsupported input sample format: {other:?}", "Nicht unterstütztes Aufnahmeformat: {other:?}")),
    };
    stream.map_err(|e| trf!("Couldn't open microphone stream: {e}", "Das Mikrofon liess sich nicht öffnen: {e}"))
}

/// Downmixes to mono and rescales into int16 range (-32768..32767), the
/// range openWakeWord's melspectrogram model expects raw PCM in.
fn downmix_f32(data: &[f32], channels: usize) -> Vec<f32> {
    if channels <= 1 {
        return data.iter().map(|s| s * 32768.0).collect();
    }
    data.chunks(channels).map(|f| (f.iter().sum::<f32>() / channels as f32) * 32768.0).collect()
}

fn downmix_i16(data: &[i16], channels: usize) -> Vec<f32> {
    if channels <= 1 {
        return data.iter().map(|&s| s as f32).collect();
    }
    data.chunks(channels).map(|f| f.iter().map(|&s| s as f32).sum::<f32>() / channels as f32).collect()
}

fn downmix_u16(data: &[u16], channels: usize) -> Vec<f32> {
    let centered = |s: u16| s as f32 - 32768.0;
    if channels <= 1 {
        return data.iter().map(|&s| centered(s)).collect();
    }
    data.chunks(channels).map(|f| f.iter().map(|&s| centered(s)).sum::<f32>() / channels as f32).collect()
}

/// Streaming linear resampler — good enough for wake-word detection (not
/// hi-fi playback); avoids pulling in a full DSP crate for one ratio conversion.
struct LinearResampler {
    ratio: f64, // source samples per output sample
    pos: f64,   // fractional read position, relative to `prev` at index 0
    prev: f32,
    have_prev: bool,
}

impl LinearResampler {
    fn new(source_rate: u32, target_rate: u32) -> Self {
        Self { ratio: source_rate as f64 / target_rate as f64, pos: 0.0, prev: 0.0, have_prev: false }
    }

    fn push_resampled(&mut self, input: &[f32], out: &mut Vec<f32>) {
        if input.is_empty() {
            return;
        }
        if !self.have_prev {
            self.prev = input[0];
            self.have_prev = true;
        }
        if (self.ratio - 1.0).abs() < 1e-9 {
            out.extend_from_slice(input);
            self.prev = *input.last().unwrap();
            return;
        }

        let mut buf = Vec::with_capacity(input.len() + 1);
        buf.push(self.prev);
        buf.extend_from_slice(input);

        let mut i = self.pos;
        while (i.floor() as usize) + 1 < buf.len() {
            let base = i.floor() as usize;
            let frac = (i - base as f64) as f32;
            out.push(buf[base] + (buf[base + 1] - buf[base]) * frac);
            i += self.ratio;
        }
        self.pos = i - (buf.len() - 1) as f64;
        self.prev = *input.last().unwrap();
    }
}

/// The three-stage openWakeWord pipeline, holding just enough buffered state
/// (audio context, mel frames, embeddings) to slide each model's window
/// forward as chunks arrive. Mirrors openWakeWord's own streaming feature
/// extractor (`AudioFeatures._streaming_features`): each 80ms chunk goes
/// through the melspectrogram model together with the last
/// `MEL_CONTEXT_SAMPLES` of the chunk before it, and yields one embedding of
/// the newest `MEL_WINDOW` mel frames.
struct Pipeline {
    mel_session: Session,
    embed_session: Session,
    cls_session: Session,
    audio_context: Vec<f32>, // tail of the previous chunk, prepended to the next
    mel_buffer: Vec<f32>,    // flat, MEL_BINS floats per frame, newest last
    embed_buffer: VecDeque<[f32; EMBED_DIM]>,
}

impl Pipeline {
    fn new(mel_session: Session, embed_session: Session, cls_session: Session) -> Self {
        Self {
            mel_session,
            embed_session,
            cls_session,
            audio_context: Vec::with_capacity(MEL_CONTEXT_SAMPLES),
            mel_buffer: Vec::with_capacity((MEL_WINDOW + 8) * MEL_BINS),
            embed_buffer: VecDeque::with_capacity(EMBED_WINDOW + 1),
        }
    }

    /// Feeds one 80ms chunk of raw (int16-range) mono 16kHz audio through the
    /// pipeline. Returns the latest classifier score once enough context has
    /// accumulated to run it, `None` while still warming up.
    fn feed(&mut self, chunk: &[f32]) -> Result<Option<f32>, String> {
        let mut audio = Vec::with_capacity(self.audio_context.len() + chunk.len());
        audio.extend_from_slice(&self.audio_context);
        audio.extend_from_slice(chunk);
        let keep = chunk.len().min(MEL_CONTEXT_SAMPLES);
        self.audio_context.clear();
        self.audio_context.extend_from_slice(&chunk[chunk.len() - keep..]);

        let shape = vec![1i64, audio.len() as i64];
        let input =
            TensorRef::from_array_view((shape, audio.as_slice())).map_err(|e| format!("melspectrogram input: {e}"))?;
        let outputs = self.mel_session.run(inputs![input]).map_err(|e| format!("melspectrogram run: {e}"))?;
        let (_, mel_data) =
            outputs[0].try_extract_tensor::<f32>().map_err(|e| format!("melspectrogram output: {e}"))?;
        if mel_data.len() % MEL_BINS != 0 {
            return Err(format!("melspectrogram output length {} isn't a multiple of {MEL_BINS}", mel_data.len()));
        }
        // openWakeWord rescales the raw ONNX melspectrogram output to
        // approximate its native (TF-trained) feature range.
        self.mel_buffer.extend(mel_data.iter().map(|&v| v / 10.0 + 2.0));

        let frames = self.mel_buffer.len() / MEL_BINS;
        if frames < MEL_WINDOW {
            return Ok(None);
        }
        // Only the newest window is ever read again — bounds memory during
        // long idle listens.
        self.mel_buffer.drain(..(frames - MEL_WINDOW) * MEL_BINS);

        let shape = vec![1i64, MEL_WINDOW as i64, MEL_BINS as i64, 1i64];
        let input = TensorRef::from_array_view((shape, self.mel_buffer.as_slice()))
            .map_err(|e| format!("embedding input: {e}"))?;
        let outputs = self.embed_session.run(inputs![input]).map_err(|e| format!("embedding run: {e}"))?;
        let (_, embed_data) = outputs[0].try_extract_tensor::<f32>().map_err(|e| format!("embedding output: {e}"))?;
        if embed_data.len() != EMBED_DIM {
            return Err(format!("embedding output length {} != {EMBED_DIM}", embed_data.len()));
        }
        let mut vec96 = [0f32; EMBED_DIM];
        vec96.copy_from_slice(embed_data);
        if self.embed_buffer.len() == EMBED_WINDOW {
            self.embed_buffer.pop_front();
        }
        self.embed_buffer.push_back(vec96);

        if self.embed_buffer.len() < EMBED_WINDOW {
            return Ok(None);
        }
        let mut flat = Vec::with_capacity(EMBED_WINDOW * EMBED_DIM);
        for v in &self.embed_buffer {
            flat.extend_from_slice(v);
        }
        let shape = vec![1i64, EMBED_WINDOW as i64, EMBED_DIM as i64];
        let input =
            TensorRef::from_array_view((shape, flat.as_slice())).map_err(|e| format!("classifier input: {e}"))?;
        let outputs = self.cls_session.run(inputs![input]).map_err(|e| format!("classifier run: {e}"))?;
        let (_, score) = outputs[0].try_extract_tensor::<f32>().map_err(|e| format!("classifier output: {e}"))?;
        Ok(score.first().copied())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    fn temp_dir() -> PathBuf {
        static COUNTER: AtomicU32 = AtomicU32::new(0);
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("jarvos-wakeword-test-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn model_stem_matches_known_phrases_case_and_space_insensitively() {
        assert_eq!(model_stem_for("Jarvis"), Some("hey_jarvis_v0.1"));
        assert_eq!(model_stem_for("  jarvis  "), Some("hey_jarvis_v0.1"));
        assert_eq!(model_stem_for("Hey Jarvis"), Some("hey_jarvis_v0.1"));
        assert_eq!(model_stem_for("ALEXA"), Some("alexa_v0.1"));
    }

    #[test]
    fn model_stem_is_none_for_an_arbitrary_phrase() {
        assert_eq!(model_stem_for("banana"), None);
        assert_eq!(model_stem_for(""), None);
    }

    fn install_phrase(dir: &Path, stem: &str) {
        std::fs::write(dir.join(MEL_FILENAME), b"x").unwrap();
        std::fs::write(dir.join(EMBED_FILENAME), b"x").unwrap();
        std::fs::write(dir.join(format!("{stem}.onnx")), b"x").unwrap();
    }

    #[test]
    fn candidate_dirs_lists_a_valid_env_override_before_the_bundled_dir() {
        let over = temp_dir();
        let bundled = temp_dir();
        let dirs = candidate_dirs(Some(over.to_string_lossy().to_string()), Some(&bundled));
        assert_eq!(dirs, vec![over.clone(), bundled.clone()]);
        std::fs::remove_dir_all(&over).ok();
        std::fs::remove_dir_all(&bundled).ok();
    }

    #[test]
    fn candidate_dirs_skips_an_override_that_is_not_a_directory() {
        let dir = temp_dir();
        let bogus = dir.join("does-not-exist");
        let dirs = candidate_dirs(Some(bogus.to_string_lossy().to_string()), Some(&dir));
        assert_eq!(dirs, vec![dir.clone()]);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn candidate_dirs_empty_when_nothing_present() {
        let dir = temp_dir();
        let bogus = dir.join("does-not-exist");
        assert!(candidate_dirs(None, Some(&bogus)).is_empty());
        assert!(candidate_dirs(None, None).is_empty());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn find_phrase_models_skips_an_incomplete_override_for_the_bundled_set() {
        let over = temp_dir();
        let bundled = temp_dir();
        std::fs::write(over.join("hey_jarvis_v0.1.onnx"), b"x").unwrap(); // classifier only
        install_phrase(&bundled, "hey_jarvis_v0.1");
        let dirs = vec![over.clone(), bundled.clone()];
        let found = find_phrase_models(&dirs, "hey_jarvis_v0.1").expect("bundled set found");
        assert_eq!(found.classifier, bundled.join("hey_jarvis_v0.1.onnx"));

        install_phrase(&over, "hey_jarvis_v0.1");
        let found = find_phrase_models(&dirs, "hey_jarvis_v0.1").expect("override set found");
        assert_eq!(found.classifier, over.join("hey_jarvis_v0.1.onnx"));
        std::fs::remove_dir_all(&over).ok();
        std::fs::remove_dir_all(&bundled).ok();
    }

    #[test]
    fn missing_models_error_names_the_first_missing_file() {
        let dir = temp_dir();
        std::fs::write(dir.join(MEL_FILENAME), b"x").unwrap();
        let msg = missing_models_error(std::slice::from_ref(&dir), "hey_jarvis_v0.1");
        assert!(msg.contains(EMBED_FILENAME), "{msg}");
        assert!(missing_models_error(&[], "hey_jarvis_v0.1").starts_with("No local wake word models"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn phrase_status_unsupported_phrase_reports_candidates_but_not_supported() {
        let status = phrase_status(&[], "banana");
        assert!(!status.supported);
        assert!(!status.model_installed);
        assert!(status.candidates.contains(&"jarvis".to_string()));
    }

    #[test]
    fn phrase_status_supported_but_no_dir_is_not_installed() {
        let status = phrase_status(&[], "jarvis");
        assert!(status.supported);
        assert!(!status.model_installed);
    }

    #[test]
    fn phrase_status_installed_only_when_all_three_files_present() {
        let dir = temp_dir();
        let dirs = vec![dir.clone()];
        let status = phrase_status(&dirs, "jarvis");
        assert!(status.supported);
        assert!(!status.model_installed);

        std::fs::write(dir.join(MEL_FILENAME), b"x").unwrap();
        std::fs::write(dir.join(EMBED_FILENAME), b"x").unwrap();
        let status = phrase_status(&dirs, "jarvis");
        assert!(!status.model_installed, "classifier model still missing");

        std::fs::write(dir.join("hey_jarvis_v0.1.onnx"), b"x").unwrap();
        let status = phrase_status(&dirs, "jarvis");
        assert!(status.model_installed);

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn resampler_passes_through_unchanged_at_matching_rates() {
        let mut r = LinearResampler::new(16_000, 16_000);
        let mut out = Vec::new();
        r.push_resampled(&[1.0, 2.0, 3.0], &mut out);
        assert_eq!(out, vec![1.0, 2.0, 3.0]);
    }

    #[test]
    fn resampler_halves_sample_count_at_2x_source_rate() {
        let mut r = LinearResampler::new(32_000, 16_000);
        let mut out = Vec::new();
        r.push_resampled(&[0.0, 1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0], &mut out);
        assert_eq!(out.len(), 4);
    }

    #[test]
    fn resampler_stays_continuous_across_call_boundaries() {
        // Feeding the same samples in one call vs. two smaller calls should
        // produce (near-)identical output — no discontinuity/gap at the seam.
        let input: Vec<f32> = (0..32).map(|i| i as f32).collect();
        let mut whole = LinearResampler::new(32_000, 16_000);
        let mut out_whole = Vec::new();
        whole.push_resampled(&input, &mut out_whole);

        let mut split = LinearResampler::new(32_000, 16_000);
        let mut out_split = Vec::new();
        split.push_resampled(&input[..16], &mut out_split);
        split.push_resampled(&input[16..], &mut out_split);

        assert_eq!(out_whole.len(), out_split.len());
        for (a, b) in out_whole.iter().zip(out_split.iter()) {
            assert!((a - b).abs() < 1e-4, "{a} vs {b}");
        }
    }

    /// Reads a 16kHz mono 16-bit PCM WAV into int16-range samples, the form
    /// `run_capture` hands the pipeline.
    /// The wake word restarts after every command, so this has to work more than once.
    #[test]
    fn the_ort_environment_survives_a_restart() {
        for _ in 0..3 {
            assert!(ort_env().is_ok());
        }
    }

    fn read_wav_16k_mono(path: &Path) -> Vec<f32> {
        let bytes = std::fs::read(path).expect("read wav");
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WAVE");
        let mut pos = 12;
        let mut format_ok = false;
        while pos + 8 <= bytes.len() {
            let id = &bytes[pos..pos + 4];
            let len = u32::from_le_bytes(bytes[pos + 4..pos + 8].try_into().unwrap()) as usize;
            let body = &bytes[pos + 8..(pos + 8 + len).min(bytes.len())];
            if id == b"fmt " {
                let channels = u16::from_le_bytes([body[2], body[3]]);
                let rate = u32::from_le_bytes(body[4..8].try_into().unwrap());
                let bits = u16::from_le_bytes([body[14], body[15]]);
                assert_eq!((channels, rate, bits), (1, SAMPLE_RATE, 16), "need 16kHz mono 16-bit PCM");
                format_ok = true;
            } else if id == b"data" {
                assert!(format_ok, "fmt chunk must come before data");
                return body.as_chunks::<2>().0.iter().map(|b| i16::from_le_bytes(*b) as f32).collect();
            }
            pos += 8 + len + (len & 1);
        }
        panic!("no data chunk in {}", path.display());
    }

    /// Runs real recordings through the real openWakeWord models — the check
    /// that the pipeline reproduces upstream's streaming features (it didn't
    /// before MEL_CONTEXT_SAMPLES: "hey jarvis" scored at most 0.4 here,
    /// against 0.99 in openWakeWord itself). Needs the models, so CI skips it:
    ///
    ///   node scripts/fetch-speech-models.mjs
    ///   JARVOS_WAKEWORD_TEST_WAVS="yes.wav;no:other.wav" \
    ///     cargo test wakeword -- --ignored --nocapture
    ///
    /// Files are separated by the platform's PATH separator; a `no:` prefix
    /// marks one that must *not* wake. 16kHz mono 16-bit PCM WAV only.
    /// `JARVOS_WAKEWORD_DIR` overrides the models dir (default
    /// resources/wakeword) and `JARVOS_WAKEWORD_TEST_PHRASE` the phrase
    /// (default "hey jarvis").
    #[test]
    #[ignore = "needs the fetched wake word models and recordings"]
    fn real_models_detect_the_phrase_in_recordings() {
        let dir = env::var(DIR_ENV)
            .map(PathBuf::from)
            .unwrap_or_else(|_| Path::new(env!("CARGO_MANIFEST_DIR")).join("resources").join(RESOURCE_SUBDIR));
        let phrase = env::var("JARVOS_WAKEWORD_TEST_PHRASE").unwrap_or_else(|_| "hey jarvis".into());
        let stem = model_stem_for(&phrase).expect("supported phrase");
        let models = find_phrase_models(std::slice::from_ref(&dir), stem)
            .unwrap_or_else(|| panic!("models for {phrase:?} missing in {}", dir.display()));
        let wavs = env::var_os("JARVOS_WAKEWORD_TEST_WAVS").expect("set JARVOS_WAKEWORD_TEST_WAVS");

        let env = ort_env().unwrap();
        let mut failures = Vec::new();
        for entry in env::split_paths(&wavs) {
            let text = entry.to_string_lossy();
            let (should_wake, path) = match text.strip_prefix("no:") {
                Some(rest) => (false, PathBuf::from(rest)),
                None => (true, entry.clone()),
            };
            // A second of silence on each side: the classifier needs ~1.3s of
            // embeddings before it scores anything, as in live use.
            let silence = vec![0f32; SAMPLE_RATE as usize];
            let audio: Vec<f32> =
                silence.iter().chain(read_wav_16k_mono(&path).iter()).chain(silence.iter()).copied().collect();
            let mut pipeline = Pipeline::new(
                load_session(&env, &models.mel).unwrap(),
                load_session(&env, &models.embed).unwrap(),
                load_session(&env, &models.classifier).unwrap(),
            );
            let mut best = 0f32;
            for chunk in audio.as_chunks::<CHUNK_SAMPLES>().0 {
                if let Some(score) = pipeline.feed(chunk).expect("pipeline runs") {
                    best = best.max(score);
                }
            }
            let woke = best > DETECTION_THRESHOLD;
            eprintln!("{}: best score {best:.3} (expected wake: {should_wake})", path.display());
            if woke != should_wake {
                failures.push(format!("{}: {best:.3}", path.display()));
            }
        }
        assert!(failures.is_empty(), "wrong detections: {failures:?}");
    }
}
