// Ears and voice of the assistant (docs/ASSISTANT.md), all on this computer:
// Silero hears when somebody speaks, Parakeet writes it down, Piper answers in
// German. Owner-only like the assistant itself. The files are too big for the
// installer (about 750 MB), so Settings downloads them once, from pinned
// addresses and checked against their SHA-256. No sound ever leaves the
// computer, and none is written down.

mod recognizer;
mod vad;
mod voice;

use crate::lang::{tr, trf};
use crate::{claude, wakeword};
use ort::session::{builder::GraphOptimizationLevel, Session};
use recognizer::Recognizer;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager};
use vad::Vad;
use voice::Voice;

const EVENT: &str = "jarvos://speech-download";
/// Two minutes of speech at 16 kHz; the webview ends a turn long before.
const MAX_SAMPLES: usize = 16_000 * 120;

struct Asset {
    name: &'static str,
    url: &'static str,
    bytes: u64,
    sha256: &'static str,
}

const PARAKEET: &str = "https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/14bad591109f9512ad41f964d38c55b3c5d4a67e";

/// Everything the assistant needs to hear and speak. Licences: docs/ASSISTANT.md.
const ASSETS: &[Asset] = &[
    Asset {
        name: "silero.onnx",
        url: "https://huggingface.co/onnx-community/silero-vad/resolve/e71cae966052b992a7eca6b17738916ce0eca4ec/onnx/model.onnx",
        bytes: 2_243_022,
        sha256: "a4a068cd6cf1ea8355b84327595838ca748ec29a25bc91fc82e6c299ccdc5808",
    },
    Asset { name: "vocab.txt", url: "vocab.txt", bytes: 93_939, sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d" },
    Asset { name: "nemo128.onnx", url: "nemo128.onnx", bytes: 138_778, sha256: "52a876971ab68a567d3654ae5790234601146ca2808381204e00fdc5b99a3c07" },
    Asset {
        name: "decoder_joint-model.int8.onnx",
        url: "decoder_joint-model.int8.onnx",
        bytes: 23_543_873,
        sha256: "4a4a463225c6fb65618ce2d26b4a38e825a372a170b7dcbc1cd23a3e6d6dc5b0",
    },
    Asset {
        name: "de_DE-thorsten-medium.onnx",
        url: "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/de/de_DE/thorsten/medium/de_DE-thorsten-medium.onnx",
        bytes: 63_201_294,
        sha256: "7e64762d8e5118bb578f2eea6207e1a35a8e0c30595010b666f983fc87bb7819",
    },
    Asset {
        name: "de_DE-thorsten-medium.onnx.json",
        url: "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/de/de_DE/thorsten/medium/de_DE-thorsten-medium.onnx.json",
        bytes: 4_819,
        sha256: "974adee790533adb273a1ac88f49027d2a1b8f0f2cf4905954a4791e79264e85",
    },
    Asset {
        name: PIPER_ZIP,
        url: "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip",
        bytes: 22_477_236,
        sha256: "f3c58906402b24f3a96d92145f58acba6d86c9b5db896d207f78dc80811efcea",
    },
    Asset {
        name: "encoder-model.int8.onnx",
        url: "encoder-model.int8.onnx",
        bytes: 636_386_400,
        sha256: "9aae7296cc0207f48dab8f983a8a359ec21cf7bdc224d0e70af1a817681cc441",
    },
];
const PIPER_ZIP: &str = "piper_windows_amd64.zip";
const VOICE_MODEL: &str = "de_DE-thorsten-medium.onnx";

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn session(file: &Path, threads: usize) -> Result<Session, String> {
    Session::builder(&wakeword::ort_env()?)
        .map_err(err)?
        .with_optimization_level(GraphOptimizationLevel::Level3)
        .map_err(err)?
        .with_intra_threads(threads)
        .map_err(err)?
        // Waiting threads sleep instead of spinning: on a busy computer that
        // is a third faster, and it leaves the rest of it alone.
        .with_intra_op_spinning(false)
        .map_err(err)?
        .commit_from_file(file)
        .map_err(|e| trf!("Couldn't load {}: {e}", "{} liess sich nicht laden: {e}", file.display()))
}

/// Two thirds of the processor: the fastest in the measurements, and the rest
/// of the computer stays usable.
fn threads() -> usize {
    std::thread::available_parallelism().map_or(2, |n| (n.get() * 2 / 3).clamp(2, 8))
}

/// Not in the roaming profile: some companies copy that to a server.
fn folder(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_local_data_dir().map_err(|e| trf!("No app data dir: {e}", "Kein App-Datenordner: {e}"))?.join("speech");
    fs::create_dir_all(&dir).map_err(|e| trf!("Couldn't create data dir: {e}", "Der Datenordner liess sich nicht anlegen: {e}"))?;
    Ok(dir)
}

fn piper(folder: &Path) -> PathBuf {
    folder.join("piper").join("piper.exe")
}

/// Checked against the SHA-256 when it was downloaded; the size is enough here.
fn there(folder: &Path, asset: &Asset) -> bool {
    if asset.name == PIPER_ZIP {
        return piper(folder).is_file();
    }
    fs::metadata(folder.join(asset.name)).is_ok_and(|m| m.is_file() && m.len() == asset.bytes)
}

fn owner_only(app: &AppHandle) -> Result<(), String> {
    if claude::owner_unlocked(app) {
        Ok(())
    } else {
        Err(tr("The assistant is a developer option that isn't unlocked here.", "Der Assistent ist eine Entwickleroption, die hier nicht freigeschaltet ist.").into())
    }
}

#[derive(Default)]
pub struct SpeechState {
    vad: Mutex<Option<Vad>>,
    recognizer: Mutex<Option<Recognizer>>,
    voice: Mutex<Option<Voice>>,
    downloading: AtomicBool,
}

#[derive(Serialize)]
pub struct SpeechStatus {
    /// Windows only so far: Piper is fetched as a Windows program.
    supported: bool,
    installed: bool,
    downloading: bool,
    /// Bytes on the disk and in all.
    present: u64,
    total: u64,
}

#[tauri::command]
pub fn speech_status(app: AppHandle) -> Result<SpeechStatus, String> {
    owner_only(&app)?;
    let folder = folder(&app)?;
    let total = ASSETS.iter().map(|a| a.bytes).sum();
    let present = ASSETS.iter().filter(|a| there(&folder, a)).map(|a| a.bytes).sum();
    Ok(SpeechStatus {
        supported: cfg!(windows),
        installed: present == total,
        downloading: app.state::<SpeechState>().downloading.load(Ordering::Relaxed),
        present,
        total,
    })
}

#[derive(Serialize, Clone)]
struct Progress {
    done: u64,
    total: u64,
    /// The download ended, with a sentence if it failed. Settings may have
    /// been closed and opened again since it began.
    over: bool,
    error: Option<String>,
}

fn address(asset: &Asset) -> String {
    if asset.url.starts_with("https://") { asset.url.to_string() } else { format!("{PARAKEET}/{}", asset.url) }
}

/// Into `<name>.part`, renamed only when size and SHA-256 are right.
async fn fetch(client: &reqwest::Client, asset: &Asset, folder: &Path, mut progress: impl FnMut(u64)) -> Result<(), String> {
    let stopped = |e: reqwest::Error| trf!("The download stopped: {e}", "Der Download ist abgebrochen: {e}");
    let written = |e: std::io::Error| trf!("Couldn't save the download: {e}", "Der Download liess sich nicht speichern: {e}");
    let mut res = client.get(address(asset)).send().await.map_err(stopped)?;
    if !res.status().is_success() {
        return Err(trf!("The download failed ({}).", "Der Download ging nicht ({}).", res.status()));
    }
    let part = folder.join(format!("{}.part", asset.name));
    let mut file = fs::File::create(&part).map_err(written)?;
    let (mut hash, mut size) = (Sha256::new(), 0u64);
    while let Some(chunk) = res.chunk().await.map_err(stopped)? {
        size += chunk.len() as u64;
        if size > asset.bytes {
            break;
        }
        hash.update(&chunk);
        file.write_all(&chunk).map_err(written)?;
        progress(size);
    }
    file.flush().map_err(written)?;
    drop(file);
    let sum: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if size != asset.bytes || sum != asset.sha256 {
        let _ = fs::remove_file(&part);
        return Err(tr("The download is damaged. Try again.", "Der Download ist beschädigt. Versuch es nochmals.").into());
    }
    fs::rename(&part, folder.join(asset.name)).map_err(written)
}

/// The archive holds one folder, `piper`. `extract` refuses names that would
/// leave the target folder. It gets its name only when everything is there, so
/// half an archive never counts as a voice.
fn unpack(folder: &Path) -> Result<(), String> {
    let failed = |e: String| trf!("Couldn't unpack the voice: {e}", "Die Stimme liess sich nicht auspacken: {e}");
    let zip = folder.join(PIPER_ZIP);
    let mut archive = zip::ZipArchive::new(fs::File::open(&zip).map_err(|e| failed(err(e)))?).map_err(|e| failed(err(e)))?;
    let (part, voice) = (folder.join("piper.part"), folder.join("piper"));
    let _ = fs::remove_dir_all(&part);
    archive.extract(&part).map_err(|e| failed(err(e)))?;
    let _ = fs::remove_dir_all(&voice);
    fs::rename(part.join("piper"), &voice).map_err(|e| failed(err(e)))?;
    let _ = fs::remove_dir_all(&part);
    let _ = fs::remove_file(&zip);
    Ok(())
}

async fn fetch_all(app: &AppHandle) -> Result<(), String> {
    let folder = folder(app)?;
    let client = reqwest::Client::builder().https_only(true).read_timeout(Duration::from_secs(60)).build().map_err(err)?;
    let total = ASSETS.iter().map(|a| a.bytes).sum();
    let mut before: u64 = 0;
    let mut told = Instant::now();
    for asset in ASSETS {
        if !there(&folder, asset) {
            fetch(&client, asset, &folder, |size| {
                if told.elapsed() >= Duration::from_millis(250) {
                    told = Instant::now();
                    let _ = app.emit(EVENT, Progress { done: before + size, total, over: false, error: None });
                }
            })
            .await?;
            if asset.name == PIPER_ZIP {
                unpack(&folder)?;
            }
        }
        before += asset.bytes;
    }
    Ok(())
}

/// Finished files stay after an error, so a second try goes on from there.
#[tauri::command]
pub async fn speech_download(app: AppHandle) -> Result<(), String> {
    owner_only(&app)?;
    if !cfg!(windows) {
        return Err(tr("The assistant's voice only works on Windows so far.", "Die Stimme des Assistenten geht bisher nur unter Windows.").into());
    }
    let state = app.state::<SpeechState>();
    if state.downloading.swap(true, Ordering::SeqCst) {
        return Err(tr("The download is already running.", "Der Download läuft schon.").into());
    }
    let result = fetch_all(&app).await;
    state.downloading.store(false, Ordering::SeqCst);
    let _ = app.emit(EVENT, Progress { done: 0, total: 0, over: true, error: result.clone().err() });
    result
}

fn with<T, R>(slot: &Mutex<Option<T>>, make: impl FnOnce() -> Result<T, String>, work: impl FnOnce(&mut T) -> Result<R, String>) -> Result<R, String> {
    let mut slot = slot.lock().unwrap_or_else(|broken| broken.into_inner());
    if slot.is_none() {
        *slot = Some(make()?);
    }
    match slot.as_mut() {
        Some(part) => {
            let result = work(part);
            if result.is_err() {
                // A crashed voice or a broken session is made anew next time.
                *slot = None;
            }
            result
        }
        None => Err(String::new()),
    }
}

fn start_voice(folder: &Path) -> Result<Voice, String> {
    Voice::start(&piper(folder), &folder.join(VOICE_MODEL), std::env::temp_dir().join("jarvos-voice"))
}

/// Loads everything, so the first sentence doesn't wait for it: a few seconds.
#[tauri::command]
pub async fn speech_warm(app: AppHandle) -> Result<(), String> {
    owner_only(&app)?;
    let folder = folder(&app)?;
    if !ASSETS.iter().all(|a| there(&folder, a)) {
        return Err(tr("The assistant's voice isn't installed yet.", "Die Stimme des Assistenten ist noch nicht installiert.").into());
    }
    let work = move || {
        let state = app.state::<SpeechState>();
        with(&state.vad, || Vad::load(&folder.join("silero.onnx")), |_| Ok(()))?;
        std::thread::scope(|threads_| {
            let voice = threads_.spawn(|| with(&state.voice, || start_voice(&folder), |v| v.say("Hallo.").map(|_| ())));
            let ears = with(&state.recognizer, || Recognizer::load(&folder, threads()), |_| Ok(()));
            voice.join().map_err(|_| String::from("voice"))?.and(ears)
        })
    };
    tauri::async_runtime::spawn_blocking(work).await.map_err(err)?
}

/// Gives the memory back (about 1 GB) after a while without a conversation.
#[tauri::command]
pub async fn speech_rest(app: AppHandle) {
    let state = app.state::<SpeechState>();
    drop(state.recognizer.lock().unwrap_or_else(|b| b.into_inner()).take());
    drop(state.voice.lock().unwrap_or_else(|b| b.into_inner()).take());
}

/// Sound comes as raw 32-bit floats, 16 kHz mono.
fn samples(request: &Request<'_>) -> Result<Vec<f32>, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected raw sound".into());
    };
    if bytes.len() % 4 != 0 || bytes.len() / 4 > MAX_SAMPLES {
        return Err("unexpected amount of sound".into());
    }
    Ok(bytes.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).map(|s| if s.is_finite() { s.clamp(-1.0, 1.0) } else { 0.0 }).collect())
}

