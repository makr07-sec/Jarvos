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

- [x] **`backend/` and the mobile shell removed (2026-09-19)**: the FastAPI scaffold, the
      HelveticOAuth button, Capacitor, `fastlane/` and the android/ios workflows are gone; the
      last references (Dependabot's pip entry, docs) went on 2026-10-07. See
      [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) → "No backend, no mobile shell".
- [x] `MASTERPROMPT.md` deletion committed.
- [x] **`docs/IMPRINT.md` filled (2026-09-19)**: real operator details in place — Marvin Krieg /
      HelveticLabs (sole proprietorship), c/o SwissMailBox 170, 12 Rue Le Corbusier, 1208 Genève,
      Switzerland, `contact@helveticlabs.org`, not registered / not VAT-registered. The block is
      ready to paste into the landing-site footer; keep it in sync with the canonical copy at
      <https://helveticlabs.org/imprint>.

## 4. Commit & release

- [x] **Commit, first release, Rust in CI** — done; releases run from `main` through
      `release.yml` → `desktop-release.yml` (v1.3.1 on 2026-10-05).
- [x] **Updater signing secrets** — `TAURI_SIGNING_PRIVATE_KEY` (+ empty password) are set;
      every `latest.json` is signed. The keypair moved out of this repo on 2026-10-05 to
      `~/.signing/jarvos-updater.key` (+ `.pub`) — keep a backup of that folder; the GitHub
      secret cannot be read back.
- [x] **Mirror token for downloads and updates** — `DOWNLOADS_REPO_TOKEN` is set;
      `dl-publish.yml` mirrors every published release to the public `jarvos-downloads` repo,
      which the site and the in-app updater read.
- [x] **macOS signing + notarization** — done 2026-10-01: Developer ID certificate and the five
      `APPLE_*` secrets are set; every macOS bundle since v1.3.0 is signed and notarized.
      Walkthrough: [docs/CODE_SIGNING.md](docs/CODE_SIGNING.md).
- [x] **Windows code signing: decided 2026-11-15, no certificate (too expensive for JarvOS).**
      The installer ships unsigned. jarvos.app, the downloads README and the user guide explain
      SmartScreen ("More info → Run anyway") and the published `SHA256SUMS`. The notes below stay
      for the day this is reconsidered.
      Background: signing is blocked on buying a certificate, and the old plan does not work.
      There is no `.pfx` to buy any more: since 1 June 2023 every CA keeps the key on an HSM, so
      the secret-based path in `desktop-release.yml` fits only a legacy or self-signed cert. A
      certificate bought today needs the Windows leg rewired onto `bundle.windows.signCommand`
      with the issuer's CLI — vendor-specific, so wire it once the CA is picked. The Microsoft
      Store is the free signed route: a full-trust MSIX reaches Ollama on localhost (tested
      2026-12-03; `src-tauri/msix/`, `scripts/build-msix.ps1`). Background and options: [docs/CODE_SIGNING.md](docs/CODE_SIGNING.md).
      - [ ] Secrets are `WINDOWS_CERTIFICATE` / `WINDOWS_CERTIFICATE_PASSWORD` (renamed from
            `WINDOWS_CERT*` to match codescry — one doc covers both repos). Optional repo
            *variable* `WINDOWS_TIMESTAMP_URL`, defaulting to DigiCert's.
      - [x] Ship unsigned, and say so on the download page: "More info → Run anyway" and the
            published `SHA256SUMS` (done 2026-11-15; no screenshot or VirusTotal link).

## 5. Nice-to-have (not blocking)

- [x] Autostart: Settings → Activation → "Start JarvOS when I sign in to Windows"
      (`src-tauri/src/autostart.rs`, one HKCU Run value, quoted path). Uninstalling removes it
      (`src-tauri/windows/hooks.nsh` skips `/UPDATE`; `autostart-cleanup.wxs` skips upgrades).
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
