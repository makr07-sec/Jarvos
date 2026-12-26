# Architecture — JarvOS

## One UI, three shells

```
                 frontend/ (Vite + React + TS)  ── builds to dist/
                   │                                    │
        ┌──────────┘                                    └───────────┐
        ▼                                                           ▼
  Tauri (src-tauri/)                                    Web preview (dev/e2e)
  Rust + WebView                                        browser
        │
   desktop bundles          no server — Ollama is localhost
```

The built SPA in `frontend/dist/` is loaded by the Tauri shell. Platform access (global
hotkey, audio capture, process launch) goes through Tauri commands behind a thin runtime
adapter, so the React tree stays testable in a plain browser.

## Desktop (Tauri)

`src-tauri/` holds the Rust shell. `tauri.conf.json` points `frontendDist` at `../frontend/dist`
and runs the frontend's `dev`/`build` scripts. Rust commands (e.g. `greet`) are exposed via
`invoke_handler` and called from TS with `@tauri-apps/api`.

## No backend, no mobile shell

JarvOS is desktop-only and fully local. The template's Capacitor mobile shell, `fastlane/`,
the android/ios release workflows and the optional FastAPI `backend/` were removed on
2026-09-19 — the product has no server side, and the core loop must not grow one: zero
network egress is the promise the whole design rests on. The single, opt-in exception in that
loop is
the SignalForge inbox (`src-tauri/src/inbox.rs`): it only fires when the user pasted an
API key, and sends one note, or the topic words of a notes search, to `api.signalforge.it.com`. Outside the core loop, the updater
fetches a manifest from GitHub at launch and on request. Its entries are signed, and the request
carries no user data beyond the IP address.

The spoken conversation with Claude is behind the owner code and has its own document:
[`ASSISTANT.md`](ASSISTANT.md).

## Conventions

TypeScript strict, Conventional Commits, semantic-release driving platform builds via tags.
