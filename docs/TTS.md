# Spoken replies (TTS) and the local fallback (Piper)

JarvOS's text-to-speech has two tiers, tried in order by
[`frontend/src/audio/tts.ts`](../frontend/src/audio/tts.ts)'s exported `speak()`:

1. **The platform speech synthesizer** — restricted to on-device voices only.
   `SpeechSynthesisVoice.localService` is the spec-defined flag distinguishing
   an on-device voice from one backed by a remote synthesis service; every
   voice this tier can pick is filtered to `localService === true`. Most
   Windows installs ship at least one SAPI/OneCore voice (e.g. Microsoft
   David/Zira/Hazel), so this tier is enough on its own for most machines.
2. **Local (Piper, on-device)** — [`src-tauri/src/tts.rs`](../src-tauri/src/tts.rs)
   shells out to a bundled `piper` binary, used only when tier 1 has zero
   offline voices to offer (stripped-down or Server-core Windows images, or
   any install with voice packs removed).

Settings → About and the Diagnostics panel report which tier is active
(`ttsEngineLabel()`). If neither tier is available, JarvOS disables spoken
replies and relies on the on-screen caption — see `PRIVACY.md`; it never
falls back to a networked voice.

The owner-only conversation brings its own German voice, also Piper, downloaded in its Settings
section ([`ASSISTANT.md`](ASSISTANT.md)); nothing here changes for it.

## Installing the local fallback

Not bundled in this repository — the `piper` binary and its voice model are
large, GPL-3.0-licensed binary assets (upstream project:
[`OHF-Voice/piper1-gpl`](https://github.com/OHF-Voice/piper1-gpl), the
maintained fork of the original MIT `rhasspy/piper`, which is now archived).
To enable it:

1. Build or download a Piper CLI release for your platform. Name the binary
   `piper` (`piper.exe` on Windows), or point `JARVOS_PIPER_BIN` at whatever
   it's actually called.
2. Download a voice model — a matched `<voice>.onnx` / `<voice>.onnx.json`
   pair (community voices are commonly distributed via Hugging Face,
   `rhasspy/piper-voices`). Rename them to `voice.onnx` / `voice.onnx.json`,
   or point `JARVOS_PIPER_MODEL` at the `.onnx` file directly (its `.onnx.json`
   is expected alongside it).
3. Place all files in `src-tauri/resources/piper/` (see the README there —
   they're gitignored, not committed), or set the `JARVOS_PIPER_BIN` /
   `JARVOS_PIPER_MODEL` environment variables to their actual paths.
4. Restart JarvOS. Settings → Diagnostics → "Text-to-speech" should flip to
   OK with "Piper (on-device fallback)" once tier 1 has no offline voice to
   use.

## Verifying it actually stays local

`tts_speak` ([`src-tauri/src/tts.rs`](../src-tauri/src/tts.rs)) runs `piper`
against a temp WAV file, reads the synthesized audio back into memory, and
deletes the temp file immediately after — win or lose — before returning the
audio bytes to the webview for playback. Nothing is written anywhere else and
no network call is made; this matches the no-persisted-audio rule in spec
§11 and `docs/THREAT_MODEL.md`, and mirrors `stt_transcribe`'s guarantee in
`docs/STT.md`.

## Why this isn't bundled by default

Piper and its voice models are large, license-bearing assets (GPL-3.0) that
don't belong in this repository or the official installer. (`whisper.cpp`, by
contrast, is MIT and the Windows installer bundles it — see `docs/STT.md`;
Piper is only a fallback for the rare install without an offline OS voice.) JarvOS's own code only spawns a
prebuilt sidecar binary — no Piper build dependency is added to the Rust
crate — so shipping it is purely an opt-in, user-side step.
