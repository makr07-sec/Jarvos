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
// Model weights aren't vendored in the repo (large, license-bearing binary
// assets — same reasoning as `stt.rs`'s whisper-cli/ggml model). Looked up the
// same way: `JARVOS_WAKEWORD_DIR` env override, else
// `resource_dir()/wakeword/`. See resources/wakeword/README.md and
// docs/WAKEWORD.md for what goes there. `wakeword_start` fails with an
// actionable error when they're missing.

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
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
const MEL_STRIDE: usize = 8; // mel frames advanced per embedding step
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

/// `env_override`/`resource_dir` are plain inputs rather than read from the
/// process environment directly, so this stays unit-testable without
/// mutating global state — mirrors `stt.rs`'s `resolve_path`.
fn resolve_models_dir(env_override: Option<String>, resource_dir: Option<&Path>) -> Option<PathBuf> {
    if let Some(p) = env_override {
        let path = PathBuf::from(p);
        if path.is_dir() {
            return Some(path);
        }
    }
    resource_dir.map(Path::to_path_buf).filter(|d| d.is_dir())
}

fn models_dir(app: &AppHandle) -> Option<PathBuf> {
    resolve_models_dir(env::var(DIR_ENV).ok(), resource_wakeword_dir(app).as_deref())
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

fn phrase_status(dir: Option<&Path>, phrase: &str) -> PhraseStatus {
    let stem = model_stem_for(phrase);
    let model_installed = match (stem, dir) {
        (Some(s), Some(d)) => [d.join(MEL_FILENAME), d.join(EMBED_FILENAME), d.join(format!("{s}.onnx"))]
            .iter()
            .all(|p| p.is_file()),
        _ => false,
    };
    PhraseStatus { supported: stem.is_some(), model_installed, candidates: candidates() }
}

/// Static (no audio/model loading) — safe to call on every Settings keystroke.
#[tauri::command]
pub fn wakeword_check_phrase(app: AppHandle, phrase: String) -> PhraseStatus {
    phrase_status(models_dir(&app).as_deref(), &phrase)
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
        format!("\"{phrase}\" isn't a wake phrase this on-device engine supports.")
    })?;
    let dir = models_dir(&app).ok_or_else(|| {
        "No local wake word models installed — see docs/WAKEWORD.md.".to_string()
    })?;
    let mel_path = dir.join(MEL_FILENAME);
    let embed_path = dir.join(EMBED_FILENAME);
    let cls_path = dir.join(format!("{stem}.onnx"));
    for p in [&mel_path, &embed_path, &cls_path] {
        if !p.is_file() {
            let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("model");
            return Err(format!(
                "Wake word model \"{name}\" isn't installed — see docs/WAKEWORD.md."
            ));
        }
    }

    let (tx, rx) = std::sync::mpsc::channel::<()>();
    *state.0.lock().unwrap() = Some(tx);

    std::thread::spawn(move || {
        if let Err(e) = run_capture(&app, mel_path, embed_path, cls_path, rx) {
            eprintln!("wake word engine stopped: {e}");
        }
    });
    Ok(())
}

// ---------- capture + inference thread ----------

fn run_capture(
    app: &AppHandle,
    mel_path: PathBuf,
    embed_path: PathBuf,
    cls_path: PathBuf,
    stop_rx: Receiver<()>,
) -> Result<(), String> {
    let build_session = |path: &PathBuf| -> Result<Session, String> {
        Session::builder()
            .map_err(|e| e.to_string())?
            .with_optimization_level(GraphOptimizationLevel::Level1)
            .map_err(|e| e.to_string())?
            .with_intra_threads(1)
            .map_err(|e| e.to_string())?
            .commit_from_file(path)
            .map_err(|e| format!("couldn't load {}: {e}", path.display()))
    };
    let mel_session = build_session(&mel_path)?;
    let embed_session = build_session(&embed_path)?;
    let cls_session = build_session(&cls_path)?;

    let host = cpal::default_host();
    let device = host.default_input_device().ok_or("No input device available.")?;
    let supported = device
        .default_input_config()
        .map_err(|e| format!("No default input config: {e}"))?;
    let source_rate = supported.sample_rate().0;
    let channels = supported.channels() as usize;
    let sample_format = supported.sample_format();
    let stream_config: cpal::StreamConfig = supported.config();

    let (audio_tx, audio_rx) = std::sync::mpsc::channel::<Vec<f32>>();
    let stream = build_stream(&device, &stream_config, sample_format, channels, audio_tx)?;
    stream.play().map_err(|e| format!("Couldn't start audio stream: {e}"))?;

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
    config: &cpal::StreamConfig,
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
        other => return Err(format!("Unsupported input sample format: {other:?}")),
    };
    stream.map_err(|e| format!("Couldn't open microphone stream: {e}"))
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
/// (mel frames, embeddings) to slide each model's window forward as chunks
/// arrive.
struct Pipeline {
    mel_session: Session,
    embed_session: Session,
    cls_session: Session,
    mel_buffer: Vec<f32>, // flat, MEL_BINS floats per frame
    mel_frames: usize,
    embed_cursor: usize, // mel-frame index of the next embedding window
    embed_buffer: VecDeque<[f32; EMBED_DIM]>,
}

