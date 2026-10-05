# On-device wake word (openWakeWord)

JarvOS's on-device wake-word engine (`frontend/src/audio/wakeword.ts`'s
native path, backed by `src-tauri/src/wakeword.rs`) reads its ONNX models
from this directory. Every installer (Windows, macOS, Linux) holds the
openWakeWord v0.5.1 models:

- `melspectrogram.onnx` — shared feature extractor
- `embedding_model.onnx` — shared embedding model
- one classifier per supported phrase: `hey_jarvis_v0.1.onnx` (also used
  for plain "jarvis"), `alexa_v0.1.onnx`, `hey_mycroft_v0.1.onnx`,
  `hey_rhasspy_v0.1.onnx`
- `LICENSE-openWakeWord-models.txt` — their licence. The models are
  CC BY-NC-SA 4.0: **non-commercial use only**, unlike JarvOS itself.

The models aren't committed — `.gitignore` keeps them out.
`desktop-release.yml` runs `node scripts/fetch-speech-models.mjs` before
`tauri build`, which downloads each file from the pinned upstream release,
checks its SHA-256 and puts it here; run the same command for a local
build. Nothing is downloaded at runtime. See
[`docs/WAKEWORD.md`](../../../docs/WAKEWORD.md).

If the melspectrogram/embedding models or the classifier for the configured
`config.wake_word` are missing, `wakeword_check_phrase` reports
`modelInstalled: false` and `wakeword_start` fails with an actionable error;
Settings → Activation surfaces this and the global hotkey still works.

You can also point at a directory anywhere on disk via the
`JARVOS_WAKEWORD_DIR` environment variable. It is tried first, and used
when it holds all three files the configured phrase needs; otherwise this
directory is.

Only a fixed catalog of phrases is supported at all — openWakeWord ships one
trained acoustic model per phrase, not a phrase-independent recognizer.
`wakeword_check_phrase`'s `candidates` list (surfaced in Settings) is the
authoritative set; see `SUPPORTED_PHRASES` in `src-tauri/src/wakeword.rs`.
