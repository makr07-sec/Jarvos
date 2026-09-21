# Runbook — JarvOS

## Build & run

| Target | Command |
|---|---|
| Web preview | `cd frontend && npm run dev` |
| Desktop (dev) | `npm run tauri:dev` |
| Desktop (bundle) | `npm run tauri:build` |

## Release

1. Merge to `main` → semantic-release tags `vX.Y.Z`.
2. Tag triggers `desktop-release.yml` — a draft GitHub Release with bundles for Windows, macOS, Linux.
   macOS/Linux bundles are named `*-preview.*` — `src-tauri/src/os.rs` only has a real
   `OsAdapter` for Windows, the others are stubs until those adapters land.
3. Promote: publish the GitHub Release draft.

## Common issues

| Symptom | Check | Fix |
|---|---|---|
| Tauri build fails on Linux | webkit2gtk deps | install `libwebkit2gtk-4.1-dev` etc. |

## Secrets

Signing lives in CI secrets only: `ANDROID_KEYSTORE`, `PLAY_JSON_KEY_FILE`,
`APP_STORE_CONNECT_API_KEY`, `MATCH_PASSWORD`. Never commit them.
