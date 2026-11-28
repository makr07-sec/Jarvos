# Contributing — JarvOS

Participation in this project is governed by our
[Code of Conduct](CODE_OF_CONDUCT.md); by contributing you agree to abide by it.

## Conventional Commits (required)

semantic-release reads commit messages: `feat` (minor), `fix`/`perf` (patch),
`BREAKING CHANGE:` (major). The `vX.Y.Z` tag it pushes triggers the desktop release
workflow.

## Workflow

1. Branch from `main`.
2. Frontend: `cd frontend && npm ci && npm run typecheck && npm test && npm run e2e`.
3. Desktop: `npm run tauri:dev` — that's the only shell; JarvOS is desktop-only.
4. Open a PR; keep CI green. Merge to `main` → semantic-release tags a version → desktop builds run.

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## License of contributions

JarvOS is licensed under the PolyForm Noncommercial License 1.0.0 and also sold under commercial
licenses. By opening a pull request you agree that your contribution may be distributed under both:
the PolyForm license and any commercial license HelveticLabs grants.
