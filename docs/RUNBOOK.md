# Runbook — JarvOS

## Build & run

| Target | Command |
|---|---|
| Web preview | `cd frontend && npm run dev` |
| Desktop (dev) | `npm run tauri:dev` |
| Desktop (bundle) | `npm run tauri:build` |
| Android | `npm run build && npx cap sync android && npm run cap:android` |
| iOS | `npm run build && npx cap sync ios && npm run cap:ios` |

## Release

1. Merge to `main` → semantic-release tags `vX.Y.Z`.
2. Tag triggers `desktop-release.yml` (draft GitHub Release with bundles for Windows, macOS, Linux),
   `android-release.yml` (Play internal), `ios-release.yml` (TestFlight).
   macOS/Linux bundles are named `*-preview.*` — `src-tauri/src/os.rs` only has a real
   `OsAdapter` for Windows, the others are stubs until those adapters land.
3. Promote: publish the GitHub Release draft; `fastlane android production`; submit the iOS build.

## Common issues

| Symptom | Check | Fix |
|---|---|---|
| Tauri build fails on Linux | webkit2gtk deps | install `libwebkit2gtk-4.1-dev` etc. |
| `cap sync` errors | native project exists? | `npx cap add android`/`ios` first |
| White screen in shell | `base: "./"` in vite.config + `webDir: dist` | rebuild + `cap sync` |
| Store rejection | `docs/STORE_LISTING.md` checklist | fix metadata/privacy, resubmit |

## Secrets

Signing lives in CI secrets only: `ANDROID_KEYSTORE`, `PLAY_JSON_KEY_FILE`,
`APP_STORE_CONNECT_API_KEY`, `MATCH_PASSWORD`. Never commit them.
