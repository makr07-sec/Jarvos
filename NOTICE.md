# NOTICE — Third-Party Licenses

JarvOS itself is licensed under the PolyForm Noncommercial License 1.0.0, with commercial
licenses on request (contact@helveticlabs.org; see [LICENSE](LICENSE)). This file lists the
licenses of production third-party components it bundles: npm packages
shipped in the frontend build, the Rust crates statically linked into
the Tauri desktop binary, and the speech models and binaries the installers
carry (see [Bundled speech models and binaries](#bundled-speech-models-and-binaries)
— **the wake-word models are licensed for non-commercial use only**). It does
**not** cover the local LLM you point Ollama at — see
[Ollama model license](#ollama-model-license) below.

## npm production dependencies

Full machine-generated list: [licenses/npm-licenses.md](licenses/npm-licenses.md).
Regenerate it after any dependency change with:

```bash
cd frontend && npm run licenses
```

This runs [`license-checker`](https://www.npmjs.com/package/license-checker)
(`--production`) against `frontend/package.json` and writes a Markdown table
to `licenses/npm-licenses.md`. Summary as of the last regeneration:

| Package | License |
| --- | --- |
| @fontsource/ibm-plex-mono | OFL-1.1 |
| @fontsource/space-grotesk | OFL-1.1 |
| @tauri-apps/api | Apache-2.0 OR MIT |
| @tauri-apps/plugin-dialog | MIT OR Apache-2.0 |
| @tauri-apps/plugin-fs | MIT OR Apache-2.0 |
| @tauri-apps/plugin-process | MIT OR Apache-2.0 |
| @tauri-apps/plugin-updater | MIT OR Apache-2.0 |
| react | MIT |
| react-dom | MIT |
| scheduler | MIT |

The two `@fontsource` packages bundle font files under the SIL Open Font
License 1.1, not MIT — OFL requires the font to keep its name/license if
redistributed unmodified, which is how JarvOS uses it (no modification).
jarvos.app serves the same two fonts itself, unmodified, with their license texts
([`site/fonts/`](site/fonts)).

## Key Rust crates (`src-tauri/`)

`cargo-license` / `cargo about` need the MSVC linker to run and aren't
available on every dev machine used for this project, so the table below is
compiled by hand from `src-tauri/Cargo.toml` / `Cargo.lock` direct
dependencies rather than generated. For the full transitive dependency tree,
run one of those tools in CI where the Rust toolchain is guaranteed to link.

| Crate | Version | License |
| --- | --- | --- |
| tauri | 2.11.5 | Apache-2.0 OR MIT |
| tauri-build | 2.6.3 | Apache-2.0 OR MIT |
| tauri-plugin-single-instance | 2 | Apache-2.0 OR MIT |
| tauri-plugin-global-shortcut | 2.3.2 | Apache-2.0 OR MIT |
| tauri-plugin-notification | 2 | Apache-2.0 OR MIT |
| tauri-plugin-updater | 2 | Apache-2.0 OR MIT |
| tauri-plugin-process | 2 | Apache-2.0 OR MIT |
| tauri-plugin-dialog | 2 | Apache-2.0 OR MIT |
| tauri-plugin-fs | 2 | Apache-2.0 OR MIT |
| tauri-plugin-log | 2.9.0 | Apache-2.0 OR MIT |
| log | 0.4.33 | Apache-2.0 OR MIT |
| serde | 1.0.228 | Apache-2.0 OR MIT |
| serde_json | 1.0.150 | Apache-2.0 OR MIT |
| reqwest | 0.12.28 | Apache-2.0 OR MIT |
| chrono | 0.4 | Apache-2.0 OR MIT |
| ort | 2.0.0-rc.15 | Apache-2.0 OR MIT |
| cpal | 0.18 | Apache-2.0 |
| arboard | 3.7 | MIT OR Apache-2.0 |
| enigo | 0.6 | MIT |
| rustls | 0.23 | Apache-2.0 OR ISC OR MIT |

All are Apache-2.0/MIT (`cpal` is Apache-2.0–only), standard for the Rust
ecosystem; JarvOS bundles the dual-licensed ones under the MIT term.
`ort` links ONNX Runtime (MIT, Microsoft) statically into the desktop binary
for the on-device wake-word engine; the models that engine runs carry their
own, separate licence — see below. ONNX Runtime is built against the dynamic
Visual C++ runtime, so the Windows installer puts that runtime next to
`jarvos.exe` (listed below too).

## Bundled speech models and binaries

The installers ship these so speech works without installing anything and
without a download at runtime. They're fetched when a release is built by
[`scripts/fetch-speech-models.mjs`](scripts/fetch-speech-models.mjs), which
pins each one to an upstream version and SHA-256. They're included
unmodified, and each installer carries their licence texts next to them
(`whisper/LICENSE-*.txt`, `wakeword/LICENSE-openWakeWord-models.txt`,
`LICENSE-vcruntime.txt`).

| Component | Files | In | Version / source | License |
| --- | --- | --- | --- | --- |
| [whisper.cpp](https://github.com/ggml-org/whisper.cpp) | `whisper/whisper-cli.exe`, `whisper.dll`, `ggml*.dll` | Windows installer | v1.9.4, upstream's `whisper-bin-x64.zip` | MIT — Copyright (c) 2023-2026 The ggml authors |
| [whisper.cpp](https://github.com/ggml-org/whisper.cpp) | `whisper/whisper-cli` | macOS and Linux bundles | v1.9.4 (`927cfce`), built from upstream's source, unmodified | MIT — Copyright (c) 2023-2026 The ggml authors |
| [Whisper](https://github.com/openai/whisper) base.en model, GGML 5-bit quantized | `whisper/ggml-base.en-q5_1.bin` | every installer | [`ggerganov/whisper.cpp`](https://huggingface.co/ggerganov/whisper.cpp) @ `5359861` | MIT — Copyright (c) 2022 OpenAI |
| [Whisper](https://github.com/openai/whisper) base model (multilingual), GGML 5-bit quantized | `whisper/ggml-base-q5_1.bin` | every installer | [`ggerganov/whisper.cpp`](https://huggingface.co/ggerganov/whisper.cpp) @ `5359861` | MIT — Copyright (c) 2022 OpenAI |
| Microsoft Visual C++ runtime | `msvcp140.dll`, `msvcp140_1.dll`, `vcruntime140.dll`, `vcruntime140_1.dll` next to `jarvos.exe`; `whisper/msvcp140.dll`, `vcruntime140.dll`, `vcruntime140_1.dll`, `vcomp140.dll` | Windows installer | Visual Studio redistributable, 14.44 or newer | Microsoft Visual Studio license terms (distributable code), redistributed unmodified alongside the application |
| [openWakeWord](https://github.com/dscripka/openWakeWord) pretrained models | `wakeword/melspectrogram.onnx`, `embedding_model.onnx`, `hey_jarvis_v0.1.onnx`, `alexa_v0.1.onnx`, `hey_mycroft_v0.1.onnx`, `hey_rhasspy_v0.1.onnx` | every installer | v0.5.1 release | [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) — Copyright (c) David Scripka |

**The openWakeWord models are licensed for non-commercial use only**
(CC BY-NC-SA 4.0). openWakeWord's code is Apache-2.0; upstream puts its
pretrained models under the non-commercial licence because their training data
includes datasets with unknown or restrictive licences. That licence governs
those model files, not JarvOS: JarvOS's license and [EULA](EULA.md)
neither extend nor restrict it. If you use JarvOS commercially, turn the wake
word off (Settings → Activation) and use the global hotkey; speech recognition
(whisper.cpp, MIT) is unaffected.

- **Attribution:** the models are by David Scripka, from
  [openWakeWord v0.5.1](https://github.com/dscripka/openWakeWord/releases/tag/v0.5.1),
  licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/),
  and included unmodified. The installers carry the same notice as
  `wakeword/LICENSE-openWakeWord-models.txt`.
- **ShareAlike:** JarvOS ships the files unmodified and only runs them. Anyone
  who adapts the models (fine-tuning them, for example) has to share the
  adaptation under CC BY-NC-SA 4.0 as well.
- The embedding model is openWakeWord's re-implementation of Google's
  [speech_embedding](https://tfhub.dev/google/speech_embedding/1) (Apache-2.0).
  Upstream's licence statement covers all of its pretrained models, so JarvOS
  treats the two shared feature models (`melspectrogram.onnx`,
  `embedding_model.onnx`) as non-commercial too; the question is open upstream
  ([openWakeWord#348](https://github.com/dscripka/openWakeWord/issues/348)).
- `src-tauri/src/wakeword.rs` reimplements openWakeWord's streaming feature
  pipeline in Rust; openWakeWord's code is Apache-2.0, by David Scripka.

Details: [docs/STT.md](docs/STT.md), [docs/WAKEWORD.md](docs/WAKEWORD.md).

## Ollama model license

JarvOS ships no language-model weights (only the speech models listed above).
The local model you select in
**Settings → Model** is pulled by Ollama from whatever registry the user
configures, and carries **its own license set by that model's publisher**
(e.g. Llama, Gemma, Mistral, Qwen), independent of JarvOS's MIT license and
not covered by this file. Review that model's license — including any
acceptable-use or redistribution terms — before use, particularly for
commercial deployment. `ollama show <model> --license` prints it locally.
