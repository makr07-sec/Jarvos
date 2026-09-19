# Deployment — jarvos

Project-specific reference. Fleet ground truth: [`00_infra/DEPLOYMENT.md`](../../00_infra/DEPLOYMENT.md).

This app ships to **app stores + a desktop release page**, not (primarily) to the VPS. The
**optional** backend, if used, deploys exactly like web-template (GHCR + compose + `/health`).

## Release pipeline

| Stage | Workflow | Output |
|---|---|---|
| Version | `release.yml` (semantic-release) | `vX.Y.Z` tag, CHANGELOG, GitHub Release |
| Desktop | `desktop-release.yml` (Tauri, matrix mac/win/linux) | signed bundles attached to the Release (draft) |

Push-to-main cuts the tag; the tag fans out to the desktop build matrix (Windows/macOS/Linux).

## OS code signing

Two unrelated signatures ride on every desktop release. The **updater** signature
(minisign) proves an update came from us; the **OS code signature** is what stops
Gatekeeper and SmartScreen blocking the download in the first place. Every signing
step in `desktop-release.yml` is gated on its secrets being non-empty, so a fork with
none of them builds unsigned instead of failing, and each matrix leg reports what it
did in its own job summary.

Setup, secrets, the macOS microphone entitlement and the state of the Windows
certificate: [CODE_SIGNING.md](CODE_SIGNING.md).

## Optional backend deploy

If `backend/` is kept: add the canonical `deploy.yml` from web-template, set
`/opt/apps/jarvos/` on the VPS, Caddy `reverse_proxy jarvos:8000`, and a
DNS A-record for `api.{{DOMAIN}}`. Health: `GET /health` → `{"status":"ok"}`.

## Manual / one-time setup

- **Desktop signing:** both platforms are wired into `desktop-release.yml`, each gated on its
  own secrets, each verified after the build. Setup, the full secret table and the state of the
  Windows certificate: **[CODE_SIGNING.md](CODE_SIGNING.md)**. In short:
  - **macOS:** Developer ID + notarization, ready to switch on — `APPLE_CERTIFICATE`,
    `APPLE_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_APP_PASSWORD`, `APPLE_TEAM_ID`. The
    microphone entitlement in `src-tauri/entitlements.plist` is load-bearing and asserted on.
  - **Windows:** `WINDOWS_CERTIFICATE` + `WINDOWS_CERTIFICATE_PASSWORD`, optional
    `WINDOWS_TIMESTAMP_URL` variable. That path needs an exportable `.pfx`, which no CA has
    issued since 1 June 2023 — a certificate bought today lives on an HSM and needs the leg
    rewired onto `bundle.windows.signCommand`.

  Unset secrets are not an error: the workflow ships that platform unsigned and says so in the
  job summary.
- Generate icons: `npm run tauri icon icon-1024.png`.