/// How likely each 32 ms step holds speech. The header `x-reset: 1` starts anew.
#[tauri::command]
pub async fn ear_feed(app: AppHandle, request: Request<'_>) -> Result<Vec<f32>, String> {
    owner_only(&app)?;
    let sound = samples(&request)?;
    let fresh = request.headers().get("x-reset").is_some_and(|v| v == "1");
    let folder = folder(&app)?;
    let state = app.state::<SpeechState>();
    with(&state.vad, || Vad::load(&folder.join("silero.onnx")), |vad| {
        if fresh {
            vad.reset();
        }
        vad.feed(&sound)
    })
}

#[tauri::command]
pub async fn ear_transcribe(app: AppHandle, request: Request<'_>) -> Result<String, String> {
    owner_only(&app)?;
    let sound = samples(&request)?;
    let folder = folder(&app)?;
    let work = move || {
        let state = app.state::<SpeechState>();
        with(&state.recognizer, || Recognizer::load(&folder, threads()), |ears| ears.transcribe(&sound))
    };
    tauri::async_runtime::spawn_blocking(work).await.map_err(err)?
}

/// A German sentence as a WAV file. Empty when nothing in it can be spoken.
#[tauri::command]
pub async fn voice_say(app: AppHandle, text: String) -> Result<Response, String> {
    owner_only(&app)?;
    let text = voice::speakable(&text);
    if !text.chars().any(char::is_alphanumeric) {
        return Ok(Response::new(Vec::new()));
    }
    let folder = folder(&app)?;
    let work = move || {
        let state = app.state::<SpeechState>();
        with(&state.voice, || start_voice(&folder), |voice| voice.say(&text))
    };
    Ok(Response::new(tauri::async_runtime::spawn_blocking(work).await.map_err(err)??))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_file_is_pinned_and_checked() {
        for asset in ASSETS {
            let url = address(asset);
            assert!(url.starts_with("https://huggingface.co/") || url.starts_with("https://github.com/rhasspy/piper/"), "{url}");
            assert!(!url.contains("/main/"), "{url} isn't pinned");
            assert_eq!(asset.sha256.len(), 64, "{}", asset.name);
            assert!(!asset.name.contains(['/', '\\']));
        }
    }

    #[test]
    fn a_file_of_another_size_counts_as_missing() {
        let dir = std::env::temp_dir().join(format!("jarvos-speech-{}", std::process::id()));
        fs::create_dir_all(dir.join("piper")).unwrap();
        let asset = Asset { name: "a.bin", url: "a.bin", bytes: 3, sha256: "" };
        assert!(!there(&dir, &asset));
        fs::write(dir.join("a.bin"), b"ab").unwrap();
        assert!(!there(&dir, &asset));
        fs::write(dir.join("a.bin"), b"abc").unwrap();
        assert!(there(&dir, &asset));
        let zip = ASSETS.iter().find(|a| a.name == PIPER_ZIP).unwrap();
        assert!(!there(&dir, zip));
        fs::write(piper(&dir), b"x").unwrap();
        assert!(there(&dir, zip));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn half_an_archive_is_no_voice() {
        let dir = std::env::temp_dir().join(format!("jarvos-unpack-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let zip = dir.join(PIPER_ZIP);
        let mut archive = zip::ZipWriter::new(fs::File::create(&zip).unwrap());
        archive.start_file("piper/piper.exe", zip::write::SimpleFileOptions::default()).unwrap();
        archive.write_all(b"program").unwrap();
        archive.finish().unwrap();
        let whole = fs::read(&zip).unwrap();
        fs::write(&zip, &whole[..whole.len() / 2]).unwrap();
        assert!(unpack(&dir).is_err());
        assert!(!piper(&dir).exists());
        fs::write(&zip, &whole).unwrap();
        unpack(&dir).unwrap();
        assert_eq!(fs::read(piper(&dir)).unwrap(), b"program");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1, "only the voice is left");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_broken_part_is_made_anew() {
        let slot = Mutex::new(None);
        assert!(with(&slot, || Ok(1), |_| Err::<(), _>("broken".into())).is_err());
        assert_eq!(with(&slot, || Ok(2), |n| Ok(*n)), Ok(2));
        assert_eq!(with(&slot, || Ok(3), |n| Ok(*n)), Ok(2));
    }

    /// The real models, only where they were downloaded:
    /// JARVOS_SPEECH_DIR=... cargo test hears -- --nocapture
    #[test]
    fn hears_a_german_sentence() {
        let Ok(dir) = std::env::var("JARVOS_SPEECH_DIR") else { return };
        let dir = PathBuf::from(dir);
        let mut ears = Recognizer::load(&dir, 4).unwrap();
        let mut vad = Vad::load(&dir.join("silero.onnx")).unwrap();
        let mut heard = 0;
        for entry in fs::read_dir(dir.join("wav")).unwrap().flatten() {
            let bytes = fs::read(entry.path()).unwrap();
            let sound: Vec<f32> = bytes[44..].as_chunks::<2>().0.iter().map(|b| f32::from(i16::from_le_bytes(*b)) / 32_768.0).collect();
            let start = Instant::now();
            let text = ears.transcribe(&sound).unwrap();
            let took = start.elapsed();
            vad.reset();
            let spoken = vad.feed(&sound).unwrap();
            let share = spoken.iter().filter(|p| **p > 0.5).count() as f32 / spoken.len().max(1) as f32;
            println!("{:?} {:.1} s, {took:?}, speech {share:.2}: {text}", entry.file_name(), sound.len() as f32 / 16_000.0);
            assert!(!text.is_empty() && share > 0.3);
            heard += 1;
        }
        assert!(heard > 0);
    }
}
