# Deployment — {{PROJECT_NAME}}

Project-specific reference. Fleet ground truth: [`00_infra/DEPLOYMENT.md`](../../00_infra/DEPLOYMENT.md).

This app ships to **app stores + a desktop release page**, not (primarily) to the VPS. The
**optional** backend, if used, deploys exactly like web-template (GHCR + compose + `/health`).

## Release pipeline

| Stage | Workflow | Output |
|---|---|---|
| Version | `release.yml` (semantic-release) | `vX.Y.Z` tag, CHANGELOG, GitHub Release |
| Desktop | `desktop-release.yml` (Tauri, matrix mac/win/linux) | signed bundles attached to the Release (draft) |
| Android | `android-release.yml` (fastlane) | AAB → Play Console internal track |
| iOS | `ios-release.yml` (fastlane) | build → TestFlight |

Push-to-main cuts the tag; the tag fans out to the three platform builds.

## Optional backend deploy

If `backend/` is kept: add the canonical `deploy.yml` from web-template, set
`/opt/apps/{{PROJECT_NAME}}/` on the VPS, Caddy `reverse_proxy {{PROJECT_NAME}}:{{PORT}}`, and a
DNS A-record for `api.{{DOMAIN}}`. Health: `GET /health` → `{"status":"ok"}`.

## Manual / one-time setup

- **Desktop signing:** macOS notarization (Apple cert), Windows code-signing cert → CI secrets.
- **Android:** upload keystore + Play service-account JSON → `ANDROID_KEYSTORE`, `PLAY_JSON_KEY_FILE`.
- **iOS:** App Store Connect API key + fastlane match → `APP_STORE_CONNECT_API_KEY`, `MATCH_PASSWORD`.
- Generate native projects once: `npx cap add android && npx cap add ios`.
- Generate icons: `npm run tauri icon icon-1024.png`.
