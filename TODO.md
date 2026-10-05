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
- [ ] Test the loop: `Ctrl+Shift+J` (or say "jarvis") → "open notepad". Three starter
      skills are seeded (Notepad, Calculator, File Explorer) — add your own
      apps/dashboards/scripts under Settings → Skills.
- [x] ~~WebView2 has no usable speech recognizer~~ — the Windows installer now bundles
      whisper.cpp + `ggml-base.en-q5_1` and every installer the openWakeWord models
      (`scripts/fetch-speech-models.mjs`, run by `desktop-release.yml`; docs/STT.md,
      docs/WAKEWORD.md). Settings → About should read "On-device (whisper.cpp)" right after
      install. The macOS/Linux previews still lack the STT engine.

## 2b. e2e suite - fixed and now gated

Found and fixed 2026-09-19. **8 pass, 0 fail**, stable across repeated runs, and
`ci.yml` now has an `e2e` job so it cannot rot again unnoticed.

- [x] **Nothing ran this suite.** There was an `e2e` script in `frontend/package.json`
      but no workflow invoked Playwright - `ci.yml` had only `frontend` (vitest) and `rust`.
      Added an `e2e` job (`npx playwright install --with-deps chromium` + `npm run e2e`,
      report uploaded on failure).
- [x] **Settings tests were blocked by the first-run overlay.** `showOnboarding =
      !cfg.onboarding_completed` renders a modal that swallows every pointer event, so
      `page.goto("/#/settings")` then clicking anything retried until timeout. Added a
      `gotoSettings()` helper that seeds `onboarding_completed: true`.
- [x] **The real cause of the voice-loop failures was a missing hydration wait, not the
      microphone.** An earlier reading of this blamed headless Chromium having no audio
      input. That was wrong: the mic warning is cosmetic, the session completes normally -
      traced end to end, the machine reaches `success` and the command dispatches. What
      actually broke was `summon()` pressing Space against a page that had not hydrated,
      so the keypress was swallowed. The tests that happened to assert `Idle` first passed;
      the rest were flaky. `summon()` now waits for rest, and the click-away test does too.
- [x] **Two tests asserted transient states.** `Executing` and the spoken line are frames,
      not resting states: with the model mocked and `window.open` stubbed the dispatch
      returns immediately, so no poll is guaranteed to observe them. They now assert the
      terminal `Success` - `orbMachine` only allows `success` from `executing`, so reaching
      it proves the machine passed through. Where `Listening` was asserted, the tests now
      wait for the typed-command field: that is the state's durable affordance, it stays for
      `AWAITING_TIMEOUT_MS * 2`.

- [x] **The idle caption no longer reads like a failure.** It showed only "Couldn't open
      the microphone." while the hotkey and the typed-command field worked fine underneath.
      Now it names the way in as well ("Summon and type instead."). A missing mic is a
      degraded mode, not a broken app.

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
- [ ] **Mirror token for downloads and updates** - `dl-publish.yml` copies every published
      release (installers, `latest.json`, `SHA256SUMS`) to the public `jarvos-downloads`
      repo, which is what the site and the in-app updater read; this private repo serves
      release files to nobody. Needs a fine-grained token with Contents: Read and write on
      `jarvos-downloads` only, stored as the repo secret `DOWNLOADS_REPO_TOKEN`. v1.2.8 is
      already backfilled there by hand.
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

## 6. Own wake-word model so the EULA exception can go

Every installer ships openWakeWord's v0.5.1 models, which are CC BY-NC-SA 4.0
(non-commercial). Upstream licenses them that way because their training data includes
datasets with unknown or restrictive licences. JarvOS itself may be used commercially,
so EULA §1 carries an exception and commercial users have to switch the wake word off.
The owner decided on 2026-10-05 to ship the upstream models with that exception for now
(variant A) and to plan this replacement (option C): a "hey jarvis" model trained only
on data whose licences allow commercial use.

