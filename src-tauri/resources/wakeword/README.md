# On-device wake word (openWakeWord)

JarvOS's on-device wake-word engine (`frontend/src/audio/wakeword.ts`'s
native path, backed by `src-tauri/src/wakeword.rs`) looks for three ONNX
files in this directory at runtime:

- `melspectrogram.onnx` — shared feature extractor
- `embedding_model.onnx` — shared embedding model
- one classifier per supported phrase, e.g. `hey_jarvis_v0.1.onnx`,
  `alexa_v0.1.onnx`, `hey_mycroft_v0.1.onnx`, `hey_rhasspy_v0.1.onnx`

None are checked into this repository — they're large, non-commercially
licensed binary assets (openWakeWord's pretrained models ship under
CC-BY-NC-SA-4.0). See [`docs/WAKEWORD.md`](../../../docs/WAKEWORD.md) for
where to get them and which phrases each classifier corresponds to. Until
the melspectrogram/embedding models and the classifier for the configured
`config.wake_word` are all present, `wakeword_check_phrase` reports
`modelInstalled: false` and `wakeword_start` fails with an actionable error;
Settings → Activation surfaces this and falls back to the global hotkey.

You can also point at a directory anywhere on disk instead of using this
one, via the `JARVOS_WAKEWORD_DIR` environment variable.

Only a fixed catalog of phrases is supported at all — openWakeWord ships one
trained acoustic model per phrase, not a phrase-independent recognizer.
`wakeword_check_phrase`'s `candidates` list (surfaced in Settings) is the
authoritative set; see `SUPPORTED_PHRASES` in `src-tauri/src/wakeword.rs`.
