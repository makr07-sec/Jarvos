# Deployment — jarvos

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
`/opt/apps/jarvos/` on the VPS, Caddy `reverse_proxy jarvos:8000`, and a
DNS A-record for `api.{{DOMAIN}}`. Health: `GET /health` → `{"status":"ok"}`.

## Manual / one-time setup

- **Desktop signing:**
  - **Windows:** wired into `desktop-release.yml` — the `windows-latest` job imports a
    code-signing cert and passes its thumbprint to the Tauri bundler before build. Set two
    repo secrets:
    - `WINDOWS_CERT` — your code-signing `.pfx`, base64-encoded. PowerShell:
      `[Convert]::ToBase64String([IO.File]::ReadAllBytes("cert.pfx")) | Set-Content cert.b64`
      then paste `cert.b64`'s contents as the secret value.
    - `WINDOWS_CERT_PASSWORD` — the `.pfx` export password.

    If either secret is unset, the workflow logs it and ships an unsigned Windows bundle —
    the build does not fail.
  - **macOS notarization: follow-up, not yet wired up.** macOS bundles currently ship
    unsigned/unnotarized (Gatekeeper will warn on first launch). Needs an Apple Developer ID
    cert + `notarytool` step added to the same job.
- **Android:** upload keystore + Play service-account JSON → `ANDROID_KEYSTORE`, `PLAY_JSON_KEY_FILE`.
- **iOS:** App Store Connect API key + fastlane match → `APP_STORE_CONNECT_API_KEY`, `MATCH_PASSWORD`.
- Generate native projects once: `npx cap add android && npx cap add ios`.
- Generate icons: `npm run tauri icon icon-1024.png`.
