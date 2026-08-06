# On-device speech-to-text (whisper.cpp)

JarvOS's speech-to-text has three tiers, tried in order by
[`frontend/src/audio/stt.ts`](../frontend/src/audio/stt.ts)'s exported `sttEngine`:

1. **Local (`whisper.cpp`, on-device)** — [`src-tauri/src/stt.rs`](../src-tauri/src/stt.rs)
   shells out to a bundled `whisper-cli` binary against a 16kHz mono WAV recorded in
   the webview. Zero network egress; this is the tier the spec's "on-device
   speech-to-text" requirement (§3 MVP) means, and the one that closes the gap
   described below.
2. **Web Speech** — the webview's built-in `SpeechRecognition`, used only when the
   local engine isn't installed. Whether it stays on-device depends on the
   platform's speech stack, not on JarvOS's code — see `PRIVACY.md`. Treat it as a
   fallback, not a substitute.
3. **Typed input** — when neither exists, `useJarvos` shows a typed command field
   instead (spec: keyboard fallback).

Settings → About and the Diagnostics panel report which tier is active
(`sttEngineLabel()`).

## Installing the local engine

Not bundled in this repository — `whisper-cli` and its model are large,
license-bearing binary assets. To enable it:

1. Build or download a `whisper.cpp` CLI release for your platform (upstream
   project: `ggml-org/whisper.cpp`). Name the binary `whisper-cli`
   (`whisper-cli.exe` on Windows) — some releases call it `main`; rename it to
   match, or point `JARVOS_WHISPER_BIN` at whatever it's actually called.
2. Download a GGML model, e.g. `ggml-base.en.bin` (English) or a multilingual
   variant if you use `Config.language` beyond `en`. Rename it to
   `ggml-base.en.bin`, or point `JARVOS_WHISPER_MODEL` at it directly.
3. Place both files in `src-tauri/resources/whisper/` (see the README there —
   they're gitignored, not committed), or set the `JARVOS_WHISPER_BIN` /
   `JARVOS_WHISPER_MODEL` environment variables to their actual paths.
4. Restart JarvOS. Settings → Diagnostics → "Speech-to-text engine" should flip
   to OK with "On-device (whisper.cpp)".

## Verifying it actually stays local

`stt_transcribe` ([`src-tauri/src/stt.rs`](../src-tauri/src/stt.rs)) writes the
recorded utterance to a temp WAV file, runs `whisper-cli` against it, and deletes
the temp file immediately after — win or lose — before returning the transcript to
the webview. Nothing is written anywhere else and no network call is made; this
matches the no-persisted-history rule in spec §11 and `docs/THREAT_MODEL.md`.

## Why this exists

The Web Speech tier's on-device-ness is a property of the browser/OS speech
stack JarvOS doesn't control (see `PRIVACY.md`'s note on speech recognition). The
local whisper.cpp tier is the one JarvOS's own code can actually vouch for.
