# Skills — JarvOS

A **skill** is a registered action JarvOS can take on voice command. Skills are what
allowlist mode checks against (`docs/USER_GUIDE.md` → Permission modes) — in **strict**
mode, only registered skills run at all. Managed in **Settings → Skills**; model defined
in `frontend/src/types.ts` (`Skill`, `SkillParameter`), validated in
`frontend/src/screens/Settings.tsx` (`validateDraft`), and matched/executed by
`frontend/src/llm/intent.ts` (`matchSkills`, `fillTemplate`, `decide`) and
`frontend/src/dispatch/dispatch.ts` (`resolveTarget`).

## Fields

| Field                   | Type                                         | Notes                                                                                                                         |
| ----------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `id`                    | string                                       | Auto-slugged from name on first save (lowercase, `[^a-z0-9]+` → `-`). Stable once set — editing name later doesn't change it. |
| `name`                  | string                                       | Required. Must be unique (case-insensitive) across every other skill's name *and* aliases.                                    |
| `description`           | string                                       | Natural-language trigger guidance fed to the local LLM for intent matching — not shown to the user at runtime.                |
| `aliases`               | string[]                                     | Alternate names voice commands may use. Same uniqueness rule as `name`. No commas: the form separates aliases with commas, so a comma in an imported or restored alias splits it in two. |
| `action_type`           | `"launch_app" \| "open_url" \| "run_script"` | See below.                                                                                                                    |
| `target`                | string                                       | App id/path, URL, or script text/path — meaning depends on `action_type`. May contain `{param}` placeholders.                 |
| `parameters`            | `SkillParameter[]`                           | `{ name, type: "string"\|"number"\|"boolean", required }`. Entered in Settings as one line each: `name,type,required`.        |
| `requires_confirmation` | boolean                                      | If true, JarvOS asks "Should I go ahead — *skill name*?" and waits for a spoken yes/no before dispatch.                       |
| `quiet`                 | boolean                                      | If true (and no confirmation), JarvOS does it without a spoken reply. Missing in older files = false.                         |
| `enabled`               | boolean                                      | Disabled skills are excluded from matching entirely (`matchSkills` filters on `enabled` first).                               |

In Settings, `requires_confirmation` and `quiet` are one choice, **When asked**: *Ask me
first* (confirmation), *Do it and say so* (the default), *Do it quietly* (no spoken reply;
the orb still shows Success).

## action_type

### `launch_app`

`target` is an executable name or path — anything Windows `start` can resolve (PATH
entry, absolute path, app-execution alias, registered protocol). Dispatched as
`cmd /C start "" "<target>"` (`src-tauri/src/os.rs`). No confirmation prompt beyond
whatever `requires_confirmation` you set.

Because the target goes through a shell (`cmd` on Windows, `sh` on Linux), Rust refuses
targets with shell control characters before anything starts: on Windows `&`, `|`, `<`,
`>`, `^`, `"` and line breaks; on Linux `;`, `&`, `|`, `<`, `>`, `$`, backtick and line
breaks. A spoken parameter or a model-proposed app name therefore can't start a second
command. Need more than one command? Put them in a script and register that.

### `open_url`

`target` must be a full `http://` or `https://` URL — enforced both in the Settings form
(`/^https?:\/\/\S+$/i`) and again on the Rust side (`validate_url`, which also refuses
spaces, quotes and control characters) before dispatch. On Windows it opens through
`rundll32 url.dll,FileProtocolHandler`, not `cmd`, so a `&` in the URL stays part of
it; in the browser preview it opens a new tab directly (the only action type that works without the desktop app — see
`docs/USER_GUIDE.md` → Browser preview vs desktop app).

### `run_script`

`target` is a shell command string, or a path ending in `.ps1`/`.sh` to run as a script
file (Windows: PowerShell, `-NoProfile -ExecutionPolicy Bypass`; macOS/Linux: `sh`). This
is the highest-risk action type, and it's checked twice — once in the webview
(`frontend/src/llm/intent.ts`), and again in the Rust process itself
(`run_script_guarded` in `src-tauri/src/os.rs`) before anything spawns, since
`dispatch_action` is a Tauri command a compromised or buggy webview could call directly,
bypassing the TS-side gate entirely:

- **off** → hard block in Rust, no exceptions, regardless of what the frontend thinks the
  policy is.
