# Skills — JarvOS

A **skill** is a registered action JarvOS can take on voice command. Skills are what
allowlist mode checks against (`docs/USER_GUIDE.md` → Permission modes) — in **strict**
mode, only registered skills run at all. Managed in **Settings → Skills**; model defined
in `frontend/src/types.ts` (`Skill`, `SkillParameter`), validated in
`frontend/src/screens/Settings.tsx` (`validateDraft`), and matched/executed by
`frontend/src/llm/intent.ts` (`matchSkills`, `applyParams`, `decide`).

## Fields

| Field                   | Type                                         | Notes                                                                                                                         |
| ----------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `id`                    | string                                       | Auto-slugged from name on first save (lowercase, `[^a-z0-9]+` → `-`). Stable once set — editing name later doesn't change it. |
| `name`                  | string                                       | Required. Must be unique (case-insensitive) across every other skill's name *and* aliases.                                    |
| `description`           | string                                       | Natural-language trigger guidance fed to the local LLM for intent matching — not shown to the user at runtime.                |
| `aliases`               | string[]                                     | Alternate names voice commands may use. Same uniqueness rule as `name`.                                                       |
| `action_type`           | `"launch_app" \| "open_url" \| "run_script"` | See below.                                                                                                                    |
| `target`                | string                                       | App id/path, URL, or script text/path — meaning depends on `action_type`. May contain `{param}` placeholders.                 |
| `parameters`            | `SkillParameter[]`                           | `{ name, type: "string"\|"number"\|"boolean", required }`. Entered in Settings as one line each: `name,type,required`.        |
| `requires_confirmation` | boolean                                      | If true, JarvOS asks "Should I go ahead — *skill name*?" and waits for a spoken yes/no before dispatch.                       |
| `enabled`               | boolean                                      | Disabled skills are excluded from matching entirely (`matchSkills` filters on `enabled` first).                               |

## action_type

### `launch_app`

`target` is an executable name or path — anything Windows `start` can resolve (PATH
entry, absolute path, app-execution alias, registered protocol). Dispatched as
`cmd /C start "" "<target>"` (`src-tauri/src/os.rs`). No confirmation prompt beyond
whatever `requires_confirmation` you set.

### `open_url`

`target` must be a full `http://` or `https://` URL — enforced both in the Settings form
(`/^https?:\/\/\S+$/i`) and again on the Rust side (`validate_url`) before dispatch.
Opens via the same `start` mechanism on desktop; in the browser preview it opens a new
tab directly (the only action type that works without the desktop app — see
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
that lets dispatch later substitute real values via string replacement
(`applyParams` in `frontend/src/llm/intent.ts`): every `{key}` in `target` is swapped for
`params[key]` if present, left untouched otherwise. Optional parameters don't need a
placeholder — they're only useful if you do reference them, since there's nowhere else
for their value to go.

At runtime, if the resolved intent is missing a value for any required parameter, JarvOS
doesn't guess — it asks: *"What should I use for `<param>`?"* and waits for an answer
before dispatching.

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

- `requires_confirmation: true` → JarvOS always asks *"Should I go ahead — `<name>`?"*
  before dispatch, regardless of allowlist/script policy. Use this for anything
  destructive or hard to undo even though it's a trusted, registered skill.
- `requires_confirmation: false` (default) → registered skills dispatch immediately once
  all required parameters are resolved.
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
limiting" }` → `applyParams` produces
`https://docs.example.com/search?q=rate limiting` → opened. If the LLM can't extract a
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
