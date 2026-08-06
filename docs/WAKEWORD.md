# On-device wake word (openWakeWord)

JarvOS's wake-word detection is a single native tier, exposed by
[`frontend/src/audio/wakeword.ts`](../frontend/src/audio/wakeword.ts) and backed
by [`src-tauri/src/wakeword.rs`](../src-tauri/src/wakeword.rs): raw mic audio is
captured with `cpal` and run through openWakeWord's ONNX pipeline
(melspectrogram → embedding → per-phrase classifier) via `ort`, entirely on
this machine. There is no Web Speech fallback for wake word (unlike STT) —
that heuristic never actually worked inside the Tauri webview (WebView2 has
no `SpeechRecognition`), and browser recognizers can be cloud-backed anyway,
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

## Installing the models

Not bundled in this repository — like `whisper.cpp`'s model in `docs/STT.md`,
these are large, license-bearing binary assets (openWakeWord's pretrained
models ship under CC-BY-NC-SA-4.0 — noncommercial). To enable wake word:

1. Get `melspectrogram.onnx` and `embedding_model.onnx` (shared feature
   models) and the classifier `.onnx` for whichever phrase(s) you want, from
   the upstream project (`dscripka/openWakeWord` on GitHub; models are also
   mirrored on Hugging Face under `davidscripka/openwakeword`). Verify the
   current release/asset names yourself — they aren't pinned here.
2. Place all of them together in `src-tauri/resources/wakeword/` (see the
   README there — gitignored, not committed), or point
   `JARVOS_WAKEWORD_DIR` at a directory containing them.
3. Set `Config.wake_word` (Settings → Activation) to one of the supported
   phrases above.
4. Restart JarvOS. Settings → Diagnostics → "Wake word" should flip to OK.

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
desktop app (WebView2 has no built-in recognizer at all, so wake word was
simply unavailable there; only the browser dev preview had it). This tier is
the one JarvOS's own code can actually vouch for, and the first one that
works in the shipped desktop app.
