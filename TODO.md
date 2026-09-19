# TODO — manual steps

Everything the build can't do for you, in the order you'll hit it.

## 1. Local prerequisites (needed before `npm run tauri:dev` works)

- [ ] **Install Visual Studio Build Tools** with the *"Desktop development with C++"*
      workload — Rust is installed but `link.exe` is missing, so nothing in `src-tauri/`
      compiles on this machine yet. <https://visualstudio.microsoft.com/visual-cpp-build-tools/>
- [ ] **Install Ollama** and pull at least one model:
      `ollama pull llama3.2` (any tool-capable model works; pick it later in Settings → Model).
      Keep `ollama serve` running (the Windows app does this automatically).
- [ ] First `tauri:dev` / `tauri:build` run downloads + compiles the whole Rust dependency
      tree — expect several minutes.

## 2. First run

- [ ] `cd frontend && npm ci`, then `npm run tauri:dev`.
- [ ] **Allow microphone access** when the overlay asks (Windows Settings → Privacy →
      Microphone if you dismissed it — the orb caption tells you when it's blocked).
      On macOS the prompt comes from TCC instead, driven by `NSMicrophoneUsageDescription` in
      `src-tauri/Info.plist`; the signed build also needs the `audio-input` entitlement, which
      `desktop-release.yml` asserts on. Reset the grant with
      `tccutil reset Microphone org.helveticlabs.jarvos` when testing.
- [ ] Tray → **Settings → Model** → select your pulled Ollama model (intent resolution
      errors with "no model selected" until you do).
- [ ] Test the loop: `Ctrl+Shift+J` (or say "jarvis" where a recognizer exists) →
      "open notepad". Three starter skills are seeded (Notepad, Calculator, File Explorer) —
      add your own apps/dashboards/scripts under Settings → Skills.
- [ ] Note: **WebView2 has no built-in speech recognizer** — inside the desktop app you may
      get the typed-command fallback instead of live STT, and wake word may be unavailable
      (hotkey always works). If on-device STT matters to you, the next step is wiring a
      Whisper/Vosk engine behind the existing `SttEngine` interface (`frontend/src/audio/stt.ts`).

## 2b. e2e suite — 2 failures, and nothing runs it

Found 2026-09-19 while clearing the scaffold. **No workflow invokes Playwright** — there is an
`e2e` script in `frontend/package.json`, but `ci.yml` runs only `frontend` (vitest) and `rust`.
The suite has been rotting unwatched.

State after fixing what was unambiguous: **6 pass, 2 fail**, stable across runs (the earlier
wobble was flakiness from 5 parallel workers against one preview server).

- [x] **Settings tests were blocked by the first-run overlay.** `showOnboarding =
      !cfg.onboarding_completed` renders a modal that swallows every pointer event, so
      `page.goto("/#/settings")` then clicking anything retried until timeout. Added a
      `gotoSettings()` helper that seeds `onboarding_completed: true`. Fixed.
- [ ] **2 voice-loop tests still fail — one decision needed.** `summon → typed command →
      executing → success` and `Escape dismisses an active session back to Idle`. Root cause is
      not the assertions: headless Chromium has no audio input, so summoning produces
      **"Couldn't open the microphone."** and the session drops back to Idle before the
      typed-command fallback engages. Two ways out, and it needs the real app to choose:
      - **(a) product:** when the mic fails, fall back to typed input instead of aborting the
        session. Arguably the right behaviour on a real machine too — a user who denied mic
        access currently has no way in, even though the hotkey path is supposed to always work.
      - **(b) harness:** give Playwright a fake device
        (`--use-fake-device-for-media-stream` + `permissions: ["microphone"]`). Tried it —
        it fixes these two but destabilises three others, because real STT then engages while
        the tests deliberately set `SpeechRecognition = undefined`. Not a drop-in.
- [ ] **Wire e2e into CI once green** — add a `e2e` job to `ci.yml` (`npx playwright install
      --with-deps chromium` + `npm run e2e`). Don't wire it while it is red or it just
      normalises a failing gate.

## 3. Repo decisions

- [ ] **`backend/` keep-or-delete**: JarvOS is fully local; the FastAPI scaffold is unused.
      If you delete it, also remove the `backend` job from `.github/workflows/ci.yml` and the
      backend/HelveticOAuth block from `.env.example` (plus
      `frontend/src/components/auth/HelveticOAuthButton.tsx`).
- [ ] **Mobile shell**: Capacitor config, `fastlane/`, and the android/ios release workflows
      came with the template but the product is desktop-only. Leave them dormant or strip them
      (and their workflows) — your call.
- [ ] `MASTERPROMPT.md` shows as deleted in `git status` — commit that deletion or restore it.
- [x] **`docs/IMPRINT.md` filled (2026-09-19)**: real operator details in place — Marvin Krieg /
      HelveticLabs (sole proprietorship), c/o SwissMailBox 170, 12 Rue Le Corbusier, 1208 Genève,
      Switzerland, `contact@helveticlabs.org`, not registered / not VAT-registered. The block is
      ready to paste into the landing-site footer; keep it in sync with the canonical copy at
      <https://helveticlabs.org/imprint>.

## 4. Commit & release

- [ ] Review and **commit the work** on `feat/implement-app` (nothing was committed for you),
      then PR → `main`. Conventional Commits — semantic-release cuts the tag.
- [ ] First push to `main` triggers `release.yml` → tag → `desktop-release.yml` builds
      Tauri bundles. **Rust compiles for the first time in CI there** — watch that run.
- [ ] **Add updater signing secrets** (required — `tauri-plugin-updater` is wired in and
      `desktop-release.yml` already reads these): repo Settings → Secrets and variables →
      Actions → add `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
      Keypair is already generated at `.keys-tmp/jarvos-updater.key` (+ `.key.pub`), gitignored;
      the public key is already pasted into `src-tauri/tauri.conf.json`. The key has no
      password — set the secret's value to empty. Once both secrets are saved, delete or
      relocate `.keys-tmp/` (it holds the only copy of the private key outside GitHub).
- [ ] **macOS signing + notarization** — doable now, nothing to buy beyond the Apple Developer
      Program membership, and no Mac required: the whole thing runs on the `macos-latest` runner.
      Key + CSR are already generated outside this repo at `~/.signing/`. Upload `devid.csr` at
      [Certificates, IDs & Profiles](https://developer.apple.com/account/resources/certificates/list)
      as a **Developer ID Application** (Profile Type: G2 Sub-CA), drop the `.cer` next to the key,
      run `bash ~/.signing/make-p12.sh`, then add the secrets. Walkthrough and the full table:
      [docs/CODE_SIGNING.md](docs/CODE_SIGNING.md).
      - [ ] `APPLE_CERTIFICATE` (contents of `devid.p12.b64`) + `APPLE_CERTIFICATE_PASSWORD`
      - [ ] `APPLE_ID` + `APPLE_APP_PASSWORD` + `APPLE_TEAM_ID` — notarization is gated
            separately, and **signed-but-not-notarized is a broken release**: the build only
            warns, while Gatekeeper still refuses every downloaded copy.
- [ ] **Windows code signing** — blocked on buying a certificate, and the old plan does not work.
      There is no `.pfx` to buy any more: since 1 June 2023 every CA keeps the key on an HSM, so
      the secret-based path in `desktop-release.yml` fits only a legacy or self-signed cert. A
      certificate bought today needs the Windows leg rewired onto `bundle.windows.signCommand`
      with the issuer's CLI — vendor-specific, so wire it once the CA is picked. The Microsoft
      Store is not an escape hatch either: MSIX runs in an AppContainer, which blocks the loopback
      connection to Ollama. Background and options: [docs/CODE_SIGNING.md](docs/CODE_SIGNING.md).
      - [ ] Secrets are `WINDOWS_CERTIFICATE` / `WINDOWS_CERTIFICATE_PASSWORD` (renamed from
            `WINDOWS_CERT*` to match codescry — one doc covers both repos). Optional repo
            *variable* `WINDOWS_TIMESTAMP_URL`, defaulting to DigiCert's.
      - [ ] Until then: ship unsigned, and say so on the download page — SmartScreen screenshot,
            "More info → Run anyway", plus the published `SHA256SUMS` and a VirusTotal link.
- [ ] Skip Android/iOS secrets (`ANDROID_KEYSTORE`, `PLAY_JSON_KEY_FILE`, …) unless you decide
      to ship mobile after all.

## 5. Nice-to-have (not blocking)

- [ ] Autostart: add JarvOS to Windows startup (tray daemon is designed for it) —
      `shell:startup` shortcut or a Tauri autostart plugin later.
- [ ] Caveman statusline badge for Claude Code isn't configured yet — ask Claude to set it up
      (`~/.claude/settings.json` statusLine entry).
