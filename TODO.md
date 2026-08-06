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
- [ ] Tray → **Settings → Model** → select your pulled Ollama model (intent resolution
      errors with "no model selected" until you do).
- [ ] Test the loop: `Ctrl+Shift+J` (or say "jarvis" where a recognizer exists) →
      "open notepad". Three starter skills are seeded (Notepad, Calculator, File Explorer) —
      add your own apps/dashboards/scripts under Settings → Skills.
- [ ] Note: **WebView2 has no built-in speech recognizer** — inside the desktop app you may
      get the typed-command fallback instead of live STT, and wake word may be unavailable
      (hotkey always works). If on-device STT matters to you, the next step is wiring a
      Whisper/Vosk engine behind the existing `SttEngine` interface (`frontend/src/audio/stt.ts`).

## 3. Repo decisions

- [ ] **`backend/` keep-or-delete**: JarvOS is fully local; the FastAPI scaffold is unused.
      If you delete it, also remove the `backend` job from `.github/workflows/ci.yml` and the
      backend/HelveticOAuth block from `.env.example` (plus
      `frontend/src/components/auth/HelveticOAuthButton.tsx`).
- [ ] **Mobile shell**: Capacitor config, `fastlane/`, and the android/ios release workflows
      came with the template but the product is desktop-only. Leave them dormant or strip them
      (and their workflows) — your call.
- [ ] `MASTERPROMPT.md` shows as deleted in `git status` — commit that deletion or restore it.
- [ ] **Fill `docs/IMPRINT.md`**: still a placeholder draft (`[Full legal name…]`, `[Address…]`, etc.)
      with an unchecked "Open items before this can ship" list. Supply your real operator legal
      name, address, jurisdiction, and contact email before the landing-site footer can honestly
      link it — don't invent these.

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
- [ ] Optional: **Windows code-signing cert** (and macOS notarization if you ever build mac)
      → CI secrets, per `docs/DEPLOYMENT.md`. Unsigned bundles are fine for personal use;
      SmartScreen will warn. Manual steps:
      - [ ] Buy/obtain a code-signing `.pfx` cert (e.g. from a CA, or export one you already
            own) — need the file + its export password.
      - [ ] Base64-encode it (PowerShell):
            `[Convert]::ToBase64String([IO.File]::ReadAllBytes("cert.pfx")) | Set-Content cert.b64`
      - [ ] Repo → Settings → Secrets and variables → Actions → add secret `WINDOWS_CERT`,
            value = contents of `cert.b64`.
      - [ ] Add secret `WINDOWS_CERT_PASSWORD` = the `.pfx` export password.
      - [ ] Delete `cert.b64` / `cert.pfx` locally once secrets are saved (don't commit them).
            `desktop-release.yml` already reads both — nothing else to wire up.
- [ ] Skip Android/iOS secrets (`ANDROID_KEYSTORE`, `PLAY_JSON_KEY_FILE`, …) unless you decide
      to ship mobile after all.

## 5. Nice-to-have (not blocking)

- [ ] Autostart: add JarvOS to Windows startup (tray daemon is designed for it) —
      `shell:startup` shortcut or a Tauri autostart plugin later.
- [ ] Caveman statusline badge for Claude Code isn't configured yet — ask Claude to set it up
      (`~/.claude/settings.json` statusLine entry).
