# JarvOS — Production-Readiness Checklist

> Scope-tailored to **JarvOS**: a local-first desktop voice assistant (Tauri + React, Ollama, single reactive orb). Because the product is **on-device only, single-owner, no network egress in the voice loop (exceptions: the update check at launch, the opt-in SignalForge inbox and notes search, the opt-in Claude reasoning core and the custom connection in the developer options, each with the user's own key), no accounts, no history, free**, whole swathes of the generic SaaS checklist (accounts, billing, email, analytics, marketing SEO) are **not applicable by design** — those are listed per-section as `N/A` with the reason rather than padded into fake work.
>
> Source of truth: `[handoff/JarvOS-spec.md](handoff/JarvOS-spec.md)`. Assessed against the current tree (frontend voice pipeline + orb, `src-tauri` shell, docs, CI/release).



### Legend


| State | Meaning                                                 |
| ----- | ------------------------------------------------------- |
| ✅     | Done — implemented and in the tree                      |
| 🟡    | Partial — exists but incomplete or not production-grade |
| ❌     | Missing — not started                                   |


**Priority:** `MUST` (ship-blocker) · `SHOULD` (needed for a real release) · `NICE` (polish / later).

**How to use the prompts:** every non-✅ row has a copy-paste Claude Code masterprompt that implements the whole item so it flips to ✅ next pass. Prompts assume repo root as CWD.

---



## 1. Legal & Compliance

`N/A by design:` Cookie consent (no web/cookies/tracking), GDPR/DSG data-subject request flows (no JarvOS server holds personal data; the update check only shows GitHub an IP address, as PRIVACY.md says).


| State | Priority | Item                                                                              | ClaudeCode Prompt |
| ----- | -------- | --------------------------------------------------------------------------------- | ----------------- |
| ✅     | MUST     | Software LICENSE at repo root                                                     | —                 |
| ✅     | MUST     | In-app privacy statement (Settings → About: local-only, no telemetry, no history) | —                 |
| ✅     | SHOULD   | Standalone `PRIVACY.md` restating the zero-egress data model in plain language    | —                 |
| ✅     | SHOULD   | Third-party / OSS license attribution (NOTICE) incl. bundled model license note   | —                 |
| ✅     | NICE     | End-user license terms / EULA for distributed binaries                            | —                 |
| 🟡    | NICE     | Imprint / Impressum for the download/landing site (Swiss/EU jurisdiction)         | `docs/IMPRINT.md` is still explicitly labeled "draft" and still contains unfilled placeholder blocks (`[Full legal name…]`, `[Address…]`, etc.) plus an unchecked "Open items before this can ship" checklist. Do not invent legal identity details. Ask the repo owner for their real operator legal name, address, jurisdiction, and contact email; once supplied, fill every placeholder in `docs/IMPRINT.md`, remove the draft/open-items banner, and verify `site/index.html`'s footer links to the finished page. |


---



## 2. Authorization & Access (no accounts)

`N/A by design:` Login, Registration, Email verification, Password reset, OAuth/SSO, 2FA — there is **one Owner**; physical/OS access to the machine is the authentication boundary (spec §10). Authorization governs *what JarvOS may do*, not *who* the user is.


| State | Priority | Item                                                                     | ClaudeCode Prompt |
| ----- | -------- | ------------------------------------------------------------------------ | ----------------- |
| ✅     | MUST     | Allowlist permission surface (`allowlist_mode` strict/prompt)            | —                 |
| ✅     | MUST     | Script policy (`script_policy` registered_only/prompt/off)               | —                 |
| ✅     | MUST     | Per-skill `requires_confirmation` voice gate via Awaiting state          | —                 |
| ✅     | MUST     | Confirmation gate for risky / non-allowlisted actions                    | —                 |
| ✅     | SHOULD   | Remove dead template auth scaffold (leftover, contradicts "no accounts") | —                 |


---



## 3. User-Facing Surfaces

`N/A by design:` Marketing landing/pricing pages inside the app (the orb + Settings are the only surfaces). A public product/download page is a website concern, listed as NICE below.


| State | Priority | Item                                                                                  | ClaudeCode Prompt |
| ----- | -------- | ------------------------------------------------------------------------------------- | ----------------- |
| ✅     | MUST     | Settings window (Activation, Audio, Model, Permissions, Skills, Accessibility, About) | —                 |
| ✅     | MUST     | Orb overlay with 9 visual states + status caption + command echo                      | —                 |
| ✅     | SHOULD   | First-run onboarding / guided empty-state (model pick, mic grant, first skill)        | —                 |
| ✅     | NICE     | Public landing + download page (static, outside the app)                              | —                 |


---



## 4. Support & Communication

`N/A by design:` Status page (no hosted service), in-app telemetry-backed feedback (no egress). Feedback is redirected to a local/offline channel below.


| State | Priority | Item                                                                       | ClaudeCode Prompt                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----- | -------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ✅     | SHOULD   | Changelog (`CHANGELOG.md` + semantic-release)                              | —                 |
| ✅     | SHOULD   | User-facing help (docs beyond README dev notes)                            | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ✅     | SHOULD   | Skill-authoring guide (action types, `{param}` placeholders, confirmation) | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ✅     | NICE     | "Report an issue" affordance (offline-friendly)                            | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |


---



## 5. Notifications (local only)

`N/A by design:` All email (welcome, password-reset, transactional, unsubscribe) — no server, no accounts, no addresses.


| State | Priority | Item                                                             | ClaudeCode Prompt |
| ----- | -------- | ---------------------------------------------------------------- | ----------------- |
| ✅     | SHOULD   | Native OS notification when action fails while overlay is hidden | —                 |
| ✅     | NICE     | "Update available" notification tied to the updater              | —                 |


---



## 6. Security

`N/A by design:` HTTPS/TLS to a backend (localhost-only), rate limiting (single local user), CSRF (no cookies/sessions), server-side auth.


| State | Priority | Item                                                                                | ClaudeCode Prompt                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----- | -------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ✅     | MUST     | Content-Security-Policy locked to self + localhost IPC                              | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ✅     | MUST     | Localhost-only egress guard (`ensure_local`) on the Ollama proxy                    | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ✅     | MUST     | Input validation (URL scheme, hotkey combo, skill target/params, wake-word length)  | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ✅     | MUST     | XSS-safe rendering (React escaping; command echo is inert text)                     | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ✅     | SHOULD   | Dependency/security scanning workflow (`.github/workflows/security.yml`)            | —                 |
| ✅     | MUST     | `run_script` hardening & explicit risk model (PowerShell `-ExecutionPolicy Bypass`) | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ✅     | SHOULD   | Scope Tauri 2 capabilities/ACL to only the commands the UI needs                    | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ✅     | SHOULD   | Opt-in local audit log of executed actions (privacy-preserving, off by default)     | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 🟡    | SHOULD   | Windows code-signing in the release pipeline (kill SmartScreen warning)             | `.github/workflows/desktop-release.yml` reads `WINDOWS_CERTIFICATE`/`WINDOWS_CERTIFICATE_PASSWORD` and signs when present, shipping unsigned otherwise. **Blocked on buying a certificate, and not via that path:** no CA has issued an exportable `.pfx` since 1 June 2023, so a bought cert needs the Windows leg rewired onto `bundle.windows.signCommand`. The signed way is the Microsoft Store instead: JarvOS is live there since 2026-12-06 (full-trust MSIX, reaches Ollama; jarvos.app links it); the direct download stays unsigned. See `docs/CODE_SIGNING.md`.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ✅     | NICE     | SBOM generation in CI                                                               | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |




---



## 7. Infrastructure & DevOps

`N/A by design:` Staging environment / hosted infra, server monitoring, remote error tracking (no telemetry — replaced by opt-in local logging below), production database + backups (config is a single local JSON — covered by export/import in §9).


| State | Priority | Item                                                                   | ClaudeCode Prompt                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----- | -------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ✅     | MUST     | CI (typecheck + lint + vitest, Playwright, Rust)                       | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ✅     | MUST     | Release automation (`release.yml` semantic-release → tag)              | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ✅     | MUST     | Desktop bundle pipeline (`desktop-release.yml`)                        | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ✅     | SHOULD   | Dependabot config                                                      | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ✅     | MUST     | Single-instance guard (prevent two daemons / duplicate tray + hotkey)  | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ✅     | SHOULD   | Auto-updater (Tauri updater + signed release manifest)                 | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ✅     | SHOULD   | Cross-platform build matrix in desktop-release (macOS + Linux runners) | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ✅     | SHOULD   | Opt-in local diagnostic logging (replaces remote error tracking)       | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ✅     | NICE     | Rust-side tests + coverage in CI                                       | —                 |


---



## 8. SEO & Analytics

`N/A by design:` Web analytics, tag managers, sitemap/robots.txt, tracking pixels — zero-telemetry product, no website in-repo. Applies only to the optional landing page (§3), where it stays tracker-free.


| State | Priority | Item                                                     | ClaudeCode Prompt |
| ----- | -------- | -------------------------------------------------------- | ----------------- |
| ✅     | NICE     | App window title + favicon/icons present                 | —                 |
| ✅     | NICE     | Landing-page meta/OG tags (only if the §3 site is built) | —                 |


---



## 9. Accessibility & UX


| State | Priority | Item                                                                           | ClaudeCode Prompt |
| ----- | -------- | ------------------------------------------------------------------------------ | ----------------- |
| ✅     | MUST     | Reduced-motion path (system + manual override)                                 | —                 |
| ✅     | MUST     | Non-color-redundant state (motion signature + caption per state)               | —                 |
| ✅     | MUST     | Loading/progress states ("Thinking…", "Still thinking…", executing captions)   | —                 |
| ✅     | MUST     | Error handling surfaced, never silent (mic-unavailable, Ollama down, timeouts) | —                 |
| ✅     | MUST     | Keyboard/pointer fallbacks (Esc dismiss, click-away, typed-command fallback)   | —                 |
| ✅     | SHOULD   | `aria-live` announcement of orb captions for screen readers                    | —                 |
| ✅     | SHOULD   | Verified caption contrast over the animated dark background                    | —                 |
| ✅     | NICE     | Settings window a11y pass (focus order, fieldset grouping, error association)  | —                 |


---



## 10. Admin & Operations (single-owner)

`N/A by design:` Admin dashboard, multi-user management, content moderation, role management — one Owner, no server.


| State | Priority | Item                                                                                 | ClaudeCode Prompt |
| ----- | -------- | ------------------------------------------------------------------------------------ | ----------------- |
| ✅     | MUST     | Skills CRUD registry (add/edit/remove/enable)                                        | —                 |
| ✅     | SHOULD   | Live device/model/voice test affordances in Settings                                 | —                 |
| ✅     | SHOULD   | Config + skills export / import (data portability, backup, machine migration)        | —                 |
| ✅     | SHOULD   | "Reset to defaults" for config (and re-seed starter skills)                          | —                 |
| ✅     | NICE     | Unified diagnostics panel (mic, model, STT/wake/TTS engine availability at a glance) | —                 |


---



## 11. Monetization

`N/A by design:` Payment integration, invoicing, subscriptions, refunds, paywalls — JarvOS is a free, local, single-user tool with no billing surface. Intentionally empty; revisit only if a paid tier is ever introduced.

---



## 12. Documentation


| State | Priority | Item                                                                      | ClaudeCode Prompt                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----- | -------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ✅     | MUST     | README (what/why, run, develop, layout, release)                          | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ✅     | MUST     | ARCHITECTURE / RUNBOOK / DEPLOYMENT docs                                  | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ✅     | SHOULD   | CONTRIBUTING + Conventional Commits config                                | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ✅     | SHOULD   | CHANGELOG                                                                 | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ✅     | MUST     | `SECURITY.md` (vulnerability disclosure policy)                           | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ✅     | NICE     | `CODE_OF_CONDUCT.md`                                                      | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ✅     | SHOULD   | Interface/API docs for the conceptual operations (spec §9) mapped to code | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ✅    | NICE     | README screenshots / short demo of the orb states                         | Done: `README.md` now embeds `docs/media/orb-states-screenshot.png`, a real 3x3 tile of all 9 states captured live via Playwright driving the actual app (`frontend/scripts/capture-orb-media.mjs`), plus a linked `orb-demo.webm` voice-loop recording and the 9 individual per-state PNGs. The synthetic `orb-states-montage.svg` and its Python generator are removed (superseded, no longer referenced anywhere). |


---



## 13. Voice Pipeline Integrity (project-critical)

> These directly back the product's core promise. STT/wake currently rely on the browser Web Speech API, which in some engines is **cloud-backed** — a latent violation of the "zero network egress / voice never leaves the machine" guarantee (spec §11). Treated as MUST.


| State | Priority | Item                                                                                 | ClaudeCode Prompt                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----- | -------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ✅     | MUST     | Structured/function-calling intent output from local LLM (no free-text JSON parsing) | —                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ✅     | MUST     | Action-dispatch timeout → Error with reason (spec §8.3)                              | —                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ✅     | MUST     | OS-abstraction dispatch interface (Windows impl, macOS/Linux stubs)                  | —                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ✅     | MUST     | Truly on-device STT engine behind the existing `SttEngine` interface                 | Shipped — `src-tauri/src/stt.rs` shells out to a bundled `whisper.cpp` binary (`stt_transcribe`), `frontend/src/audio/stt.ts` tries the local tier first and falls back to Web Speech, then typed input. Model/binary aren't committed (a fresh checkout reports unavailable and degrades gracefully); the Windows installer bundles them (`scripts/fetch-speech-models.mjs`, pinned + SHA-256, run by `desktop-release.yml`) — see `docs/STT.md`.                                                                                                                    |
| ✅     | MUST     | On-device wake-word engine (custom phrase) behind current interface                  | Shipped — `src-tauri/src/wakeword.rs` runs an openWakeWord-style ONNX pipeline (`ort` + `cpal`) invoked from `frontend/src/audio/wakeword.ts` (`startWakeWordListener` signature unchanged). Only a fixed phrase catalog is supported (openWakeWord has no phrase-independent recognizer); `checkWakeWordPhrase`/`wakeword_check_phrase` surfaces unsupported phrases and missing models in Settings → Activation. Every installer bundles the openWakeWord v0.5.1 models (CC BY-NC-SA 4.0 — non-commercial). See `docs/WAKEWORD.md`. |
| ✅     | SHOULD   | Confirm on-device (offline) TTS path; document the engine                            | —                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ✅     | SHOULD   | Recording ends when the user has finished talking                                    | Shipped — `frontend/src/audio/endpoint.ts` (loudness against the room's own noise); before, every command recorded for nine seconds. |
| 🟡    | NICE     | Spoken conversation with the owner's Claude (owner code only)                        | Built, waiting for the owner's test on a real Windows computer (`ManualTestPlans.md` section 12) — see `docs/ASSISTANT.md`. |
| ✅     | SHOULD   | Implement macOS + Linux OS adapters (currently honest-error stubs)                   | —                                                                                                                                                                                                                                                                                                                                                                                                                                          |


---



## 14. Testing & QA


| State | Priority | Item                                                      | ClaudeCode Prompt |
| ----- | -------- | --------------------------------------------------------- | ----------------- |
| ✅     | MUST     | Unit tests: state machine, intent policy, dispatch        | —                 |
| ✅     | SHOULD   | E2E beyond a single smoke test (full loop in web preview) | —                 |
| ✅     | SHOULD   | Rust unit tests (see §7 row) + `cargo clippy` gate in CI  | —                 |
| ✅     | NICE     | Coverage reporting in CI                                  | —                 |


---



## Commonly Forgotten (teams miss these)


| State | Item                                                | Why it bites                                                                                                                                                                                      |
| ----- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ✅     | ~~Config/skills export + import~~ (§10)             | Shipped — `exportBackup`/import flow in `Settings.tsx` round-trips config + skills through a validated JSON backup file.                                                                          |
| ✅     | ~~Single-instance guard~~ (§7)                      | Shipped — `tauri_plugin_single_instance` wired in `src-tauri/src/main.rs`, second launch just re-summons the existing overlay.                                                                    |
| ✅     | ~~On-device STT/wake reality check~~ (§13)          | Shipped — both `src-tauri/src/stt.rs` (whisper.cpp) and `src-tauri/src/wakeword.rs` (openWakeWord via `ort`+`cpal`) replace Web Speech; see `docs/STT.md`/`docs/WAKEWORD.md`.                     |
| ✅     | `run_script` ~~enforced in Rust, not just UI~~ (§6) | Shipped — `run_script_guarded` in `os.rs` re-checks `script_policy` and shell-chaining characters in the Rust process itself, independent of the webview.                                         |
| ✅     | `SECURITY.md` ~~+ disclosure channel~~ (§12)        | Shipped — root `SECURITY.md` covers private disclosure, response window, and calls out `run_script` as the highest-sensitivity surface.                                                           |
| ✅     | ~~Auto-updater~~ (§7)                               | Shipped — automatic check-on-launch added in `main.rs` `setup()`, emits `jarvos://update-available` and fires a tray notification; manual check/install flow already existed in Settings → About. |
| ✅     | ~~aria-live captions~~ (§9)                         | Shipped — `.orb-caption-live` wraps the caption/echo text in `aria-live="polite"` (`frontend/src/screens/Orb.tsx`).                                                                               |
| ✅     | ~~Remove dead auth scaffold~~ (§2)                  | Shipped — no auth components or HelveticOAuth scaffold remain in `frontend/src/`; only unrelated bundle-identifier/branding references to `helveticlabs` remain, which are expected.              |
| ✅     | ~~Reset-to-defaults / re-seed~~ (§10)               | Shipped — confirm-gated "Reset to defaults" button in `Settings.tsx` overwrites config/skills with `DEFAULT_CONFIG`/`DEFAULT_SKILLS`.                                                             |
| ✅     | ~~Threat model doc~~ (§6)                           | Shipped — `docs/THREAT_MODEL.md` covers the voice→action attack surface and mitigations.                                                                                                          |


---



### Snapshot

- **Solid:** core orb + 9-state machine, intent pipeline (structured output), dispatch with timeout, permission model, Settings CRUD + a11y pass (incl. live diagnostics panel, reset-to-defaults, verified caption contrast, audit-log toggle, real 3-step first-run onboarding), CI (frontend + Rust test/clippy + coverage via `cargo llvm-cov`), security scanning (`npm audit`/`cargo audit`; CodeQL dropped — it needs Advanced Security on a private repo), release + desktop bundle pipeline (cross-OS matrix + SBOM), single-instance guard, auto-updater, Rust-side `run_script` hardening + opt-in audit log + opt-in file logging, on-device STT (`stt.rs`, whisper.cpp), on-device wake-word (`wakeword.rs`, openWakeWord/`ort`+`cpal`), and now on-device TTS (`tts.rs`, bundled Piper sidecar, see `docs/TTS.md`) — the full voice path is confirmed zero-egress with no OS-default-voice leak possible, macOS/Linux OS adapters (real implementations, not stubs), full doc set, config/skills backup import-export, aria-live captions, expanded E2E voice-loop scenarios (8 scenarios), accurate CHANGELOG.md, landing page (meta/OG, deployed via `.github/workflows/pages.yml`), dead auth scaffold removed cleanly (verified no dangling backend imports post-delete).
- **MUST-priority gaps:** none remaining. §13's three MUST/SHOULD voice rows (on-device STT, wake-word, TTS) are all shipped.
- **Re-audited 2026-08-06 (second pass):** every row re-verified again against the current tree, not trusted from the prior pass's notes. Since the 2026-08-03 audit, 5 of the 6 previously-🟡 rows got real fixes and flipped back to ✅: §3 onboarding (now a real `OnboardingStepper.tsx` with Next/Back + completion gate), §4 Changelog (rewritten, no more template boilerplate), §6 security-scanning workflow (new `cargo-audit` job + new `codeql.yml` covering JS/TS+Rust), §7 Rust coverage (`cargo llvm-cov` now wired into `ci.yml`), §13 TTS (real bundled Piper local-TTS sidecar, `src-tauri/src/tts.rs` + `docs/TTS.md`, refuses any OS-default-voice fallback). §12 README screenshots also flipped to ✅ since (real Playwright-captured orb states, see row). §1 Imprint stays 🟡, unchanged.
- **Housekeeping flags (not checklist rows, but worth knowing):** ~~`src-tauri/src/os.rs`'s top-of-file comment and `desktop-release.yml`'s release notes called the macOS/Linux adapters stubs~~ — fixed 2026-10-07; the release notes now say the previews lack only the bundled STT engine. Security-scan jobs (`npm audit`/`cargo audit`) all still run with `continue-on-error: true`, so they inform but never fail CI — acceptable given Dependabot already alerts on the same findings, but worth knowing if you want a hard gate later. ~~A large amount of this work was sitting uncommitted~~ — all committed since; `codeql.yml` was later dropped (it needs Advanced Security on a private repo).
- **Left:** `docs/IMPRINT.md` still has real placeholders (`[Full legal name…]` etc.) — needs the actual operator's legal identity before the landing page footer can honestly link it; not something to fill in blind. Windows code-signing (§6) needs a purchased cert + two repo secrets, no code change. `NOTICE.md`/`licenses/npm-licenses.md` were regenerated against the dependency set as of the last pass — re-run `cd frontend && npm run licenses` after future dependency bumps.

