# Threat Model — voice → script attack surface

Scope: the path from spoken/typed input to a real OS process being spawned,
with emphasis on `run_script` (spec §10: "**Highest-risk surface** =
`run_script`. MVP default: registered named scripts only, no free-form shell
from voice."). This document assumes the reader has read
[`../handoff/JarvOS-spec.md`](../handoff/JarvOS-spec.md) §7 (data model), §8.3
(dispatch rules) and §10 (authN/authZ), and [`../SECURITY.md`](../SECURITY.md)
for the disclosure process.

## Trust model (spec §10)

JarvOS has **one human role, Owner, and no login** — physical/OS access to
the machine *is* the authentication boundary. There is nothing for this
document to say about authentication; the only lever is **authorization**:
what JarvOS is allowed to *do* once it has resolved an intent, regardless of
who or what produced that intent. That framing matters here because several
of the residual risks below are really "the mic/LLM can't tell a spoofed or
injected instruction from the Owner's" — which spec §10 has already ruled
out of scope for authentication, but which this document still has to name
as an authorization-adjacent risk.

## Data flow (trust boundaries crossed)

```
mic audio
  │  (1) physical/ambient trust boundary — anything the mic hears is "the Owner"
  ▼
on-device STT → transcript
  │  (2) LLM boundary — Ollama, localhost only (ensure_local, main.rs);
  │      or, opt-in, Claude at api.anthropic.com (claude.rs, no tools)
  ▼
resolveIntent() → { action_type, target, params, confidence, speech }
  │  (3) policy boundary #1 — frontend/src/llm/intent.ts decide()
  │      allowlist_mode / script_policy / requires_confirmation
  ▼
execute | confirm (voice yes/no, §6.4) → pending action
  │  (4) IPC boundary — frontend/src/dispatch/dispatch.ts → platform.ts
  │      invoke("dispatch_action", { actionType, target })
  ▼
src-tauri/src/main.rs :: dispatch_action  (Tauri command, capabilities/default.json)
  │  (5) policy boundary #2 — os::run_script_guarded (NEW, this change)
  ▼
src-tauri/src/os.rs :: adapter().run_script()
  │  (6) process boundary — spawns powershell/sh as the logged-in user
  ▼
arbitrary local code execution, Owner's privileges
```

Boundary (3) is enforced entirely in TypeScript running inside the Tauri
webview. Before this change, boundary (5) did not exist — `dispatch_action`
called `adapter.run_script()` unconditionally, so (3) was the *only* gate
between an LLM-produced string and `Command::spawn`.

## Attackers / failure modes considered

| # | Actor / trigger | What they control | Why it matters |
|---|---|---|---|
| A | Ambient/replayed audio (TV, video call, another person in the room, a deliberately crafted audio clip) | The transcript STT produces | Spec §10 treats anything the mic hears as the Owner — there's no speaker verification. This is an accepted design tradeoff (see Residual risks), not a bug. |
| B | Indirect prompt injection via skill names/descriptions or transcript content fed to the local LLM | The structured intent the LLM emits (`action_type`, `target`, `speech`) | The Skill registry's `name`/`description` fields (spec §7) are supplied to the LLM as part of intent resolution (spec §8.2 step 1); a maliciously renamed/aliased skill, or phrasing designed to make the LLM emit an `adhoc` run_script intent, is untrusted input to boundary (3). |
| C | A compromised/buggy renderer process, a bug in the React state machine, or arbitrary JS run in the webview (e.g. via devtools) | A direct `invoke("dispatch_action", { actionType: "run_script", target: <anything> })` call, bypassing `decide()` in `intent.ts` entirely | This is the gap boundary (5) closes. `capabilities/default.json` grants `allow-dispatch-action` to both `main` and `settings` windows unconditionally — Tauri's capability ACL scopes by *command name*, not by parameter, so nothing at the IPC layer stops either window from calling `dispatch_action` with `run_script`/anything as target. |
| D | A skills.json entry that was hand-edited or corrupted on disk to point a registered skill's `target` at a shell one-liner instead of a script path | The `target` string that reaches `run_script`, *labeled* as a trusted registered skill | Registry membership is checked by name/alias in `intent.ts::matchSkills`, not by validating the shape of `target`. Rust never re-derives "is this really just a script name" independent of that match. |

## Mitigations

### Enforced in Rust (this change) — `src-tauri/src/os.rs`

`os::run_script_guarded(script_policy, script)` is now the only path from
`dispatch_action` to `adapter().run_script()` (`main.rs`, `dispatch_action`
→ `script_policy()` reads `config.json` fresh, then calls
`run_script_guarded`). It re-derives the spec §8.3 policy decision
independently of whatever the webview already decided:

- **`script_policy = "off"` → hard block, no exceptions.** Every call is
  rejected before `adapter().run_script()` is ever reached — this closes
  attacker C above even if boundary (3) is skipped entirely, and even if a
  future code path adds another way to reach `dispatch_action`.
- **`script_policy = "registered_only"` → shell-chaining reject.**
  `has_shell_chaining()` rejects any target containing `;`, `&`, `|`,
  `` ` ``, `$(`, or an embedded newline/CR — the marks that let one shell
  command spawn or chain into another. A registered `ScriptEntry.target`
  (spec §7) is a single script name/path and never legitimately contains
  these, so this catches attacker D (a corrupted/hand-edited registry entry)
  and narrows attacker C's blast radius even under the default policy.
- **`script_policy = "prompt"` → passed through unchanged.** Free-form
  scripts are allowed by design once the Owner has voice-confirmed
  (`intent.ts`: `"That script isn't registered. Run it anyway?"`); Rust
  does not re-run that confirmation UX, only the `off` hard-block still
  applies.
- **Config read fresh, not cached.** `script_policy()` in `main.rs` reads
  `config.json` on every `dispatch_action` call rather than trusting a value
  the webview passes in, so a stale or spoofed policy value from JS can't
  widen what Rust allows. Missing/corrupt config falls back to
  `registered_only` (the safe default), never to `off` or `prompt`.

### Shell-free URLs and checked app targets — `src-tauri/src/os.rs`

- **`open_url` on Windows no longer goes through `cmd`.** `cmd /C start` ended the command
  at a URL's `&` and ran the rest as a second command, so a URL with
  `?a=1&calc` (proposed by the model in prompt mode, or written in a skill) could start a
  program. URLs now open via `rundll32 url.dll,FileProtocolHandler` with no shell, and
  `validate_url` also refuses spaces, quotes and control characters that could split the
  argument.
- **`launch_app` targets with shell control characters are refused** where they pass
  through a shell (Windows `cmd`: `& | < > ^` and line breaks; Linux `sh`:
  `; & | < > $` backtick and line breaks), because a skill target can carry spoken
  `{parameters}` and an unregistered app name comes from the model.
- **Spoken values in URLs are percent-encoded** (`fillTemplate`, `intent.ts`) and inserted in
  a single pass: speech can't add a query parameter, change the host, or turn into another
  placeholder.

### Claude (opt-in) — `src-tauri/src/claude.rs`

- **Claude's answer is as untrusted as the local model's.** It is the same structured intent,
  re-validated by `coerceIntent()` and gated by `decide()`, the allowlist, `script_policy` and
  `os::run_script_guarded`. Claude gets no tools; a `kind: "answer"` only speaks text.
- **The Anthropic key is write-only from the webview** (`anthropic.json`, owner-only file),
  never in `config.json`, backups or logs; error messages are fixed sentences, never a
  response body. Requests are bounded (message count and size, last turn from the user).
- **The Claude Code path is owner-only.** `claude_intent` with `via: "claude_code"` checks the
  owner code against a SHA-256 built into the app on every call (the code is not in the
  source). The CLI runs without a shell, without tools, MCP servers or user settings and
  hooks, in an empty folder, with `ANTHROPIC_API_KEY` removed from its environment, the prompt
  on stdin, and is killed after 60 s.

### The conversation (owner only) — `src-tauri/src/assistant/`

Here Claude does have tools ([`ASSISTANT.md`](ASSISTANT.md)), so attacker B grows: any web page,
file, note or picture of the screen can carry words meant for Claude.

- **Owner code on every command**, checked in Rust as above; without it the conversation neither
  starts nor takes a request, and the speech commands answer with an error.
- **The gate is outside Claude.** Claude Code asks JarvOS before every tool call (a `PreToolUse`
  hook over the open pipe); `guard.rs` decides from what would happen. The process has three
  built-in tools (Read, WebSearch, WebFetch) and JarvOS's own; no shell, no MCP servers, no user
  settings or hooks, no API key and nothing else that sounds like a secret from the environment.
  Its own deny rules leave secrets out a second time.
- **A yes is given in Rust's terms.** The question text is built in `tools.rs`, never by Claude,
  and comes with the exact command, path or content. The webview only carries the answer back by
  number; a second answer to the same question does nothing. Silence, "stop", a yes taken back, a
  new request or closing the orb is a no. A command is refused when it is too long to read or
  pushes a part of itself out of sight.
- **Getting data out.** Reading anything private marks the conversation; from then on a web
  address asks first and shows itself in full. Addresses with much in them always ask; addresses
  of this computer or the home network are refused. Commands that send are refused.
- **Paths are resolved before they are judged**, so a link, a short name or `..` doesn't hide a
  secret, and network paths are refused before Windows would sign in to them.
- **Jobs** keep the same gate with the project folder as their border. The folders whose files run
  later by themselves are off limits (`.git`, `.husky`, `.claude`), so no hook can be planted
  there, and the project's own Claude settings and hooks are not loaded.
- **Connected apps** (`src-tauri/src/helveticlabs/`). Signing in happens in the browser, never in
  JarvOS. The way back is a one-time code on 127.0.0.1, taken only with our own random `state`, and
  worthless without the PKCE verifier that never left the process. The refresh token lies in an
  owner-only file, never in the settings, the log or the webview; each app gets a short-lived token
  the others refuse. App addresses must be public https and no redirect is followed. What an app
  sends back is content like a web page: it marks the conversation as private, and an app's own
  words can't unlock anything, because whether a tool asks comes from its declared kind, and a tool
  that may delete or doesn't declare itself isn't offered.
- **Mail and calendar** (`courier.rs`, off until switched on) are the likeliest way in for
  attacker B: anyone can send a mail. They are read by a second Claude Code that has seven reading
  tools, no web, no files and none of JarvOS's tools. Its gate is an allowlist in Rust, so a tool
  Google adds later is refused too. What it hands over marks the conversation as private, so from
  then on no address is opened without a yes that shows it in full.
- **What JarvOS noticed about the user** could be planted by a page or a mail. So it is kept apart
  from the memory, and a later conversation only learns that something is waiting, never its words.
  It becomes a memory only after a yes to that sentence.
- **Routines** run without anybody having just spoken. Setting one up that does something asks
  first and shows the request word for word; when it runs, it passes the same gate as a spoken
  request, and a question nobody answers is a no.
- **Instant requests** (`reflex.rs`) come only from what the user said, never from content, and can do
  nothing that Claude would have to ask for: time, timers, programs or skills that are already in the
  list, by their exact name, and volume and music after their one yes.
- **The clipboard** is written only after a yes that shows the text, left out of its history and the
  cloud, and never read.
- **Downloads** (speech files) come from addresses in the code, are checked against SHA-256
  hashes in the code and only then unpacked and used.

### Custom connection (developer option) — `src-tauri/src/connector.rs`

- **The key can't be sent elsewhere.** Address and key are saved together in one owner-only
  file; `connector_call` takes only an action, never a URL, so even a compromised webview
  can't point the key at another host. No redirects are followed. https only, plain http only
  for loopback.
- **Fixed paths, checked inputs.** Four paths under the saved address; an item id is
  `[A-Za-z0-9._-]{1,100}` before it goes into a path; a task is ≤ 2,000 characters.
- **The answer is only spoken.** `speech` (≤ 2,000 characters) and `items` (≤ 20, titles ≤ 300)
  are shown and spoken, never run. Error bodies are never read out.
- **Changes ask first.** In the voice flow (`useJarvos.ts`), passing a task on and
  approving/rejecting always wait for a spoken yes; the decision's question names the item,
  looked up right before asking. This is a UI gate, like `script_policy`: a compromised webview
  could call `connector_call` directly, but only towards the saved address with its own key.

### Already in place elsewhere

- **`ensure_local`** (`main.rs`) restricts the Ollama proxy to
  `127.0.0.1`/`localhost`/`::1` — the LLM that produces intents can't be a
  remote attacker's model, only whatever is running on `localhost`.
- **`requires_confirmation` + voice yes/no** (`intent.ts`, spec §6.4) gates
  any skill flagged as risky behind an explicit confirm step, independent of
  `script_policy`.
- **`allowlist_mode = strict`** rejects unregistered `launch_app`/`open_url`
  targets outright rather than prompting.
- **Multi-step plans** (`intent.ts`) are checked step by step before anything runs, capped at
  4 steps, and ask one yes for the whole plan when any step needs one.
- **`read_clipboard_text`** gives the webview the clipboard text. The frontend calls it only
  when a skill with `{clipboard}` runs, and only for `open_url` targets; a compromised webview
  could read the clipboard at will, the same precondition as attacker C.
- **No persisted transcript/history** (spec §11) limits what a successful
  compromise can exfiltrate after the fact, though it does nothing to
  prevent the initial execution.
- **CSP** (`tauri.conf.json`: `default-src 'self'`, no remote `connect-src`)
  reduces the chance of remote script injection into the renderer in the
  first place, narrowing how attacker C's precondition ("arbitrary JS in the
  webview") could occur.

## Residual risks (accepted for MVP — not fixed by this change)

- **Prompt injection now also reaches Claude** (attacker B), when it is on: skill
  descriptions and the transcript go into its prompt. The mitigations are the same as for the
  local model, since nothing Claude says runs without passing `decide()`.
- **The conversation's command check is a word list.** A program that deletes under a harmless
  name, or a script that was in the folder before, gets past it once the owner says yes to it. A job
  can run the project's own scripts (its tests, for example), and those can do whatever the user
  can. The yes and the visible text are the real border there.
- **A compromised webview (attacker C) could answer the conversation's questions itself**, once
  the owner code is saved: `assistant_answer` can't tell a click from a script. The refusals in
  `guard.rs` hold all the same.
- **A connected app is trusted to describe its tools truthfully.** One that called a deleting tool
  "read-only" would get it past the question. Only apps from the HelveticLabs list are asked, and
  their tokens carry no right to delete.
- **Anyone in the room can talk to it**, like to the rest of JarvOS (no speaker verification,
  below), and so hear what is in the owner's files.
- **A compromised webview could spend the owner's Anthropic key** (attacker C's
  precondition): it can call `claude_intent` with any prompt, though it can never read the key.

- **The rewrite result is pasted wherever the focus is.** Up to 45 s pass between
  copy and paste and the foreground window is not compared, so switching to a
  chat or a terminal meanwhile puts the text there. Settings and the user guide
  warn about it; the focus is the user's own, not an attacker's.
- **A "note" intent is sent without a confirmation.** With a SignalForge key
  saved, anything the local model reads as "remember ..." above the confidence
  threshold goes to the user's own inbox at the fixed `API_BASE`. Attackers A
  and B can therefore add a note to that account, but cannot pick the host or
  read anything back, and the key never reaches the webview.
- **A skill pack file is untrusted input.** Importing one adds skills someone
  else wrote. Every entry passes the same checks as a hand-typed skill
  (`skills/draft.ts`: open_url must be http(s), `{clipboard}` only in web
  addresses, declared parameters); the preview lists each target before
  anything is saved; imported skills always ask first, and imported apps and
  scripts arrive disabled (on Windows a launch_app target is a `cmd /C start`
  command line, so an "app" can be a command), so a pack can't add anything
  that starts a program on a word. A web
  skill with `{clipboard}` is flagged in the preview, since it would send the
  clipboard to that host when asked for.
- **The notes search reads notes aloud** (opt-in, Settings → SignalForge inbox,
  off by default). With it on, attacker A, anyone or anything the mic hears,
  can have the best matching notes read out in the room; there is no speaker
  verification (below). Read-back goes only to the speaker and the caption:
  the hits never reach the local model, Claude or any other host, so attacker
  B cannot use it to send notes anywhere. PIN-locked notes are never named,
  and only the topic words go to the fixed `API_BASE`.
  The switch is a UI gate (`decide()`): a compromised webview (attacker C) can
  call `inbox_search` directly, as it can call `set_config`, but still never
  gets the key.
- **No speaker verification.** Attacker A is explicitly out of scope per
  spec §10's authentication model (physical access to the machine is the
  boundary, not a voice). If `script_policy = "prompt"`, a spoken "yes" from
  *any* audio source the mic picks up completes the confirmation — this is a
  deliberate MVP tradeoff, not an oversight, but it means `prompt` is
  meaningfully weaker than `registered_only` in a shared or noisy space.
- **`run_script_guarded` cannot verify registry membership.** It knows
  `script_policy` and the raw target string, not which `Skill` (if any)
  matched it — that match happens earlier, in `intent.ts`. Under
  `registered_only` it can reject *shell one-liners* but it cannot detect
  "this is a registered script's `target`, but a different one than the
  skill the user actually asked for" (attacker D, subtler variant). Closing
  this fully would mean passing the matched skill's id/hash through IPC and
  re-validating against `skills.json` server-side — out of scope for this
  hardening pass, tracked as follow-up.
- **`has_shell_chaining` is a blocklist, not a sandbox.** It catches the
  *obvious* chaining/substitution characters named above; it does not catch
  every way a single "script name" could still be dangerous (e.g. a `.ps1`
  path that is itself attacker-controlled content on disk, environment
  variable expansion, or a legitimate-looking single executable invoked with
  malicious arguments via spaces). Defense in depth, not a guarantee.
- **PowerShell `-ExecutionPolicy Bypass`** (`os.rs`, `WindowsAdapter::run_script`)
  is unchanged by this pass — it trades signing/policy checks for smoother
  UX on registered scripts. Anyone who can write to a registered script's
  file path already has the Owner's privileges anyway (spec §10's boundary
  is machine access), so this is consistent with the trust model, but it's
  worth naming: JarvOS does not verify script file integrity before running
  it.
- **Tauri capability ACL is command-scoped, not parameter-scoped.**
  `capabilities/default.json` grants `allow-dispatch-action` to both windows
  with no way to further restrict it to non-`run_script` action types at the
  IPC layer in this Tauri version. `run_script_guarded` is therefore the
  *only* enforcement point between "any code that can call
  `invoke("dispatch_action", ...)`" and process execution — it is not backed
  up by a second, independent IPC-level restriction.

## What would fully close attacker C

Attacker C (arbitrary/buggy webview code calling `dispatch_action` directly)
is narrowed but not eliminated: it can no longer disable `off`, and under
`registered_only` it can no longer smuggle shell-chaining syntax, but it can
still invoke `run_script` with a single non-chaining target string (e.g. the
path to a legitimate-looking but attacker-placed script) if `script_policy`
happens to be `registered_only` and the string happens to contain no
chaining markers. Fully closing this requires the registry re-validation
described above; until then, `registered_only` + this Rust-side guard is
correctly described as *hardened*, not *sandboxed*.
