# CLAUDE.md — {{PROJECT_NAME}}

Project memory for Claude sessions. Generated from `app-template`.

## What this is

{{PROJECT_NAME}} — a **desktop + mobile app** sharing one React/TS frontend.
Desktop via **Tauri** (Rust shell), mobile via **Capacitor** (Android/iOS). Optional FastAPI
backend for sync/billing.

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
