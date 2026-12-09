# JarvOS

A **local-first desktop voice assistant** whose entire interface is a single living orb.
Summon it by wake word or global hotkey, speak a request, and a **local LLM** (Ollama)
resolves your intent and executes real actions on your machine — launching apps, opening
dashboards, running registered scripts — while speaking a reply back. The core loop
(speech → reasoning → dispatch → voice) runs entirely on-device: zero network egress,
no telemetry, no chat log, no history. The optional exceptions are the SignalForge inbox
("remember that ...", needs your own API key and sends only that sentence) and Claude as the
reasoning core (off by default, needs your own Anthropic API key; it gets no tools and every
action still passes the allowlist). Outside that
loop, the app checks for updates at launch and on request, which reveals your IP address to
GitHub; see
[`PRIVACY.md`](PRIVACY.md).

Spec: [`handoff/JarvOS-spec.md`](handoff/JarvOS-spec.md) · Design:
[`handoff/Design/`](handoff/Design/) — one orb, nine states, zero clutter. Using it day
to day? See the [User Guide](docs/USER_GUIDE.md). Privacy:
[`PRIVACY.md`](PRIVACY.md) · Security: [`SECURITY.md`](SECURITY.md) · Community:
[`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).

![JarvOS orb states — all 9 real, captured live from the running app: Idle, Wake, Listening, Thinking, Executing, Speaking, Success, Error, and Awaiting, each with its own color and motion signature](docs/media/orb-states-screenshot.png)

_[Watch a full voice-loop run](docs/media/orb-demo.webm) (wake → listening → thinking →
executing → speaking → success, plus a clarify and a rejected command) · individual state
captures live in [`docs/media/`](docs/media/) (`orb-idle.png`, `orb-wake.png`, …)._

## How it works

- **Orb overlay** (Tauri, full-screen, always-on-top, chrome-free): a canvas-rendered
  plasma orb with 9 visual states — Idle, Wake, Listening, Thinking, Executing, Speaking,
  Success, Error, Awaiting — each with its own color, motion signature, and caption.
- **Voice pipeline**: wake word / hotkey → on-device STT → structured intent from the
  local model (Ollama structured outputs, never free-text parsing) → allowlist/policy
  check → OS dispatch → TTS reply.
- **Skills**: a CRUD registry (Settings → Skills) of `launch_app` / `open_url` /
  `run_script` actions — the allowlist is the permission surface. Strict mode rejects
  anything unregistered; prompt mode asks for a voice confirmation.
- **Daemon**: lives in the system tray; the overlay dissolves back to the tray on Esc,
  click-away, or when done.

## Requirements

- Windows for the full voice loop. macOS (Apple Silicon) and Linux builds are previews:
  they bundle the same on-device speech-to-text ([docs/STT.md](docs/STT.md)) but are less
  tested
- [Ollama](https://ollama.com) running locally with at least one model pulled
  (e.g. `ollama pull llama3.2`), reachable at `http://127.0.0.1:11434`
- Rust toolchain + Node 24 (`frontend/.nvmrc`) for building

## Run it

```bash
node scripts/fetch-speech-models.mjs   # speech models the installers bundle (~73 MiB on Windows, pinned + SHA-256 checked)
cd frontend && npm ci
npm run tauri:dev      # desktop app (orb overlay + tray + hotkey: Ctrl+Shift+J)
npm run dev            # browser preview of the shared UI (limited: URLs only)
```

The installers ship the speech models (whisper.cpp and the wake-word models, on Windows,
macOS and Linux); a source checkout needs the first line to get the same files — see
[docs/STT.md](docs/STT.md) and [docs/WAKEWORD.md](docs/WAKEWORD.md).

Then pick your model in tray → Settings → Model, and say the wake word ("jarvis") or hit
the hotkey.

## Develop

```bash
cd frontend
npm run typecheck && npm test   # TS strict + vitest (state machine, intent policy, dispatch)
npm run e2e                     # Playwright against the web preview
npm run tauri:build             # desktop bundles
```

Configuration is env-free at runtime; `VITE_OLLAMA_BASE_URL` (see `.env.example`)
overrides the local Ollama address at build time. All user settings (wake word, hotkey,
devices, model, permissions, skills, accessibility) live in the Settings window and
persist to a single local JSON document.

## Layout

```text
frontend/    Vite/React/TS SPA — orb renderer, state machine, voice pipeline, settings
src-tauri/   Tauri 2 shell — tray daemon, global hotkey, overlay/settings windows, OS dispatch
handoff/     product spec + design references (source of truth)
scripts/     release helpers — speech-model fetch, Windows runtime check, download mirror
site/        static landing page (jarvos.app)
docs/        architecture, runbook, deployment, user guide, speech engines, code signing
```

## License

JarvOS, the app and its source, is free for personal use, study, research, hobby projects and
noncommercial organisations (charities, schools, public bodies) under the
[PolyForm Noncommercial License 1.0.0](LICENSE). The compiled app is covered by the
[EULA](EULA.md); bundled third-party parts keep their own licenses ([NOTICE.md](NOTICE.md)).

Using JarvOS **for a business** — at work in a company, or for paid client work — needs a
commercial license. Write to [contact@helveticlabs.org](mailto:contact@helveticlabs.org).

JarvOS 1.14.0 and earlier were distributed under the previous terms (MIT for the source, an
EULA that allowed commercial use); copies of those versions keep them. Updating to 1.14.1 or
later moves you to the new terms, so a business that has no commercial license yet stays on
1.14.0 (turn off automatic updates) until it has one.

## Release model

Push to `main` → `release.yml` (semantic-release) tags `vX.Y.Z` → the tag triggers
`desktop-release.yml` (Tauri bundles). See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
