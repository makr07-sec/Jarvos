# Local speech-to-text (whisper.cpp)

JarvOS's on-device STT engine (`frontend/src/audio/stt.ts`'s local engine,
backed by `src-tauri/src/stt.rs`) runs from this directory. In the Windows
installer it holds:

- `whisper-cli.exe` plus `whisper.dll`, `ggml.dll`, `ggml-base.dll` and the
  `ggml-cpu-*.dll` backends — whisper.cpp v1.9.4, upstream's Windows build
- `ggml-base.en-q5_1.bin` — the Whisper base.en model, 5-bit quantized
- `msvcp140.dll`, `vcruntime140.dll`, `vcruntime140_1.dll`, `vcomp140.dll` —
  the Microsoft Visual C++ runtime whisper.cpp is built against, shipped
  app-local so the CLI doesn't depend on what the PC has installed
- `LICENSE-whisper.cpp.txt`, `LICENSE-whisper-model.txt` — their licences (MIT)

None of the binaries or the model are committed — `.gitignore` keeps them
out. `desktop-release.yml` runs `node scripts/fetch-speech-models.mjs` before
`tauri build`, which downloads each file from its pinned upstream release,
checks its SHA-256 and puts it here; run the same command for a local build.
Nothing is downloaded at runtime. See [`docs/STT.md`](../../../docs/STT.md).

The macOS and Linux preview bundles hold one static `whisper-cli` instead,
built from the same whisper.cpp version's source by the release, and the same
models. Until the binary and a model are both present, `stt_status` reports
`available: false` and JarvOS falls back to the webview's Web Speech
recognizer (or typed input, where neither exists).

`stt.rs` looks for `ggml-base.en-q5_1.bin` first, then `ggml-base.en.bin`
(the name a manual install used). To use a different binary or model, point
the `JARVOS_WHISPER_BIN` / `JARVOS_WHISPER_MODEL` environment variables at
it — both are checked for existence before use and win over this directory.
