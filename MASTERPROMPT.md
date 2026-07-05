This repo was already generated from a canonical template (`web-template` or
`app-template`) — `backend/`, `frontend/` (and `src-tauri/`/`fastlane/` if mobile/desktop),
`docs/`, and `.github/workflows/` already exist. Do not re-scaffold or restructure them.
Your job is to read `handoff/` and turn this scaffold into the actual working product it
describes. Only ask me if something is genuinely undecidable from the files below.

### 1. Read everything first, in this order

1. `handoff/*.md` — the project requirements/spec file. Source of truth for features,
   scope, data model, and any explicit tech choices. Read it in full.
2. `handoff/Design/` — every `*.dc.html` file and the design document (`*Design Document*`
   / `*-Design-Document.md`). These define the visual system: layout, color palette,
   typography, spacing, component states, and screen flows. Treat them as pixel-fidelity
   references, not loose inspiration — match them, don't reinterpret them.
3. Favicon/icon assets directly under `handoff/` (`.ico`, `.svg`, `.png` variants,
   `site.webmanifest` if present). These are final assets, not placeholders.
4. This repo's own `docs/ARCHITECTURE.md` and `docs/DEPLOYMENT.md`, plus
   `../00_infra/DEPLOYMENT.md` (fleet ground truth) if reachable — these govern *how* the
   app is built and deployed. Follow them over anything `handoff/` implies about hosting.
5. The existing scaffold itself (`backend/`, `frontend/`, `.github/workflows/`,
   `CLAUDE.md`) — read it before writing anything, so new code matches its existing
   conventions, folder layout, and config rather than introducing a second style.

### 2. Confirm the project shape (already decided by the scaffold)

- `src-tauri/` and/or `fastlane/` present → **app-template** shape: shared `frontend/`
  (Vite + React + TS) drives Tauri (desktop) and/or Capacitor (mobile); `backend/` is
  optional (sync/accounts/billing only).
- `docker-compose.prod.yml` present, no `src-tauri/` → **web-template** shape: `backend/`
  (FastAPI, Python 3.12, `pyproject.toml`, package `app`) + `frontend/` (Vite + React +
  TypeScript strict, Tailwind, Vitest, Playwright).
- Don't second-guess this against the spec — if `handoff/` implies a different platform
  than the scaffold already chosen, flag it in your summary instead of switching shapes.

### 3. Build the whole product, not a skeleton

- Implement every feature described in the spec file — this is a full working
  application, not a scaffold with TODOs. No stub endpoints, no "coming soon" screens.
- Match the design files exactly: colors, fonts, spacing, component states (hover/empty/
  error/loading), and screen-to-screen flow. If the design document specifies a design
  token/system (CSS variables, Tailwind theme extension, etc.), implement it as such
  rather than hardcoding values inline.
- Install the favicons/icons from `handoff/` into the correct existing locations
  (`frontend/public/` for web, plus platform icon sets under `src-tauri/icons/` /
  Capacitor resources if applicable) — regenerate any missing intermediate sizes from the
  largest source asset rather than leaving gaps.
- Wire up a real data layer per the spec (Supabase by default, per `DEPLOYMENT.md`,
  unless the spec explicitly calls for self-hosted Postgres) — no mocked data left in
  the shipped app.

### 4. Non-negotiable conventions (already encoded in the scaffold — preserve them)

- `GET /health` → `{"status":"ok"}` on any backend — load-bearing deploy contract.
- All secrets/URLs/keys via env vars, never hardcoded; commit only `.env.example`
  (real `.env` stays gitignored).
- TypeScript strict on the frontend; mypy strict on any Python backend.
- Conventional Commits (feat/fix/chore/docs/ci/refactor/build/test/perf) — semantic-release
  is already wired in this repo.
- CORS via a `CORS_ORIGINS`/`ALLOWED_ORIGINS` env var, not a hardcoded list.
- Don't touch `.github/workflows/`, `Dockerfile`, or release config unless the feature
  work genuinely requires it (e.g. a new env var needs adding to `.env.example` and CI).
- Lowercase-only image/repo names.

### 5. When you're done, report back

Give me:

- A one-paragraph summary of what was built and any spec items you interpreted or
  deferred (with reasoning).
- Exact local run commands (dev server(s), test suite(s), lint/typecheck).
- Any new env vars added to `.env.example` and why.
- Anything you deliberately left out of scope, and anything in `handoff/` that
  conflicted with the existing scaffold/docs.

### 6. Rules

- Ask me only about things not answerable from `handoff/` or this repo's `docs/`
  (e.g. a domain name, a third-party API key, a business rule genuinely missing from
  the spec).
- Don't invent scope beyond the spec, and don't cut scope the spec asks for.
- If the spec and the design files disagree, the design files win on visuals, the spec
  wins on behavior/data — flag the conflict in your summary either way.
- Don't perform any deploy/DNS/VPS/git-push actions — implementation only.

---

## Usage

1. Copy the project's handoff folder from `00_Ablage/Docs/<Project> Files/` into the
   project repo root as `handoff/` (keep `handoff/Design/` as-is).
2. `cd` into that project folder.
3. Run Claude Code Fable there and paste the prompt above unmodified.
