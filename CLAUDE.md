# CLAUDE.md — JarvOS

Project memory for Claude sessions. Generated from `app-template`.

## What this is

JarvOS — a **local-first desktop voice assistant** whose entire interface is a single
reactive orb. Desktop via **Tauri** (Rust shell); desktop-only by design — the template's
Capacitor mobile shell and FastAPI backend were removed 2026-09-19. Core loop is fully
on-device: wake word/hotkey → on-device STT → local LLM (Ollama) intent resolution →
OS action dispatch (launch app / open URL / run registered script) → TTS reply.
No chat log, no history persistence, zero network egress (Ollama is localhost).
Spec: `handoff/JarvOS-spec.md`; visual reference: `handoff/Design/`.

## Tech stack

- **Shared frontend:** Vite + React + TypeScript (strict), Vitest, Playwright. In `frontend/`.
- **Desktop:** Tauri 2 (`src-tauri/`, Rust). Bundles for macOS/Windows/Linux.

## Layout

```
frontend/    Vite/React/TS SPA (the orb UI), e2e/
src-tauri/   Tauri desktop shell (Cargo.toml, tauri.conf.json, src/main.rs, icons/)
docs/        ARCHITECTURE, RUNBOOK, DEPLOYMENT, USER_GUIDE, IMPRINT
.github/     workflows/ (ci, codeql, desktop-release, pages, release, security), dependabot.yml
```

## Commands

```bash
cd frontend && npm ci
npm run dev            # web preview of the shared UI
npm run tauri:dev      # desktop (Tauri)
npm run typecheck && npm test && npm run e2e
# optional backend
cd backend && pip install -e ".[dev]" && pytest -m regression
```

## Release model

Push to `main` → `release.yml` (semantic-release) tags `vX.Y.Z` + CHANGELOG + GitHub Release.
The tag triggers `desktop-release.yml` (Tauri bundles). See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Conventions

- **Text is never cut off.** No `text-overflow: ellipsis`, `nowrap` or clipping on anything a
  person reads. Let it wrap (`overflow-wrap: anywhere` for URLs and paths) and check a 320px
  phone width, not only the desktop.
- Conventional Commits required. TypeScript strict; mypy strict (backend).
- Keep one shared frontend codebase for desktop + mobile; branch behavior at runtime, not by forking UI.
- Secrets only in CI / `.env`; never commit signing keys, keystores, or provisioning profiles.
