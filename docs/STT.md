# On-device speech-to-text (whisper.cpp)

JarvOS's speech-to-text has three tiers, tried in order by
[`frontend/src/audio/stt.ts`](../frontend/src/audio/stt.ts)'s exported `sttEngine`:

1. **Local (`whisper.cpp`, on-device)** — [`src-tauri/src/stt.rs`](../src-tauri/src/stt.rs)
   shells out to a bundled `whisper-cli` binary against a 16kHz mono WAV recorded in
   the webview. Zero network egress; this is the tier the spec's "on-device
   speech-to-text" requirement (§3 MVP) means. **Every installer includes it**
   (Windows, and the macOS and Linux previews) — nothing to install.
2. **Web Speech** — the webview's built-in `SpeechRecognition`, used only when the
   local engine isn't installed. Whether it stays on-device depends on the
   platform's speech stack, not on JarvOS's code — see `PRIVACY.md`. Treat it as a
   fallback, not a substitute: WebView2 (Windows) exposes the API, but it is
   backed by an online service and currently fails with a `network` error
   ([WebView2Feedback#5724](https://github.com/MicrosoftEdge/WebView2Feedback/issues/5724)).
3. **Typed input** — when neither exists, `useJarvos` shows a typed command field
   instead (spec: keyboard fallback).

The local tier stops recording by itself about a second after the last word
([`endpoint.ts`](../frontend/src/audio/endpoint.ts)); nine seconds is the most it records.
The owner-only conversation doesn't use these tiers but has its own recogniser
([`ASSISTANT.md`](ASSISTANT.md)).

Settings → About and the Diagnostics panel report which tier is active
(`sttEngineLabel()`). On a normal install it reads "On-device (whisper.cpp)".

## What the installer ships

| Platform | Speech-to-text engine |
| --- | --- |
| Windows (x64) | Bundled: whisper.cpp v1.9.4 (upstream's build) + `ggml-base.en-q5_1.bin` (English) + `ggml-base-q5_1.bin` (German, English + Deutsch) |
| macOS (Apple Silicon), Linux (x64) (preview builds) | Bundled: whisper.cpp v1.9.4 built from source by the release + the same two models |

On macOS and Linux the bundle holds one static `whisper-cli` (no libraries next to it)
built by `fetch-speech-models.mjs` from the pinned source archive of the same commit
(`927cfce`, SHA-256 checked): `-DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF`,
so it neither depends on the build machine's processor nor on libgomp. Linux turns on
AVX2, FMA, F16C and BMI2 by name, which most x86-64 processors since 2013 have; on one
without them (some Pentium, Celeron and Atom models) `stt.rs` counts the bundled engine as
missing, and JarvOS takes typed commands. macOS builds for arm64 with Accelerate and
without Metal. `desktop-release.yml` then checks that the copy inside every finished
bundle (.app, .deb, .rpm, .AppImage) transcribes a test clip. If that build or its test
clip fails on the release runner, the preview bundle goes out without the engine and
the run shows a warning; JarvOS then takes typed commands there. When the macOS
bundle is signed, desktop-release.yml signs `whisper-cli` too, since notarization
refuses an unsigned executable inside the app.

On Windows the installer puts these into `whisper\` in the install folder (Tauri's
resource directory):

| File(s) | What | Source (pinned) | Licence |
| --- | --- | --- | --- |
| `whisper-cli.exe`, `whisper.dll`, `ggml.dll`, `ggml-base.dll`, `ggml-cpu-*.dll` | whisper.cpp CLI and libraries; ggml loads the CPU backend variant that fits the processor | `whisper-bin-x64.zip` from the [`b5130` release](https://github.com/ggml-org/whisper.cpp/releases/tag/b5130) (= v1.9.4, commit `927cfce`) | MIT |
| `ggml-base.en-q5_1.bin` (57 MiB) | Whisper base.en, GGML, 5-bit quantized | [`ggerganov/whisper.cpp`](https://huggingface.co/ggerganov/whisper.cpp) on Hugging Face, commit `5359861` | MIT (OpenAI) |
| `ggml-base-q5_1.bin` (57 MiB) | Whisper base (multilingual), GGML, 5-bit quantized | same, commit `5359861` | MIT (OpenAI) |
| `msvcp140.dll`, `vcruntime140.dll`, `vcruntime140_1.dll`, `vcomp140.dll` | Microsoft Visual C++ runtime, which upstream's binaries link against | The release runner's Visual Studio redistributable folder (14.44 or newer) | Microsoft redistributable |

The binaries and the model are fetched when the release is built, not at runtime:
`desktop-release.yml` runs
[`scripts/fetch-speech-models.mjs`](../scripts/fetch-speech-models.mjs) before
`tauri build`. The script holds the pinned URLs and SHA-256 hashes, refuses any
download whose hash differs, and on Windows transcribes a test clip with the result
(`--smoke-test`) before the build starts. Licence texts ship next to the files
(`LICENSE-*.txt`); see also [`NOTICE.md`](../NOTICE.md).

The Visual C++ runtime sits next to `whisper-cli.exe` ("app-local" deployment, which
Microsoft supports) because the CLI is built against the dynamic runtime: without it,
speech recognition would depend on which runtime version the PC happens to have, and
binaries built with the 14.40+ toolset crash on older runtimes. `jarvos.exe` needs the
runtime too (the ONNX Runtime inside it imports `MSVCP140.dll`), so the installer puts
a second copy (`msvcp140.dll`, `msvcp140_1.dll`, `vcruntime140.dll`,
`vcruntime140_1.dll`) next to `jarvos.exe` via `src-tauri/tauri.windows.conf.json`;
Windows looks for a program's DLLs in that program's own folder first and then in the
system folders, which on a clean PC don't have them, so each executable needs its own
copy.
`desktop-release.yml` unpacks both installers and checks this with
[`scripts/check-windows-runtime.mjs`](../scripts/check-windows-runtime.mjs).

## Why `ggml-base.en-q5_1`

The smallest model that still holds up with a microphone in a real room. Measured
(2026-10) with whisper.cpp v1.9.4 and the exact command line `stt.rs` uses, on 30
commands ("open spotify", "launch visual studio code", "set a timer for ten
minutes", …) spoken by three Windows text-to-speech voices, once clean and once with
background noise mixed in at 5 dB SNR. Word error rate:

| Model | Size | Clean | Noisy | Time per command* |
| --- | --- | --- | --- | --- |
| `ggml-tiny.en-q5_1` | 31 MiB | 2.4% | 29.4% | ~2 s |
| `ggml-tiny.en` | 74 MiB | 4.0% | 27.8% | ~2 s |
| **`ggml-base.en-q5_1`** | **57 MiB** | **4.0%** | **20.6%** | ~3 s |
| `ggml-base.en` | 141 MiB | 5.6% | 18.3% | ~3.5 s |

\* Process start to transcript on a 12-thread laptop CPU (whisper-cli's default 4
threads). Most of it is the encoder, which always processes a 30-second window.
Synthetic voices and noise are a stand-in for real recordings: the ranking is the
useful part, not the absolute numbers.

On clean speech every candidate is fine; with noise the tiny models garble about
three words in ten ("open spotify" became "open's pretty cool"), which the intent
step can't recover from. base.en-q5_1 gets nearly all of the full base model's
accuracy at 40% of its size, and is smaller than the unquantized tiny model. The
small model (465 MiB) and up would multiply the installer for little gain on short
commands. It is English-only; German and "English + Deutsch" use the multilingual
model below.

## German, and English + Deutsch: `ggml-base-q5_1`

The language setting picks the model: *English* uses base.en above; *Deutsch*, *English +
Deutsch* (`-l auto`) and French/Italian use the multilingual `ggml-base-q5_1`. With
*English + Deutsch*, whisper.cpp detects the language of each command; `stt.rs` reads it from
the `-oj` JSON file (deleted right after, like the audio) and hands it to the frontend, which
answers in that language. A detected language that is neither English nor German (a short
Swiss German command can read as Dutch) is transcribed again as German.

Measured 2026-11-12 with whisper.cpp v1.9.4, `-t 4`, on 12 English and 12 German commands
("öffne den Editor", "zeig mir den Zürcher Hauptbahnhof auf der Karte", "was sind fünfzehn
Prozent von achtzig", "ja", "nein", …) spoken by Piper voices (`en_US-lessac`,
`de_DE-thorsten`), clean and with white noise at 10 dB SNR, `-l auto`. Word error rate, and
seconds per command in a 4-core Linux container (process start to transcript):

| Model | Size | EN clean | DE clean | EN noisy | DE noisy | Language right | Time |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `ggml-base.en-q5_1` (`-l en`) | 57 MiB | 9% | — | 18% | — | — | ~2 s |
| **`ggml-base-q5_1`** | **57 MiB** | **11%** | **26%** | **22%** | **69%** | **23/24** | **~3.5 s** |
| `ggml-small-q5_1` | 181 MiB | 7% | 15% | 11% | 44% | 23/24 | ~13 s |

small is clearly more accurate in German, and even in English, but three to four times
slower: a voice command that takes 13 s to transcribe is not usable. A shorter audio window
(`-ac 768` / `-ac 512`) brought small only to ~8–9 s and cost accuracy, so `stt.rs` keeps the
default window. base's errors on clean German are mostly in names and compound words ("von
Dürrezepten" for "Fondue-Rezepten", "Sportefie" for "Spotify"), which the intent step often
still understands; in a noisy room German suffers much more than English. The one wrong
language was a lone "ja", heard as English "Yeah", which still counts as yes.

Without the on-device engine (a damaged install, or a preview whose engine build failed), the browser recognizer can't detect
the language: with *English + Deutsch* it listens in the system language, and the frontend
guesses the reply language from the words.

For better German at the cost of speed, put `ggml-small-q5_1.bin` (from the same Hugging Face
repository) into the `whisper\` folder next to the bundled models: `stt.rs` prefers it for
every language except English. Synthetic voices and noise are a stand-in for real
recordings; the ranking is the useful part, not the absolute numbers.

## Where `stt.rs` looks

For each of the binary and the model, the first hit wins:

1. `JARVOS_WHISPER_BIN` / `JARVOS_WHISPER_MODEL`, when the variable names an
   existing file — an explicit override, e.g. a multilingual or larger model.
2. The resource directory's `whisper/` folder. For English: the bundled
   `ggml-base.en-q5_1.bin` first, then `ggml-base.en.bin` (the name earlier versions of
   this guide had you install by hand), then the multilingual model. For every other
   language and "auto": `ggml-small-q5_1.bin` if you added it, then the bundled
   `ggml-base-q5_1.bin`; an older install without a multilingual model transcribes
   English. The binary is `whisper-cli.exe` (`whisper-cli` elsewhere).

If either is missing, `stt_status` reports `available: false` with a hint, and the
fallback tiers above apply. On Windows that only happens when the install is damaged
— reinstall.

## Installing it by hand (another platform, or a different model)

1. Build or download a `whisper.cpp` CLI for your platform (upstream project:
   `ggml-org/whisper.cpp`).
   Name it `whisper-cli` (`whisper-cli.exe` on Windows), or point
   `JARVOS_WHISPER_BIN` at whatever it's called.
2. Download a GGML model, e.g. `ggml-base.en-q5_1.bin`, or a multilingual one if you
   use `Config.language` beyond `en`. Point `JARVOS_WHISPER_MODEL` at it, or name it
   `ggml-base.en-q5_1.bin` and put it next to the binary.
3. Put both in the app's resource folder under `whisper/`, or set the environment
   variables to their paths.
4. Restart JarvOS. Settings → Diagnostics → "Speech-to-text engine" should flip to
   OK with "On-device (whisper.cpp)".

For development, `node scripts/fetch-speech-models.mjs` fills
`src-tauri/resources/whisper/` with exactly what this platform's installer ships (on
macOS and Linux it needs `cmake` and a C++ compiler); `tauri dev` and `tauri build` pick
it up from there.

## Verifying it actually stays local

`stt_transcribe` ([`src-tauri/src/stt.rs`](../src-tauri/src/stt.rs)) writes the
recorded utterance to a temp WAV file, runs `whisper-cli` against it, and deletes
the temp file immediately after — win or lose — before returning the transcript to
the webview. Nothing is written anywhere else and no network call is made; this
matches the no-persisted-history rule in spec §11 and `docs/THREAT_MODEL.md`. The
model is part of the installer, so nothing is downloaded at runtime either.

## Why this exists

The Web Speech tier's on-device-ness is a property of the browser/OS speech
stack JarvOS doesn't control (see `PRIVACY.md`'s note on speech recognition). The
local whisper.cpp tier is the one JarvOS's own code can actually vouch for.
