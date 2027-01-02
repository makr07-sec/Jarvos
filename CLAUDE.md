# CLAUDE.md — JarvOS

Project memory for Claude sessions. Generated from `app-template`.

## What this is

JarvOS — a **local-first desktop voice assistant** whose entire interface is a single
reactive orb. Desktop via **Tauri** (Rust shell); desktop-only by design — the template's
Capacitor mobile shell and FastAPI backend were removed 2026-09-19. Core loop is fully
on-device: wake word/hotkey → on-device STT → local LLM (Ollama) intent resolution →
OS action dispatch (launch app / open URL / run registered script) → TTS reply.
No chat log, no history persistence, zero network egress (Ollama is localhost) except the opt-in SignalForge inbox
and notes search (`src-tauri/src/inbox.rs`, only with a user-supplied API key), the opt-in Claude reasoning core
(`src-tauri/src/claude.rs`: the user's own Anthropic key, or the owner-only Claude Code path in the
hidden developer options; no tools, every action still passes `decide()`), the owner-only spoken
conversation (`src-tauri/src/assistant/`, `src-tauri/src/speech/`, `frontend/src/conversation/`:
Claude Code with tools, every call checked in `assistant/guard.rs`; **what it may do is an owner
decision, listed in `docs/ASSISTANT.md`: change it only on the owner's word**; its briefing asks
Open-Meteo and the SRF or BBC feed, and Gmail and Google Calendar through the user's Claude account
once switched on), the custom connection in
the developer options (`src-tauri/src/connector.rs`: the user's own service at a saved address,
contract in `docs/CONNECTOR.md`) and the update check (at launch and on request). Also: opt-in "rewrite selected
text" global hotkey (`src-tauri/src/rewrite.rs`) and opt-in start at Windows sign-in (one HKCU Run
value, `src-tauri/src/autostart.rs`; in the Microsoft Store copy the package's startup task).
Microsoft Store: full-trust MSIX of the MSI's install folder (`src-tauri/msix/`,
`scripts/build-msix.ps1`, `store.rs`); a Store copy never updates itself.
Spec: `handoff/JarvOS-spec.md`; visual reference: `handoff/Design/`.

## Tech stack

- **Shared frontend:** Vite + React + TypeScript (strict), Vitest, Playwright. In `frontend/`.
- **Desktop:** Tauri 2 (`src-tauri/`, Rust). Bundles for macOS/Windows/Linux.

## Layout

```
frontend/    Vite/React/TS SPA (the orb UI), e2e/
src-tauri/   Tauri desktop shell (Cargo.toml, tauri.conf.json, src/main.rs, icons/)
scripts/     release helpers (speech-model fetch, Windows runtime check, download mirror,
             Microsoft Store submission: msstore.py)
site/        static landing page, deployed to Vercel by pages.yml; its legal pages are generated
             from the documents and committed (`npm run site:pages` in frontend/, CI checks)
docs/        ARCHITECTURE, RUNBOOK, DEPLOYMENT, USER_GUIDE, IMPRINT, STT/TTS/WAKEWORD,
             ASSISTANT (owner-only conversation), CODE_SIGNING
.github/     workflows/ (ci, desktop-release, dl-publish, hub-sync, keep-dependabot-branch,
             msix, msstore, pages, release, security), dependabot.yml
```

## Commands

```bash
cd frontend && npm ci
npm run dev            # web preview of the shared UI
npm run tauri:dev      # desktop (Tauri)
npm run typecheck && npm test && npm run e2e
```

## Release model

Push to `main` → `release.yml` (semantic-release) tags `vX.Y.Z` + CHANGELOG + GitHub Release.
The tag triggers `desktop-release.yml` (Tauri bundles). See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

**User release notes** live in `docs/RELEASE_NOTES.md`, written by hand: one entry per
released version (the number this PR releases, which the squash title's type decides — the
user-changelog script prints it; today's date), plain words, nothing internal (no security
specifics, repo files, private links or issue numbers). `dl-publish.yml` publishes the tag's
entry (`scripts/release-notes.mjs`) as the public download notes; the root `CHANGELOG.md` is
semantic-release's developer log and never reaches users. Check with the user-changelog skill
before every PR.

## Conventions

- **Every text a person reads exists in English and German** — app, shell messages, tray,
  website, store listing. Write both at once, side by side: `tr("English", "Deutsch")` (JSX
  too) or `{ en, de }` in the frontend, `tr()` / `trf!` (`src-tauri/src/lang.rs`) in Rust,
  `data-l="en"` / `data-l="de"` on jarvos.app (`site/lang.js`). German is Swiss: "ss", never
  the sharp s, and "du". Legal texts and release notes stay English.
  `src/i18n/literals.test.ts` fails on English-only text in the frontend; check new screens in
  German at 320 px.
- **Text is never cut off.** No `text-overflow: ellipsis`, `nowrap` or clipping on anything a
  person reads. Let it wrap (`overflow-wrap: anywhere` for URLs and paths) and check a 320px
  phone width, not only the desktop.
- Conventional Commits required. TypeScript strict.
- Secrets only in CI / `.env`; never commit signing keys, keystores, or provisioning profiles.
