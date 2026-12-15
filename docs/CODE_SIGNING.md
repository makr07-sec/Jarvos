# Code signing — JarvOS

How the desktop bundles get an OS-level signature, what is wired up already, and
what is still missing. Release mechanics live in [DEPLOYMENT.md](DEPLOYMENT.md);
this file is only about trust.

## Two signatures, often confused

| | Updater signing (minisign) | OS code signing |
|---|---|---|
| Purpose | The updater refuses an update it cannot verify | Windows/macOS decide whether to run the app at all |
| Key | `TAURI_SIGNING_PRIVATE_KEY`, pubkey in `tauri.conf.json` | Developer ID (macOS) / Authenticode cert (Windows) |
| Status | **working** | macOS working, Windows blocked — see below |
| Costs | nothing | Apple $99/yr; Windows cert or Store fee |

Updater signing is already correct. It is not a substitute: it protects the
update channel of an app the user already trusts, and does nothing about the
warning shown on first install.

## Current status

| Platform | State | Blocker |
|---|---|---|
| macOS | Signed and notarized since v1.3.0 (secrets set 2026-09-29) | none |
| Windows | Pipeline ready for a legacy `.pfx` only | **address validation** — no CA accepts the registered `c/o` address; see [Windows](#windows) |
| Linux | n/a | Linux bundles carry no OS signature |

`desktop-release.yml` signs, notarizes and then **verifies** on every tag. Every
signing step is skipped when its secrets are absent, so a fork or an
unconfigured repo still builds — unsigned — rather than failing.

## macOS

Nothing to buy beyond the Apple Developer Program membership. Done once, on
2026-09-29; the steps below stay as the reference for renewing the certificate.

### 1. Developer ID certificate

**No Mac required** — the signing and notarization both run on the `macos-latest`
runner, and the certificate request can be made anywhere. The keypair and CSR for
this project already exist outside the repo at `~/.signing/` (RSA 2048, generated
2026-09-19).

Upload `~/.signing/devid.csr` at
[Certificates, IDs & Profiles](https://developer.apple.com/account/resources/certificates/list)
→ "+" → **Developer ID Application** → Profile Type **G2 Sub-CA**, and download the
`.cer`. The team ID is on the [membership page](https://developer.apple.com/account#MembershipDetailsCard).

On a Mac, `Xcode → Settings → Accounts → Manage Certificates → "+" → Developer ID
Application` does the same thing in one step, and
`security find-identity -v -p codesigning` confirms it.

### 2. Build the `.p12` for CI

Drop the `.cer` next to the key and run:

```bash
bash ~/.signing/make-p12.sh
```

It converts Apple's DER to PEM, folds in whatever Apple intermediate certificates sit
alongside it (from [apple.com/certificateauthority](https://www.apple.com/certificateauthority/)),
exports `devid.p12`, and writes `devid.p12.b64` for the secret. The export uses
OpenSSL's `-legacy` cipher on purpose: OpenSSL 3 defaults to AES-256-CBC, which the
runner's `security import` rejects.

`~/.signing/devid.key` is the private key. Losing it means requesting a new
certificate; leaking it means anyone can sign as this identity. It belongs in a
password manager, never in a repo.

### 3. Notarization credential

An app-specific password, not the Apple ID password:
appleid.apple.com → Sign-In and Security → App-Specific Passwords.

### 4. Repository secrets

| Secret | Value |
|---|---|
| `APPLE_CERTIFICATE` | contents of `~/.signing/devid.p12.b64` |
| `APPLE_CERTIFICATE_PASSWORD` | the `.p12` export password |
| `APPLE_SIGNING_IDENTITY` | optional — the workflow reads it off the cert |
| `APPLE_ID` | the Apple ID email |
| `APPLE_APP_PASSWORD` | the app-specific password |
| `APPLE_TEAM_ID` | e.g. `ABCDE12345` |

Signing needs the first two. Notarization needs the last three as well; without
all of them the workflow warns and Gatekeeper still blocks downloaded copies.

### Entitlements — do not drop these

`wakeword.rs` opens the default input device through `cpal` on **every**
platform; there is no `cfg(target_os)` gate. Notarization requires the hardened
runtime, and under it an unentitled process is denied the microphone outright.
So two files are load-bearing:

- `src-tauri/entitlements.plist` — `com.apple.security.device.audio-input`,
  referenced from `bundle.macOS.entitlements`.
- `src-tauri/Info.plist` — `NSMicrophoneUsageDescription`. TCC kills the process
  on first microphone access if the usage string is absent.

Missing either one is a **runtime** failure on the user's Mac, not a build
failure here. `desktop-release.yml` therefore asserts the entitlement is present
in the signed bundle and fails the release if it is not.

## Windows

### Why the existing `.pfx` path is not enough

Since the CA/Browser Forum's June 2023 rules, code-signing private keys must sit
on FIPS 140-2 Level 2 hardware. **No CA issues a downloadable `.pfx` any more.**
The `Set up Windows Authenticode signing` step works with a legacy or
self-signed certificate; it cannot be fed by a certificate bought today.

A certificate bought now arrives as either a USB token (useless in CI) or a
cloud HSM (usable). For the HSM route, replace the thumbprint config with a
custom sign command — Tauri v2 shells out to it per artifact, `%1` being the
file to sign:

```jsonc
// src-tauri/tauri.windows.conf.json, written by CI
{
  "bundle": {
    "windows": {
      "signCommand": "trusted-signing-cli -e https://weu.codesigning.azure.net -a <account> -c <profile> %1"
    }
  }
}
```

This matters more than it looks: Tauri signs the inner `.exe` *before* wrapping
it in the NSIS/MSI installer. Signing the installer after the fact — the obvious
way to bolt on a signing action — leaves the binary inside it unsigned.

Whatever the route, always keep an RFC3161 timestamp (`timestampUrl`, or `-t` on
the CLI). Without it every shipped installer stops validating the day the
certificate expires.

### Options, with the ones that do not apply to JarvOS marked

| Option | Cost | Verdict for JarvOS |
|---|---|---|
| Ship unsigned | 0 | **current state of the direct download**; users see a SmartScreen warning |
| OV certificate + cloud HSM | ~200–350 CHF/yr | **needs a validatable address first** — then works, though SmartScreen still warns until reputation accrues |
| EV certificate + cloud HSM | ~400–700 CHF/yr | same address problem, and EV is rarely issued to individuals at all |
| Azure Trusted Signing | ~10 USD/mo | needs a legal entity with 3+ years of history |
| Microsoft Store (MSIX) | 0 (individual accounts are free since 2025) | **the way**, live since 2026-12-06 (9NZF23LG77QC) — full-trust MSIX reaches Ollama, see below |

### The Microsoft Store signs it for free

The Store signs what it distributes, so a copy installed from the Store opens without the
SmartScreen prompt. The package is a **full-trust** desktop package (`rescap:runFullTrust`,
entry point `Windows.FullTrustApplication`), not an AppContainer app, so it reaches Ollama on
`127.0.0.1` like the downloads do. The loopback block this section used to describe applies to
AppContainer (UWP-style) packages only. Tested 2026-12-03 with the package registered locally:
`tasklist /apps` showed JarvOS and its WebView with the package identity, and a question asked in
the app reached Ollama (`/api/tags`, `/api/chat`).

How it is built and shipped:

- `src-tauri/msix/AppxManifest.template.xml` + `scripts/build-msix.ps1` pack the MSI's install
  folder (the app, the Visual C++ runtime, whisper/wakeword/piper) into an MSIX (version
  `X.Y.Z.0`, microphone capability, startup task `JarvosStartup`). `desktop-release.yml` runs it
  on the Windows leg and keeps `JarvOS_<version>_x64.msix` as the `jarvos-msix` workflow
  artifact (not attached to the release: outside the Store an unsigned MSIX does not install).
- The step runs once the repository variables `MSSTORE_IDENTITY_NAME`, `MSSTORE_PUBLISHER` and
  `MSSTORE_PUBLISHER_DISPLAY_NAME` hold the values from Partner Center → Product management →
  Product identity (they must match exactly). `msix.yml` packs a test-identity build on changes
  to the packaging and compiles the Windows-only Store code.
- Submission: automatic. `.github/workflows/msstore.yml` runs `scripts/msstore.py` on a
  published release, on a change to `docs/STORE_LISTING.md` or `docs/store/`, weekly and once
  on 2026-12-19. It compares the last published Store submission with the repo (listing texts
  in English and German, screenshots, "What's new" from `docs/RELEASE_NOTES.md`, the package
  of the latest published release) and, when something differs, creates a submission through
  the Microsoft Store submission API, uploads the new files, commits it and waits for the
  commit. Microsoft certifies it and publishes it. Nothing is submitted before 2026-12-19
  (owner's rule). Texts wait for the release gate too: while main holds feat/fix/perf/revert/
  breaking commits after the latest published tag, the listing and screenshots of that tag are
  used, so the Store never describes a feature the installed app lacks (a tag whose listing the
  script cannot read yet, such as v1.15.0, makes the run wait for the next release). A field the
  listing leaves empty is never blanked in the Store. A submission still in certification makes
  the run wait for the next one. An open submission the script did not just make is never
  deleted, as it may be a draft made by hand: if it is unsent (`PendingCommit`, `CommitFailed`)
  or failed (`CertificationFailed` and the like), the run fails and says so; deal with it in
  Partner Center. A submission the run made itself and could not send is deleted again. The
  package comes from the newest finished `desktop-release.yml` run of the tag that kept it, even
  when a non-Windows leg failed; without it, texts of a version newer than the Store's wait
  (from 2026-12-19 the run fails unless that release is already in certification: rerun the
  Windows leg). A submission state the script does not know makes it wait. Secrets: `MSSTORE_TENANT_ID`, `MSSTORE_CLIENT_ID`,
  `MSSTORE_CLIENT_SECRET` (Partner Center → Account settings → User management → Microsoft
  Entra applications, role Manager). A screenshot added or removed is picked up by itself; a
  changed picture with the same count needs a run by hand with "Upload all screenshots again".
  `python3 scripts/msstore.py check` validates the listing locally; the tests are
  `scripts/test_msstore.py`. The same script runs in codescry.
- A Store copy (`store::is_store_package()`, the process has a package identity) never updates
  itself: no update check at launch, Settings → About reads "Updates come through the Microsoft
  Store". "Start at sign-in" switches the package's startup task instead of the Run key, whose
  writes would stay inside the package.
- Requirement for the listing: the Microsoft Edge WebView2 Runtime (Windows 11 ships it; the
  package does not install it, the downloads do).

### The blocker is the address, not the price

Validation for an individual certificate needs a **physical address with documentary proof** —
a utility bill, a bank statement, an official letter. The registered `c/o SwissMailBox`
address does not satisfy that, and as of 2026-09-19 **no CA accepted it**. A more expensive
certificate does not change this; EV validation is stricter, not looser.

What would: validating against the actual residential address (ask the CA **in writing what
ends up in the certificate subject** before ordering — usually name, locality and country
rather than the street, but it varies and it is irreversible once binaries ship), or renting
a real business domicile, which costs more per year than the certificate does.

Until one of those is settled, Windows ships unsigned. That is the current state, not a
stopgap.

### Shipping unsigned, done properly

Until there is a certificate, reduce the damage rather than ignoring it:

- Show the SmartScreen dialog on the download page and explain
  *More info → Run anyway*. Users who are not warned in advance assume malware.
- Publish `SHA256SUMS` next to the bundles (the release workflow already can).
- Link a VirusTotal scan of each release artifact.
- Offer `winget` as an alternative install path.

## Verifying a release by hand

```bash
# macOS
codesign --verify --deep --strict --verbose=2 JarvOS.app
codesign -d --entitlements :- JarvOS.app | grep audio-input
xcrun stapler validate JarvOS.dmg
spctl -a -vv -t open --context context:primary-signature JarvOS.dmg
```

```powershell
# Windows
Get-AuthenticodeSignature .\JarvOS_x64-setup.exe | Format-List
signtool verify /pa /v .\JarvOS_x64-setup.exe
```

`spctl` must report `accepted source=Notarized Developer ID`. Anything else
means Gatekeeper will refuse the download.

## Certificates are tied to a legal person

A certificate names whoever was validated for it. Buying one as a private
individual and later moving to a registered company means **a new certificate**
and a **reset of the accumulated SmartScreen reputation**. Decide the legal
entity before buying, not after.
