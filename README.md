# app-template

Canonical starter for a HelveticLabs **desktop *and* mobile app** from one shared React/TS
codebase: **Tauri** (desktop) + **Capacitor** (mobile), with an optional FastAPI backend
(web-template canon) for sync/billing. Full CI + semantic-release-driven platform releases.

## What you get

- `frontend/` — shared Vite + React + **TypeScript (strict)** UI (Vitest + Playwright).
- `src-tauri/` — Tauri 2 desktop shell → macOS / Windows / Linux bundles.
- `frontend/capacitor.config.ts` + `fastlane/` — mobile (Android/iOS) → Play / TestFlight.
- `backend/` — **optional** FastAPI (`/health`, Dockerfile, pyproject). Delete if fully local.
- `.github/workflows/` — `ci`, `release` (semantic-release), `desktop-release`, `android-release`, `ios-release`, `security`; `dependabot.yml`.

## How to instantiate

### Base setup

- Create the repo under `makr07-sec`; copy this template in.
- Replace placeholders `{{PROJECT_NAME}}` (lowercase id), `{{DOMAIN}}` (if using the backend), `{{PORT}}`:

  ```bash
  grep -rl '{{PROJECT_NAME}}' . | xargs sed -i 's/{{PROJECT_NAME}}/myapp/g'
  ```

- Frontend: `cd frontend && npm install && npm run typecheck && npm test` (commit `package-lock.json`).

### Desktop path (Tauri)

- Install Rust (`rustup`) + platform deps (see `desktop-release.yml`).
- `npm run tauri:dev` to run; `npm run tauri:build` to bundle.
- Icons: `npm run tauri icon path/to/icon-1024.png`.
- Desktop signing certs → CI secrets (macOS notarization, Windows code-sign).

### Mobile path (Capacitor)

- `npm run build && npx cap add android && npx cap add ios && npx cap sync`.
- App icons/splash via `@capacitor/assets`; store metadata in `docs/STORE_LISTING.md`.
- Fill `fastlane/Appfile`; add `ANDROID_KEYSTORE`, `PLAY_JSON_KEY_FILE`, `APP_STORE_CONNECT_API_KEY`, `MATCH_PASSWORD` to CI secrets.

### Optional backend

- Keep `backend/` and wire web-template's `deploy.yml` (GHCR + compose on the VPS), or delete `backend/` for a fully local app.

## Release model

Push to `main` → semantic-release tags `vX.Y.Z` → that tag triggers desktop + Android + iOS
builds. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) and [CLAUDE.md](CLAUDE.md).

> Native `android/` and `ios/` projects are generated (gitignored) — regenerate from
> `capacitor.config.ts` with `npx cap add`. The template ships everything else ready to go.