impl Pipeline {
    fn new(mel_session: Session, embed_session: Session, cls_session: Session) -> Self {
        Self {
            mel_session,
            embed_session,
            cls_session,
            mel_buffer: Vec::new(),
            mel_frames: 0,
            embed_cursor: 0,
            embed_buffer: VecDeque::with_capacity(EMBED_WINDOW + 1),
        }
    }

    /// Feeds one 80ms chunk of raw (int16-range) mono 16kHz audio through the
    /// pipeline. Returns the latest classifier score once enough context has
    /// accumulated to run it, `None` while still warming up.
    fn feed(&mut self, chunk: &[f32]) -> Result<Option<f32>, String> {
        let shape = vec![1i64, chunk.len() as i64];
        let input =
            TensorRef::from_array_view((shape, chunk)).map_err(|e| format!("melspectrogram input: {e}"))?;
        let outputs = self.mel_session.run(inputs![input]).map_err(|e| format!("melspectrogram run: {e}"))?;
        let (_, mel_data) =
            outputs[0].try_extract_tensor::<f32>().map_err(|e| format!("melspectrogram output: {e}"))?;
        if mel_data.len() % MEL_BINS != 0 {
            return Err(format!("melspectrogram output length {} isn't a multiple of {MEL_BINS}", mel_data.len()));
        }
        // openWakeWord rescales the raw ONNX melspectrogram output to
        // approximate its native (TF-trained) feature range.
        self.mel_buffer.extend(mel_data.iter().map(|&v| v / 10.0 + 2.0));
        self.mel_frames = self.mel_buffer.len() / MEL_BINS;

        while self.embed_cursor + MEL_WINDOW <= self.mel_frames {
            let start = self.embed_cursor * MEL_BINS;
            let end = start + MEL_WINDOW * MEL_BINS;
            let window = &self.mel_buffer[start..end];
            let shape = vec![1i64, MEL_WINDOW as i64, MEL_BINS as i64, 1i64];
            let input = TensorRef::from_array_view((shape, window)).map_err(|e| format!("embedding input: {e}"))?;
            let outputs = self.embed_session.run(inputs![input]).map_err(|e| format!("embedding run: {e}"))?;
            let (_, embed_data) =
                outputs[0].try_extract_tensor::<f32>().map_err(|e| format!("embedding output: {e}"))?;
            if embed_data.len() != EMBED_DIM {
                return Err(format!("embedding output length {} != {EMBED_DIM}", embed_data.len()));
            }
            let mut vec96 = [0f32; EMBED_DIM];
            vec96.copy_from_slice(embed_data);
            if self.embed_buffer.len() == EMBED_WINDOW {
                self.embed_buffer.pop_front();
            }
            self.embed_buffer.push_back(vec96);
            self.embed_cursor += MEL_STRIDE;
        }

        // Bound memory during long idle listens — keep only what the sliding
        // window still needs.
        if self.embed_cursor > MEL_WINDOW * 4 {
            let drop_frames = self.embed_cursor - MEL_WINDOW;
            self.mel_buffer.drain(..drop_frames * MEL_BINS);
            self.mel_frames -= drop_frames;
            self.embed_cursor -= drop_frames;
        }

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

    #[test]
    fn resolve_models_dir_prefers_a_valid_env_override() {
        let dir = temp_dir();
        let found = resolve_models_dir(Some(dir.to_string_lossy().to_string()), None);
        assert_eq!(found, Some(dir.clone()));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn resolve_models_dir_falls_back_to_resource_dir_when_override_missing() {
        let dir = temp_dir();
        let bogus = dir.join("does-not-exist");
        let found = resolve_models_dir(Some(bogus.to_string_lossy().to_string()), Some(&dir));
        assert_eq!(found, Some(dir.clone()));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn resolve_models_dir_none_when_nothing_present() {
        let dir = temp_dir();
        let bogus = dir.join("does-not-exist");
        assert_eq!(resolve_models_dir(None, Some(&bogus)), None);
        assert_eq!(resolve_models_dir(None, None), None);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn phrase_status_unsupported_phrase_reports_candidates_but_not_supported() {
        let status = phrase_status(None, "banana");
        assert!(!status.supported);
        assert!(!status.model_installed);
        assert!(status.candidates.contains(&"jarvis".to_string()));
    }

    #[test]
    fn phrase_status_supported_but_no_dir_is_not_installed() {
        let status = phrase_status(None, "jarvis");
        assert!(status.supported);
        assert!(!status.model_installed);
    }

    #[test]
    fn phrase_status_installed_only_when_all_three_files_present() {
        let dir = temp_dir();
        let status = phrase_status(Some(&dir), "jarvis");
        assert!(status.supported);
        assert!(!status.model_installed);

        std::fs::write(dir.join(MEL_FILENAME), b"x").unwrap();
        std::fs::write(dir.join(EMBED_FILENAME), b"x").unwrap();
        let status = phrase_status(Some(&dir), "jarvis");
        assert!(!status.model_installed, "classifier model still missing");

        std::fs::write(dir.join("hey_jarvis_v0.1.onnx"), b"x").unwrap();
        let status = phrase_status(Some(&dir), "jarvis");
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
}
