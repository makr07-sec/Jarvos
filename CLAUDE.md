# CLAUDE.md — JarvOS

Project memory for Claude sessions. Generated from `app-template`.

## What this is

JarvOS — a **local-first desktop voice assistant** whose entire interface is a single
reactive orb. Desktop via **Tauri** (Rust shell); the Capacitor mobile shell from the
template is retained but unused (the product is desktop-only). Core loop is fully
on-device: wake word/hotkey → on-device STT → local LLM (Ollama) intent resolution →
OS action dispatch (launch app / open URL / run registered script) → TTS reply.
No chat log, no history persistence, zero network egress (Ollama is localhost).
Spec: `handoff/JarvOS-spec.md`; visual reference: `handoff/Design/`.

## Tech stack

- **Shared frontend:** Vite + React + TypeScript (strict), Vitest, Playwright. In `frontend/`.
- **Desktop:** Tauri 2 (`src-tauri/`, Rust). Bundles for macOS/Windows/Linux.
- **Mobile:** Capacitor 6 (`frontend/capacitor.config.ts`; native `android/`/`ios/` generated via `npx cap add`). fastlane lanes in `fastlane/`.
- **Backend (optional):** FastAPI, Python 3.12, `backend/` — same canon as web-template. Delete if fully local.

## Layout

```
frontend/    shared Vite/React/TS SPA + capacitor.config.ts, e2e/
src-tauri/   Tauri desktop shell (Cargo.toml, tauri.conf.json, src/main.rs, icons/)
backend/     OPTIONAL FastAPI (src/app/, Dockerfile, pyproject.toml)
fastlane/    Fastfile + Appfile for store uploads
docs/        ARCHITECTURE, RUNBOOK, DEPLOYMENT, STORE_LISTING
.github/     workflows/ (ci, desktop-release, android-release, ios-release, release, security), dependabot.yml
```

## Commands

```bash
cd frontend && npm ci
npm run dev            # web preview of the shared UI
npm run tauri:dev      # desktop (Tauri)
npm run build && npx cap sync && npm run cap:android   # mobile (Android)
npm run typecheck && npm test && npm run e2e
# optional backend
cd backend && pip install -e ".[dev]" && pytest -m regression
```

## Release model

Push to `main` → `release.yml` (semantic-release) tags `vX.Y.Z` + CHANGELOG + GitHub Release.
The tag triggers `desktop-release.yml` (Tauri bundles), `android-release.yml` and
`ios-release.yml` (fastlane → Play / TestFlight). See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Conventions

- Conventional Commits required. TypeScript strict; mypy strict (backend).
- Keep one shared frontend codebase for desktop + mobile; branch behavior at runtime, not by forking UI.
- Secrets only in CI / `.env`; never commit signing keys, keystores, or provisioning profiles.
