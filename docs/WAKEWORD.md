# On-device wake word (openWakeWord)

JarvOS's wake-word detection is a single native tier, exposed by
[`frontend/src/audio/wakeword.ts`](../frontend/src/audio/wakeword.ts) and backed
by [`src-tauri/src/wakeword.rs`](../src-tauri/src/wakeword.rs): raw mic audio is
captured with `cpal` and run through openWakeWord's ONNX pipeline
(melspectrogram → embedding → per-phrase classifier) via `ort`, entirely on
this machine. There is no Web Speech fallback for wake word (unlike STT) —
that heuristic never actually worked inside the Tauri webview (WebView2's
`SpeechRecognition` is an online service that fails there), and browser
recognizers can be cloud-backed anyway,
which is exactly what the zero-network-egress promise (spec §11,
`features.md` §13) rules out. Where the engine or a phrase's model isn't
available, the global hotkey (`Config.hotkey`) is the activation path.

## Custom phrases aren't supported

openWakeWord ships one trained acoustic model per phrase — there's no
phrase-independent recognizer you can hand arbitrary text to. JarvOS can only
detect the fixed catalog in `SUPPORTED_PHRASES`
(`src-tauri/src/wakeword.rs`):

| `Config.wake_word` | Classifier model |
| --- | --- |
| `jarvis`, `hey jarvis` | `hey_jarvis_v0.1.onnx` |
| `alexa` | `alexa_v0.1.onnx` |
| `hey mycroft` | `hey_mycroft_v0.1.onnx` |
| `hey rhasspy` | `hey_rhasspy_v0.1.onnx` |

Setting `wake_word` to anything else is accepted (nothing stops you typing
it) but `wakeword_check_phrase` reports `supported: false`, and Settings →
Activation shows exactly that — spec §12's open question on custom-phrase
support, resolved: no, not with this engine. Pick one of the phrases above,
or rely on the global hotkey.

## What the installer ships

Every installer (Windows, and the macOS/Linux previews) includes all the models the
phrase catalog above needs, in `wakeword/` in the app's resource directory — nothing
to install. They come from openWakeWord's
[v0.5.1 release](https://github.com/dscripka/openWakeWord/releases/tag/v0.5.1), the
release openWakeWord's own Python package downloads its models from:

| File | Size | Used for |
| --- | --- | --- |
| `melspectrogram.onnx` | 1.0 MiB | feature extraction, every phrase |
| `embedding_model.onnx` | 1.3 MiB | feature extraction, every phrase |
| `hey_jarvis_v0.1.onnx` | 1.2 MiB | `jarvis`, `hey jarvis` (the default) |
| `alexa_v0.1.onnx` | 0.8 MiB | `alexa` |
| `hey_mycroft_v0.1.onnx` | 0.8 MiB | `hey mycroft` |
| `hey_rhasspy_v0.1.onnx` | 0.2 MiB | `hey rhasspy` |

They are fetched when a release is built, not at runtime: `desktop-release.yml` runs
[`scripts/fetch-speech-models.mjs`](../scripts/fetch-speech-models.mjs) before
`tauri build`, which holds the full pinned hashes and refuses any download that
doesn't match. For development, the same command fills `src-tauri/resources/wakeword/`.

**Licence:** openWakeWord's code is Apache-2.0, but its pretrained models are
[CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) —
**non-commercial use only**. That licence covers these model files, not JarvOS
(MIT); JarvOS ships them unmodified with the licence notice
(`wakeword/LICENSE-openWakeWord-models.txt`, and [`NOTICE.md`](../NOTICE.md)).
Using JarvOS commercially? Turn the wake word off (Settings → Activation → **Wake
word enabled**) and use the global hotkey, which doesn't touch these models.
Upstream licenses the models non-commercially because their training data includes
datasets with unknown or restrictive licences; the plan to replace them with a model
trained only on commercially usable data is in [`TODO.md`](../TODO.md) ("Own wake-word
model").

## Where `wakeword.rs` looks

1. `JARVOS_WAKEWORD_DIR`, when it names a directory holding all three files the
   configured phrase needs (`melspectrogram.onnx`, `embedding_model.onnx` and the
   phrase's classifier) — e.g. to try a custom-trained classifier.
2. The bundled `wakeword/` folder in the resource directory.

A directory that holds only some of the files doesn't shadow a complete set further
down. When neither has the set, Settings → Activation says the model isn't installed
and `wakeword_start` names the missing file; the global hotkey keeps working. On an
installed app that only happens if the install is damaged — reinstall.

## Matching openWakeWord's feature pipeline

`wakeword.rs` reimplements openWakeWord's streaming feature extraction in Rust, and
has to match it exactly or the classifiers never fire. Each 80ms chunk goes through
the melspectrogram model together with the last 480 samples of the chunk before it
(8 mel frames per chunk, as upstream), and each chunk adds one embedding of the
newest 76 mel frames. Until 2026-10 the chunk went in without that context: 5 frames
per chunk instead of 8, a time series the classifiers weren't trained on, and
"hey jarvis" never reached the detection threshold (best score 0.4 against 0.99 in
openWakeWord itself, on the same recordings). The ignored test
`real_models_detect_the_phrase_in_recordings` in `wakeword.rs` runs recordings
through the real models to catch a regression; its doc comment says how to run it.

## Verifying it actually stays local

`wakeword_start` loads the three ONNX models with `ort` and reads mic audio
via `cpal` directly in the Rust process — no HTTP client, no external
process, no file written to disk at any point in the pipeline. A detection
only ever emits a local Tauri event (`jarvos://wake-detected`); the audio
itself never leaves the `run_capture` thread and is never persisted (spec
§11, `docs/THREAT_MODEL.md`).

## Why this exists

Before this, `frontend/src/audio/wakeword.ts` wrapped the webview's
`SpeechRecognition` — the same API `docs/STT.md`'s Web Speech tier used, with
the same on-device caveat, and one that didn't even run inside the actual
desktop app (WebView2 has no working built-in recognizer, so wake word was
simply unavailable there; only the browser dev preview had it). This tier is
the one JarvOS's own code can actually vouch for, and the first one that
works in the shipped desktop app.
