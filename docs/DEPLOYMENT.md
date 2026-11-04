# Deployment — jarvos

Project-specific reference. Fleet ground truth: [`fleet-infra/DEPLOYMENT.md`](../../fleet-infra/DEPLOYMENT.md).

This app ships as desktop installers through a public download mirror. Nothing runs on the
VPS: JarvOS has no server side.

## Release pipeline

| Stage | Workflow | Output |
|---|---|---|
| Version | `release.yml` (semantic-release) | `vX.Y.Z` tag, CHANGELOG, GitHub Release |
| Desktop | `desktop-release.yml` (Tauri, matrix mac/win/linux) | signed bundles attached to the Release (draft) |
| Mirror | `dl-publish.yml` (on release published) | assets + `latest.json` copied to the public `jarvos-downloads` repo |

Push-to-main cuts the tag; the tag fans out to the desktop build matrix (Windows/macOS/Linux).
The build leaves a draft release. Publishing that draft by hand is the gate: only then does
`dl-publish.yml` copy it to `jarvos-downloads`, which the site's download links and the in-app
updater read. This repo is private, so its own release assets are not downloadable anonymously.

## OS code signing

Two unrelated signatures ride on every desktop release. The **updater** signature
(minisign) proves an update came from us; the **OS code signature** is what stops
Gatekeeper and SmartScreen blocking the download in the first place. Every signing
step in `desktop-release.yml` is gated on its secrets being non-empty, so a fork with
none of them builds unsigned instead of failing, and each matrix leg reports what it
did in its own job summary.

Setup, secrets, the macOS microphone entitlement and the state of the Windows
certificate: [CODE_SIGNING.md](CODE_SIGNING.md).

## Manual / one-time setup

- **Desktop signing:** both platforms are wired into `desktop-release.yml`, each gated on its
  own secrets, each verified after the build. Setup, the full secret table and the state of the
  Windows certificate: **[CODE_SIGNING.md](CODE_SIGNING.md)**. In short:
  - **macOS:** Developer ID + notarization, on since v1.3.0 — `APPLE_CERTIFICATE`,
    `APPLE_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_APP_PASSWORD`, `APPLE_TEAM_ID`. The
    microphone entitlement in `src-tauri/entitlements.plist` is load-bearing and asserted on.
  - **Windows:** `WINDOWS_CERTIFICATE` + `WINDOWS_CERTIFICATE_PASSWORD`, optional
    `WINDOWS_TIMESTAMP_URL` variable. That path needs an exportable `.pfx`, which no CA has
    issued since 1 June 2023 — a certificate bought today lives on an HSM and needs the leg
    rewired onto `bundle.windows.signCommand`.

  Unset secrets are not an error: the workflow ships that platform unsigned and says so in the
  job summary.
- **Updater signature:** `TAURI_SIGNING_PRIVATE_KEY` (+ `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`)
  signs every `latest.json`. The keypair lives outside the repo; the secret cannot be read
  back, so keep a backup of the key file.
- **Download mirror:** `DOWNLOADS_REPO_TOKEN`, a fine-grained token with Contents read/write on
  `jarvos-downloads` only (details in the header of `dl-publish.yml`).
- Generate icons: `npm run tauri icon icon-1024.png`.
