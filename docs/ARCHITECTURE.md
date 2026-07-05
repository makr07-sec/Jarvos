# Architecture — {{PROJECT_NAME}}

## One UI, three shells

```
                 frontend/ (Vite + React + TS)  ── builds to dist/
                   │              │              │
        ┌──────────┘              │              └───────────┐
        ▼                         ▼                          ▼
  Tauri (src-tauri/)      Capacitor (android/ios)      Web preview (dev/e2e)
  Rust + WebView          native WebView wrappers       browser
        │                         │
   desktop bundles          store binaries (fastlane)
        │                         │
        └──── optional ───────────┴──── HTTPS ──> backend/ FastAPI (sync/billing)
```

The same built SPA in `frontend/dist/` is loaded by every shell. Platform differences
(file system, notifications, biometrics) go through Tauri commands or Capacitor plugins —
keep them behind a thin runtime adapter so the React tree stays shared.

## Desktop (Tauri)

`src-tauri/` holds the Rust shell. `tauri.conf.json` points `frontendDist` at `../frontend/dist`
and runs the frontend's `dev`/`build` scripts. Rust commands (e.g. `greet`) are exposed via
`invoke_handler` and called from TS with `@tauri-apps/api`.

## Mobile (Capacitor)

`frontend/capacitor.config.ts` sets `webDir: "dist"`. Generate native projects with
`npx cap add android` / `npx cap add ios` (gitignored — regenerate from config). After each web
build: `npx cap sync`.

## Optional backend

`backend/` is the web-template FastAPI canon (`/health`, multi-stage Dockerfile, pyproject,
regression marker). Add it when you need server state, sync, or billing; otherwise delete it.

## Conventions

TypeScript strict, Conventional Commits, semantic-release driving platform builds via tags.
