# NOTICE — Third-Party Licenses

JarvOS itself is MIT-licensed (see [LICENSE](LICENSE)). This file lists the
licenses of production third-party components it bundles: npm packages
shipped in the frontend build, and the Rust crates statically linked into
the Tauri desktop binary. It does **not** cover the local LLM you point
Ollama at — see [Ollama model license](#ollama-model-license) below.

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
| @capacitor/app | MIT |
| @capacitor/core | MIT |
| @fontsource/ibm-plex-mono | OFL-1.1 |
| @fontsource/space-grotesk | OFL-1.1 |
| @tauri-apps/api | Apache-2.0 OR MIT |
| react | MIT |
| react-dom | MIT |
| scheduler | MIT |
| tslib | 0BSD |

The two `@fontsource` packages bundle font files under the SIL Open Font
License 1.1, not MIT — OFL requires the font to keep its name/license if
redistributed unmodified, which is how JarvOS uses it (no modification).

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
| ort | 2.0.0-rc.13 | Apache-2.0 OR MIT |
| cpal | 0.18 | Apache-2.0 |

All are Apache-2.0/MIT (`cpal` is Apache-2.0–only), standard for the Rust
ecosystem; JarvOS bundles the dual-licensed ones under the MIT term.
`ort` binds to the ONNX Runtime shared library at runtime for the on-device
wake-word engine — see [docs/WAKEWORD.md](docs/WAKEWORD.md) for that
component's model-license caveats, which are separate from `ort`'s own
license above.

## Ollama model license

JarvOS ships no model weights. The local model you select in
**Settings → Model** is pulled by Ollama from whatever registry the user
configures, and carries **its own license set by that model's publisher**
(e.g. Llama, Gemma, Mistral, Qwen), independent of JarvOS's MIT license and
not covered by this file. Review that model's license — including any
acceptable-use or redistribution terms — before use, particularly for
commercial deployment. `ollama show <model> --license` prints it locally.
