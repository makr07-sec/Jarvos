# Contributing — JarvOS

Participation in this project is governed by our
[Code of Conduct](CODE_OF_CONDUCT.md); by contributing you agree to abide by it.

## Conventional Commits (required)

semantic-release reads commit messages: `feat` (minor), `fix`/`perf` (patch),
`BREAKING CHANGE:` (major). The `vX.Y.Z` tag it pushes triggers the desktop / Android / iOS
release workflows.

## Workflow

1. Branch from `main`.
2. Frontend (shared): `cd frontend && npm ci && npm run typecheck && npm test && npm run e2e`.
3. Desktop: `npm run tauri:dev`. Mobile: `npm run build && npx cap sync && npm run cap:android` (or `cap:ios`).
4. Optional backend: `cd backend && pip install -e ".[dev]" && pytest -m regression`.
5. Open a PR; keep CI green. Merge to `main` → semantic-release tags a version → platform builds run.

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) and [docs/STORE_LISTING.md](docs/STORE_LISTING.md).
