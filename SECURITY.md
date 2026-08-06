# Security Policy

JarvOS is a local-first desktop app that dispatches real OS actions (launching
apps, opening URLs, running scripts) from voice/text intent. Please report
vulnerabilities privately so we can fix them before they're public.

## Reporting a vulnerability

**Do not open a public issue.** Report privately via
[GitHub Security Advisories](../../security/advisories/new) for this repository
("Report a vulnerability" under the Security tab). If you can't use GitHub
Advisories, contact a maintainer directly instead of filing a public issue.

Include what you'd include in any good report: affected version/commit,
reproduction steps, impact, and any relevant logs or PoC. We'll acknowledge
new reports within **5 business days** and aim to ship a fix or mitigation
within **90 days** of confirmation, sooner for critical issues. We'll keep you
updated as we work the report and credit you in the advisory unless you'd
rather stay anonymous.

## Supported versions

JarvOS is pre-1.0 and ships continuously via semantic-release. Only the
**latest released version** (see [Releases](../../releases)) is supported;
please upgrade before reporting to confirm the issue still reproduces.

## Highest-sensitivity surface

The **`run_script`** skill action is the most sensitive part of JarvOS: it
executes an arbitrary local script (via PowerShell on Windows — see
`src-tauri/src/os.rs`) with the same privileges as the signed-in user. It is
gated by `script_policy` (`registered_only`/`prompt`/`off`) enforced twice:
once in the frontend (`frontend/src/llm/intent.ts`) before an intent is even
proposed, and again in Rust (`os::run_script_guarded`, called from
`dispatch_action` in `main.rs`) so a compromised or buggy webview can't reach
`Command::spawn` by calling the Tauri command directly. See
[`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md) for the full attack surface
and known residual risks. Vulnerability reports touching intent parsing, the
allowlist/strict-vs-prompt policy, or `run_script`/`launch_app`/`open_url`
dispatch are especially high priority — please flag them as such in your
report.

See [`PRIVACY.md`](PRIVACY.md) for what data JarvOS touches and the
`ensure_local` network restriction that keeps it talking only to a local
Ollama instance.
