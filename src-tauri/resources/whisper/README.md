# Local speech-to-text (whisper.cpp)

JarvOS's on-device STT engine (`frontend/src/audio/stt.ts`'s local engine,
backed by `src-tauri/src/stt.rs`) looks for two files in this directory at
runtime:

- `whisper-cli` (`whisper-cli.exe` on Windows) — a whisper.cpp CLI build
- `ggml-base.en.bin` — a whisper.cpp GGML model

Neither is checked into this repository — they're large, license-bearing
binary assets. See [`docs/STT.md`](../../../docs/STT.md) for where to get
them and how to verify the setup. Until both are present, `stt_status`
reports `available: false` and JarvOS falls back to the webview's Web
Speech recognizer (or typed input, where neither exists).

You can also point at files anywhere on disk instead of using this
directory, via the `JARVOS_WHISPER_BIN` / `JARVOS_WHISPER_MODEL`
environment variables — both are checked for existence before use.
