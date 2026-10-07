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
   macOS/Linux bundles are named `*-preview.*` — they don't bundle the whisper.cpp STT
   engine yet ([STT.md](STT.md)); only the Windows installer ships the full voice loop.
3. Promote: publish the GitHub Release draft. `dl-publish.yml` then mirrors it to the public
   `jarvos-downloads` repo, which the site and the in-app updater read.

## Common issues

| Symptom | Check | Fix |
|---|---|---|
| Tauri build fails on Linux | webkit2gtk deps | install `libwebkit2gtk-4.1-dev` etc. |

## Secrets

Signing and publishing live in CI secrets only: `TAURI_SIGNING_PRIVATE_KEY` (+ `_PASSWORD`),
the five `APPLE_*` secrets, `WINDOWS_CERTIFICATE` (+ `_PASSWORD`) once a certificate exists,
`DOWNLOADS_REPO_TOKEN`, `RELEASE_TOKEN` and the `VERCEL_*` trio for the landing page. Never
commit them. Setup: [CODE_SIGNING.md](CODE_SIGNING.md), [DEPLOYMENT.md](DEPLOYMENT.md).