- **registered_only** (default) → Rust re-checks `target` for shell-chaining characters —
  `;`, `&`, `|`, `` ` ``, `$(`, or an embedded newline — and refuses to run it if any are
  present. A registered script's `target` should be a single command or script path, not
  a chain of them; if you need multiple steps, put them in a `.ps1`/`.sh` file and target
  that file instead.
- **prompt** → same as `registered_only` for already-registered skills (no chaining
  check skipped); this policy mainly changes how *unregistered* ad-hoc scripts are
  handled, not skills you've explicitly added.

## Parameters must appear in the target

Any parameter marked **required** has to appear in `target` as a literal `{name}`
placeholder, or the Settings form rejects the save:

> Required parameter "query" must appear in the target as {query}.

This is enforced in `validateDraft` (`frontend/src/screens/Settings.tsx`) — it's the rule
that lets dispatch later substitute real values (`fillTemplate` in
`frontend/src/llm/intent.ts`). How the values go in:

- **Only declared parameters are filled.** A placeholder that is not declared stays as
  written. The model never sees a skill's target, only its declared parameters.
- **A missing optional parameter becomes empty**, not a literal `{name}`.
- **One pass.** A spoken value that happens to contain `{something}` is inserted as text
  and never filled again.
- **In an `open_url` target every value is percent-encoded.** "fish & chips" becomes
  `fish%20%26%20chips`, so speech can add words to a search but never a new query
  parameter, path or host. A `{path}` that should keep its slashes will be encoded too.
- **`number` parameters** must be a number ("2,5" counts as 2.5); otherwise JarvOS asks
  *"What number should I use for `<param>`?"*.

At runtime, if the resolved intent is missing a value for any required parameter, JarvOS
doesn't guess — it asks: *"What should I use for `<param>`?"* and waits for an answer
before dispatching.

## Built-in placeholders

JarvOS fills these itself when the skill runs, never the model. No parameter may use
these names (the form rejects it).

| Placeholder   | Filled with                                  | Allowed in                 |
| ------------- | -------------------------------------------- | -------------------------- |
| `{date}`      | Today's local date, `YYYY-MM-DD`             | any target                 |
| `{clipboard}` | The text on the clipboard, trimmed, ≤ 500 characters | `open_url` targets only (percent-encoded) |

The clipboard is read only when a skill that uses `{clipboard}` runs, and its text goes
into that web address, never to the model (the opt-in local audit log records the address,
clipboard text included). A skill saved before 1.6.0 that declares its own `date` parameter
keeps its spoken value. An empty clipboard (or an image) stops
the skill with *"The clipboard is empty."*. `{clipboard}` is refused in app and script
targets, where it would hand clipboard text to a program or shell; dispatch refuses it
there too, for a hand-edited skill file. Unregistered actions get nothing filled in.

## Ready-made skills

New installs start with Notepad, Calculator, File Explorer and four web skills that work
on every OS: **Web search** (DuckDuckGo, `{query}`), **Map** (Google Maps, `{place}`),
**YouTube** (`{query}`) and **Search clipboard** (DuckDuckGo with `{clipboard}`).
Installs from before they existed see **Add ready-made skills** under Settings → Skills;
a ready-made skill whose name or alias you already use is skipped. Edit them like any
other skill, for example to use another search engine.

## Skill packs

Settings → Skills → **Skill packs** adds ready-made sets with one click:

- **Knowledge**: Wikipedia, Wikipedia Deutsch (`{topic}`), Translate to English and Translate to
  German (Google Translate, `{text}`).
- **Music**: Spotify and YouTube Music searches (`{query}`).
- **Mail, calendar and files**: Gmail, Google Calendar and Google Drive in the browser.
- **Windows tools**: Task Manager, Snipping Tool, Paint and Control Panel (shown on Windows only).

A skill whose name or alias you already use is left out, and the message says why. Each pack
is added once; after that its button reads "… added".

**Export skills** saves all your skills to a file; **Import skill pack** reads one back, on
this computer or another. The file is plain JSON:

```json
{
  "format": "jarvos-skill-pack",
  "version": 1,
  "name": "My JarvOS skills",
  "skills": [{ "id": "dashboard", "name": "Dashboard", "action_type": "open_url", "target": "https://…", "…": "…" }]
}
```

Before anything is saved, JarvOS shows what the pack adds: each skill's name, what it does and
its target. Every skill passes the same checks as one you type in; a broken one, or one whose
name or alias you already use, is left out with the reason. A pack file may come from someone
else, so **its skills always ask before they run** ("ask me first"), and **the ones that open
an app or run a script arrive switched off** (on Windows an app target is a command line): check
them under Skills before you switch them on. A web skill that uses
`{clipboard}` is marked, since it would send your clipboard text to that address. At most 100
skills per pack.

## Several actions in one request

"Open Notepad and then Spotify" becomes a **plan**: up to 4 steps, run in order
(`kind: "plan"` in the model's answer, `decide` in `frontend/src/llm/intent.ts`).

- Every step goes through the same checks as a single request: matching, parameters,
  allowlist and script policy.
- If any step can't run (unknown, not allowed, missing parameter), nothing runs and
  JarvOS says which step: *"Step 2: That's not on your allowlist."*
- If any step needs a yes (its skill asks first, or it is an unregistered action in
  prompt mode), JarvOS asks once for the whole plan:
  *"Should I go ahead with all 2: Notepad, then Spotify?"*
- Steps run one after the other; the first failure stops the rest and names the step.
  Esc or click-away stops the remaining steps.
- More than 4 steps is refused outright, so a misheard sentence can't fan out.
- It speaks one line for the whole plan, or none when every step is quiet.

## Aliases and name conflicts

`name` and every entry in `aliases` are folded to lowercase and checked against every
*other* skill's `name` + `aliases`. The first overlapping string blocks the save:

> "notes" conflicts with the existing skill "Notepad".

Voice matching (`matchSkills`) tries, in order: exact `id` match, exact `name` match
(case-insensitive), then any alias match — against **enabled** skills only. If more than
one enabled skill matches (only possible in edge cases, since names/aliases are unique
at save time — e.g. after an id-based match from an older stored `skill_id`), JarvOS asks
*"Which one — X or Y?"* instead of guessing.

## Confirmation rules

- `requires_confirmation: true` (*Ask me first*) → JarvOS always asks *"Should I go ahead — `<name>`?"*
  before dispatch, regardless of allowlist/script policy. Use this for anything
  destructive or hard to undo even though it's a trusted, registered skill.
- `requires_confirmation: false` (default) → registered skills dispatch immediately once
  all required parameters are resolved, with a spoken reply (*Do it and say so*) or
  without one (`quiet: true`, *Do it quietly*).
- Confirmation is answered with a spoken yes/no, parsed by `parseConfirmation` in
  `frontend/src/llm/intent.ts` (accepts "yes/yeah/sure/ok/go ahead/do it/confirm/please
  do" and "no/nope/nah/cancel/stop/don't/never mind"). Anything else re-prompts.
- This is independent of the confirmation prompts JarvOS shows for **unregistered**
  actions under `allowlist_mode: "prompt"` or `script_policy: "prompt"` — those cover
  ad-hoc actions the LLM proposes that aren't a saved skill at all (see
  `docs/USER_GUIDE.md` → Permission modes).

## Worked examples

### 1. `launch_app` — no parameters

```text
Name:         Notepad
Aliases:      notes, text editor
Action type:  launch_app
Target:       notepad
Parameters:   (none)
Confirmation: off
```

Voice: *"Jarvis, open notes"* → matches alias "notes" → dispatches `notepad` directly,
no confirmation, no parameters to fill in.

### 2. `open_url` — required parameter in the target

```text
Name:         Search Docs
Aliases:      look up, search documentation
Action type:  open_url
Target:       https://docs.example.com/search?q={query}
Parameters:   query,string,required
Confirmation: off
```

Voice: *"Jarvis, look up rate limiting"* → LLM extracts `params = { query: "rate
limiting" }` → `fillTemplate` produces
`https://docs.example.com/search?q=rate%20limiting` → opened. If the LLM can't extract a
query, JarvOS asks *"What should I use for query?"* before doing anything.

### 3. `run_script` — confirmation required

```text
Name:         Restart Print Spooler
Aliases:      fix printer
Action type:  run_script
Target:       Restart-Service -Name Spooler -Force
Parameters:   (none)
Confirmation: on
```

Voice: *"Jarvis, fix printer"* → matches → since `requires_confirmation` is on, JarvOS
asks *"Should I go ahead — Restart Print Spooler?"* → on a spoken "yes", runs the command
via PowerShell. If **Script policy** is set to **off**, this skill won't run at all
until the policy is changed back, even after confirmation.
