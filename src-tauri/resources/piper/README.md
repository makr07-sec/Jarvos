# Local TTS fallback (Piper)

JarvOS's optional on-device TTS fallback (`frontend/src/audio/tts.ts`'s local
engine, backed by `src-tauri/src/tts.rs`) looks for these files in this
directory at runtime:

- `piper` (`piper.exe` on Windows) — a Piper CLI build
- `voice.onnx` — a Piper voice model
- `voice.onnx.json` — that model's matching config file (Piper won't run
  without it)

None are checked into this repository — they're large, GPL-3.0-licensed
binary assets, same reasoning as `resources/whisper/`. See
[`docs/TTS.md`](../../../docs/TTS.md) for where to get them. Until all three
are present, `tts_status` reports `available: false` and JarvOS only speaks
through whatever offline voice the OS/webview already exposes (or stays
silent/caption-only if there is none — see `PRIVACY.md`).

You can also point at files anywhere on disk instead of using this
directory, via the `JARVOS_PIPER_BIN` / `JARVOS_PIPER_MODEL` environment
variables (the `.onnx.json` config is still expected alongside whatever
`JARVOS_PIPER_MODEL` points at).