**Effort:** about half a day of setup, licence checks and testing, plus GPU time: a few
hours on a free Colab T4 for a full run (upstream's notebook generates its 1,000-clip
demo in about 10 minutes; a usable model needs tens of thousands of clips and more
training steps).

**Alternative D:** a commercial engine such as Picovoice Porcupine. It costs money, so
only with the owner's explicit OK.

- [ ] **Clear the two shared feature models first.** Every classifier runs on
      `melspectrogram.onnx` and `embedding_model.onnx`, and upstream's licence line covers
      "all of the included pre-trained models", so JarvOS treats both as non-commercial
      too. Upstream hasn't answered the question yet: openWakeWord
      [#348](https://github.com/dscripka/openWakeWord/issues/348), also #313, #338 and #346,
      all open with no maintainer reply as of 2026-10. A new classifier alone doesn't
      remove the exception. Do one of these:
      - [ ] Get upstream to state in writing that both files are Apache-2.0 (comment on #348).
      - [ ] Rebuild both from permissive sources. Export the melspectrogram from
            torchaudio's `MelSpectrogram` with openWakeWord's fixed parameters (BSD-2-Clause).
            Convert Google's [speech_embedding](https://tfhub.dev/google/speech_embedding/1)
            (Apache-2.0) to ONNX with `tf2onnx`. Accept them only if their outputs match
            openWakeWord's files on the test recordings (max abs diff ≤ 1e-4), so
            `wakeword.rs` keeps working unchanged. Then train with these files.
- [ ] **Positive clips: only from a TTS whose weights *and* training data allow
      commercial use.** The training pipeline generates the phrase with Piper
      (`piper-sample-generator`). Its default generator, `en_US-libritts_r-medium`, is a
      trap: LibriTTS-R itself is CC BY 4.0, but the voice's model card says it was
      fine-tuned from `en_US-lessac-medium`. The Lessac data (Blizzard Challenge 2013) is
      licensed for research only and explicitly excludes speech technology products.
      - [ ] Check every voice's `MODEL_CARD` on
            [rhasspy/piper-voices](https://huggingface.co/rhasspy/piper-voices). Two
            things count: the dataset licence, and whether it was "fine-tuned from"
            another voice.
      - [ ] Avoid `lessac`, anything fine-tuned from it, and voices with a non-commercial
            or unknown dataset licence.
      - [ ] Candidates: `en_US-ljspeech` (LJ Speech, public domain, trained from scratch),
            other from-scratch voices on CC0 or CC BY data, and other TTS engines whose
            weights and data are both permissive (verify both).
      - [ ] One voice gives too little speaker variety. Mix several cleared voices, vary
            the length and noise scales, and add real recordings from people who consent
            (keep their written consent with the data).
- [ ] **Adversarial negatives** ("harvest", "travis", "service", other near-misses): generate
      them with the same cleared voices.
- [ ] **Negative and background data: permissive licences only, and verify each one.** The
      upstream notebook's downloads have to be replaced:
      - [ ] The precomputed ACAV100M features (`openwakeword_features_ACAV100M_2000_hrs_16bit.npy`)
            come from YouTube: avoid. Compute features from Common Voice (CC0) and
            LibriSpeech or LibriTTS-R (CC BY 4.0) instead.
      - [ ] AudioSet is YouTube clips: avoid.
      - [ ] FMA (`rudraml/fma`) has a licence per track and many are non-commercial: avoid
            it, or keep only CC0 and CC BY tracks.
      - [ ] Noise: MUSAN (CC BY 4.0; check the per-file licences of its music part). FSD50K
            has a licence per clip; drop the CC BY-NC and Sampling+ clips. DEMAND is
            CC BY-SA 3.0; check that fits.
      - [ ] The false-positive validation set (`validation_set_features.npy`) has
            undocumented sources. Build your own from held-out permissive speech plus a few
            hours of your own room and TV recordings.
      - [ ] Room impulse responses: the MIT IR survey states no licence, so avoid it.
            Simulate them with `pyroomacoustics` (MIT), or use a CC BY set such as BUT
            ReverbDB (check its licence).
      - [ ] Record every source in a `data-licences.md` next to the training config:
            dataset, URL, licence, the date you checked it. That file is the evidence for
            removing the exception.
- [ ] **Train** with openWakeWord's `notebooks/automatic_model_training.ipynb`, which runs
      `openwakeword/train.py --training_config <yaml>` with `--generate_clips`, then
      `--augment_clips`, then `--train_model`.
      - [ ] Start the config from `examples/custom_model.yml` and set
            `target_phrase: ["hey jarvis"]`. Make sure plain "jarvis" fires too: JarvOS
            maps both phrases to one model.
      - [ ] Point `background_paths`, `rir_paths`, `feature_data_files` and
            `false_positive_validation_data_path` at the cleared data only.
      - [ ] Training needs Linux (Piper); a free Colab GPU works.
      - [ ] Keep the YAML, the seed and the openWakeWord commit next to the resulting
            `.onnx`.
- [ ] **Acceptance criteria.** All must hold before the new model replaces `hey_jarvis_v0.1`:
      - [ ] False accepts: at most 0.5 per hour at the chosen threshold, on at least 10 hours
            of negative audio that wasn't used in training (speech, TV, music, household
            noise). No worse than `hey_jarvis_v0.1` on the same audio.
      - [ ] Recall: at least 95% on 200 or more "jarvis" / "hey jarvis" clips from real
            speakers not in the training data, clean and with noise at 5 dB SNR. Within 3
            percentage points of `hey_jarvis_v0.1` on the same clips.
      - [ ] `real_models_detect_the_phrase_in_recordings` (`src-tauri/src/wakeword.rs`) on
            the existing recordings: 12/12 positives fire, 12/12 negatives stay quiet.
      - [ ] Manual test plan on the installed build: TC-028, TC-050, TC-051, TC-075 and TC-076.
- [ ] **Plug it in.**
      - [ ] Either host the `.onnx` files (the classifier, plus the two feature models if
            they were rebuilt) as release assets in a repo we control, for example a
            `models-v1` release in the public `jarvos-downloads`, and pin URL + SHA-256 in
            `WAKEWORD_MODELS` in `scripts/fetch-speech-models.mjs`. Or commit them (about
            1 MiB each) under `src-tauri/resources/wakeword/`, with a `.gitignore`
            exception and their licence text next to them.
      - [ ] Give it a new file name (e.g. `hey_jarvis_jarvos_v1.onnx`) and use it for
            "jarvis" and "hey jarvis" in `SUPPORTED_PHRASES` (`wakeword.rs`). Re-tune
            `DETECTION_THRESHOLD` if the scores sit differently.
      - [ ] Drop `alexa_v0.1`, `hey_mycroft_v0.1` and `hey_rhasspy_v0.1` from
            `WAKEWORD_MODELS` and `SUPPORTED_PHRASES`, because they are non-commercial too.
            Or train cleared replacements the same way.
      - [ ] Replace `wakeword/LICENSE-openWakeWord-models.txt` with the new models'
            licence, and credit the CC BY training data there and in NOTICE.md.
- [ ] **Clean up once no non-commercial file ships:**
      - [ ] EULA §1: remove the wake-word part of the third-party exception. Keep the
            general sentence about third-party components.
      - [ ] NOTICE.md: replace the openWakeWord models row and the non-commercial
            paragraph. Keep the Apache-2.0 credit for the pipeline `wakeword.rs`
            reimplements.
      - [ ] Remove the non-commercial note from Settings → Activation and About
            (`frontend/src/screens/Settings.tsx`).
      - [ ] Update these: `docs/WAKEWORD.md` (licence paragraph), `docs/USER_GUIDE.md`
            (wake-word bullet), `features.md`, `src-tauri/resources/wakeword/README.md`.
      - [ ] ManualTestPlans.md: update TC-050 and TC-069 (no non-commercial note) and the
            TC-075 file list. Update the phrase list wherever phrases were dropped.
      - [ ] Release notes: the wake word may now be used commercially.
