# API — JarvOS

Spec [§9](../handoff/JarvOS-spec.md#9-api-surface-conceptual-operations) defines JarvOS's
"API" as **in-process TypeScript operations**, not network endpoints — everything below runs
inside the `frontend/` SPA, calling out to Tauri commands or Web APIs only at the edges. Data
shapes referenced throughout are defined in [`frontend/src/types.ts`](../frontend/src/types.ts).

| Spec §9 operation | Module | Export |
| --- | --- | --- |
| `detectWakeWord(audioStream) → wakeEvent` | [`audio/wakeword.ts`](../frontend/src/audio/wakeword.ts) | `startWakeWordListener`, `wakeWordAvailable` |
| `startListening()` / `stopListening()` | [`audio/stt.ts`](../frontend/src/audio/stt.ts) | `sttEngine.start()` → `SttSession.stop/abort` |
| `transcribe(audio) → text` | [`audio/stt.ts`](../frontend/src/audio/stt.ts) | `SttSession.result: Promise<string>` |
| `resolveIntent(text, skillRegistry, context) → intent` | [`llm/ollama.ts`](../frontend/src/llm/ollama.ts) | `resolveIntent` |
| `listSkills()` / `registerSkill()` / `updateSkill()` / `removeSkill()` | [`platform/platform.ts`](../frontend/src/platform/platform.ts), [`screens/Settings.tsx`](../frontend/src/screens/Settings.tsx) | `loadSkills`/`saveSkills`, `persistSkills` |
| `executeAction(intent) → result \| error` | [`dispatch/dispatch.ts`](../frontend/src/dispatch/dispatch.ts) | `executeAction` |
| `speak(text) → playbackEnvelope` | [`audio/tts.ts`](../frontend/src/audio/tts.ts) | `speak` |
| `getConfig()` / `setConfig(patch)` | [`platform/platform.ts`](../frontend/src/platform/platform.ts) | `loadConfig`, `saveConfig` |
| `setOrbState(state, payload)` | [`state/orbMachine.ts`](../frontend/src/state/orbMachine.ts), [`state/useJarvos.ts`](../frontend/src/state/useJarvos.ts) | `OrbMachine.transition`, `useJarvos` |
| `confirm(prompt) → yes\|no` | [`llm/intent.ts`](../frontend/src/llm/intent.ts) | `parseConfirmation` |

The branching between these ops (confidence threshold, allowlist/script policy, ambiguous-skill
disambiguation — spec §8.2/§8.3/§10) lives in `llm/intent.ts`'s `decide()`, not in any single
op below; it's covered in its own section.

---

## `detectWakeWord`

**Module:** [`frontend/src/audio/wakeword.ts`](../frontend/src/audio/wakeword.ts)

```ts
function wakeWordAvailable(): boolean
function startWakeWordListener(phrase: string, lang: string, onWake: () => void): WakeWordListener
async function checkWakeWordPhrase(phrase: string): Promise<WakeWordPhraseStatus>

interface WakeWordListener { stop(): void }
interface WakeWordPhraseStatus { supported: boolean; modelInstalled: boolean; candidates: string[] }
```

On-device, not a webview API: `startWakeWordListener` invokes the `wakeword_start` Tauri command
([`src-tauri/src/wakeword.rs`](../src-tauri/src/wakeword.rs)), which captures the mic with `cpal`
and runs an openWakeWord-style ONNX pipeline (melspectrogram → embedding → per-phrase classifier,
via `ort`) locally. A detection emits the `jarvos://wake-detected` event; the listener stops
itself on the first hit (mirrors the old recognizer's self-abort) and fires `onWake()` — no
structured `wakeEvent` payload, same as before. `wakeWordAvailable()` is `isTauri()`: there's no
browser-preview equivalent, so `useJarvos` never starts the listener outside the desktop app —
the global hotkey (`Config.hotkey`) is the only activation path there.

openWakeWord ships one trained model per phrase, not a phrase-independent recognizer, so only a
fixed catalog is detectable (`SUPPORTED_PHRASES` in `wakeword.rs`). `checkWakeWordPhrase` (backed
by `wakeword_check_phrase`) reports whether the configured `Config.wake_word` is in that catalog
and whether its model files are installed (every installer bundles them); `Settings.tsx`'s Activation section calls it on every
`wake_word` change and surfaces both failure modes distinctly, rather than the wake word just
silently never firing (spec §12's open question on custom-phrase support, resolved: no). See
[`docs/WAKEWORD.md`](WAKEWORD.md).

Driven only while `OrbState === "idle"` (see `state/useJarvos.ts`'s wake-word `useEffect`).

---

## `startListening` / `stopListening`

**Module:** [`frontend/src/audio/stt.ts`](../frontend/src/audio/stt.ts) (engine), orchestrated
by [`frontend/src/state/useJarvos.ts`](../frontend/src/state/useJarvos.ts)

```ts
type SttEngineKind = "local" | "web-speech" | "none";

interface SttEngine {
  readonly available: boolean;
  readonly kind: SttEngineKind;
  start(lang: string): SttSession;
}
interface SttSession {
  result: Promise<string>;
  stop(): void;   // force end-of-speech (push-to-talk release)
  abort(): void;  // cancel without a result
}
const sttEngine: SttEngine
const sttEngineReady: Promise<void>  // resolves once the local-engine probe completes
function sttEngineLabel(): string    // human label for Settings → About / diagnostics
```

There's no free-standing `startListening()`/`stopListening()` export — the spec op maps to
`useJarvos`'s internal `startListening(asReply: boolean)`, which calls `sttEngine.start(lang)`
and stores the returned `SttSession`. `stopListening()` is `SttSession.stop()`, invoked when the
hotkey is released in push-to-talk mode or on a second summon while already listening. A silence
timeout (`LISTEN_TIMEOUT_MS` / `AWAITING_TIMEOUT_MS`) calls `stop()` automatically. When
`sttEngine.available` is `false`, `useJarvos` sets `awaitingTyped = true` instead and the typed
fallback (`submitTyped`) substitutes for both ops.

`sttEngine` is a composite over two concrete engines, tried in order (see `docs/STT.md`):

1. **`local`** — a `LocalSttEngine` backed by the Tauri commands `stt_status`/`stt_transcribe`
   (`src-tauri/src/stt.rs`), which shell out to a bundled `whisper.cpp` binary. Genuinely
   on-device: audio never leaves the process. `sttEngineReady` resolves once its one-time
   `stt_status` probe completes; `sttEngine.available`/`.kind` read the cached result
   synchronously after that.
2. **`web-speech`** — the pre-existing `WebSpeechSttEngine`, used only when `local` isn't
   available.

`sttEngine.kind` is `"none"` only when neither engine is available, at which point
`sttEngine.available` is `false` and the typed-fallback path above applies.

---

## `transcribe`

**Module:** [`frontend/src/audio/stt.ts`](../frontend/src/audio/stt.ts)

```ts
SttSession.result: Promise<string>  // "" = nothing intelligible
SttSession.language(): string | null // after result: "de", "en", ... (null: not reported)
sttEngine.start(lang: string)        // a language code, or "auto" = English or German per command
```

The local engine's `stt_transcribe` command returns `{ text, language }`: whisper-cli runs
with `-oj`, and the detected (or given) language comes from its JSON file, which is deleted
right after, like the audio. With `"auto"` a detected language other than English or German
is transcribed again as German. The browser recognizer reports no language (`null`);
`useJarvos` then guesses it from the words (`guessLang`, `frontend/src/i18n/voice.ts`).

Not a standalone function — `transcribe(audio)` is folded into `SttSession`: starting a session
*is* starting transcription, and `result` resolves with the final transcript once
`onresult`/`onend` fire. An empty string is a legitimate result (mapped by `useJarvos` to the
"Didn't catch that" Error state per spec §6.3, without ever calling `resolveIntent`).

---

## `resolveIntent`

**Module:** [`frontend/src/llm/ollama.ts`](../frontend/src/llm/ollama.ts)

```ts
interface ClarifyContext {
  question: string;   // the question JarvOS asked in Awaiting
  original: string;    // the transcript that led to it
}

async function resolveIntent(
  transcript: string,
  skills: Skill[],
  config: Config,
  context?: ClarifyContext,
  now?: Date,                       // the clock line in the prompt; defaults to now
  lang?: VoiceLang,                 // "en" | "de": the reply-language line; defaults to "en"
): Promise<Intent>
```

```ts
// frontend/src/types.ts
interface Intent {
  kind: "skill" | "adhoc" | "plan" | "note" | "info" | "answer" | "connector" | "clarify" | "none"; // answer: Claude only; connector: custom connection
  skill_id: string | null;
  action_type: ActionType | null;   // "launch_app" | "open_url" | "run_script"
  target: string | null;
  params: Record<string, string>;   // note: params.text; info: params.topic ("time" | "date")
  steps: IntentStep[];              // kind = "plan" only: { skill_id, action_type, target, params }
  confidence: number;               // 0..1
  speech: string;                   // spoken reply on success
  question: string | null;          // clarification question when kind = "clarify"
}
```

Builds a system prompt embedding the enabled subset of `skills` (id/name/description/aliases/
action_type/parameters — never a skill's target) as the model's allowlist of invokable
operations, plus one line with the local date and time (so "tomorrow" can be understood; the
model is told never to state the time itself), appends the
`ClarifyContext` turn (if resuming an Awaiting reply) and the new `transcript`, then POSTs to
Ollama's `/api/chat` via `platform.ollamaChat` with `format: INTENT_SCHEMA` — structured JSON
output only, never free-text parsing. `coerceIntent()` defensively re-validates every field
against the `Intent` shape before returning. Throws if `config.model_id` is unset or Ollama
returns no/invalid content; `useJarvos.think()` catches this and maps fetch/Ollama errors to
"I can't reach the local model — is Ollama running?". A chat request without a full answer after
five minutes ends with "The local model took too long to answer."; the model list
(`/api/tags`) has 10 seconds (`CHAT_TIMEOUT` / `TAGS_TIMEOUT` in `src-tauri/src/main.rs`, the
same values in `platform.ts` for the browser preview). Model downloads have no limit.

The prompt text lives in [`frontend/src/llm/prompt.ts`](../frontend/src/llm/prompt.ts)
(`intentRules(skills, "local" | "claude")`, `clockLine(now)`), shared with Claude.

### `resolveCommand` and `resolveIntentClaude` (opt-in Claude)

**Modules:** [`frontend/src/llm/brain.ts`](../frontend/src/llm/brain.ts),
[`frontend/src/llm/claude.ts`](../frontend/src/llm/claude.ts)

```ts
async function resolveCommand(
  transcript: string, skills: Skill[], config: Config,
  context?: ClarifyContext, hooks?: { onClaude?: () => void },
): Promise<Intent>
```

`useJarvos.think()` calls this instead of `resolveIntent`. By `config.claude_mode`:
`"off"` (default) = `resolveIntent` only; `"always"` = `resolveIntentClaude` only;
`"fallback"` = local first, Claude when `needsClaude(local)` (kind `none` or `clarify`, or
confidence below `CONFIDENCE_THRESHOLD`) or when the local call throws. If Claude then fails,
a local `clarify` is returned; a local `none` rethrows Claude's error so the user learns why.

`resolveIntentClaude` sends `intentRules(skills, "claude")` (cached), `clockLine(now)` (after
the cache breakpoint), the messages and `CLAUDE_INTENT_SCHEMA` through `platform.claudeIntent`
→ the `claude_intent` command. The schema is closed (`additionalProperties: false`
everywhere, no numeric or length limits) and carries `params` as `[{name, value}]` lists;
`fromClaude()` turns them back into records before `coerceIntent()`. Claude may also answer
`kind: "answer"` (a spoken answer in `speech`), which `decide()` turns into
`{ type: "answer", speech }` and runs nothing. `via` is `config.claude_via` only while
`config.dev_options` is on, else always `"api_key"`.

---

## Intent branching (`decide`) and `confirm`

**Module:** [`frontend/src/llm/intent.ts`](../frontend/src/llm/intent.ts)

```ts
const CONFIDENCE_THRESHOLD = 0.6;

const MAX_PLAN_STEPS = 4;

function matchSkills(ref: string, skills: Skill[]): Skill[]
function fillTemplate(template: string, values: Record<string, string>, actionType: ActionType): string
function decide(intent: Intent, skills: Skill[], config: Config, now?: Date, lang?: VoiceLang): IntentDecision
function parseConfirmation(text: string): "yes" | "no" | null
```

```ts
// frontend/src/types.ts
interface PendingAction {
  action_type: ActionType;
  template: string;                 // the skill's target as written (adhoc: the target)
  values: Record<string, string>;   // declared parameters; missing optional ones are ""
  target: string;                   // template + values, built-ins still open (for captions)
  skill: Skill | null;
}
type IntentDecision =
  | { type: "execute"; steps: PendingAction[]; speech: string }
  | { type: "confirm"; question: string; steps: PendingAction[]; speech: string }
  | { type: "note"; text: string; speech: string }
  | { type: "answer"; speech: string }
  | { type: "clarify"; question: string }
  | { type: "error"; message: string };
```

Pure, no I/O — this is where spec §8.2/§8.3/§10 policy lives, between `resolveIntent` and
`executeAction`:

- `kind: "none"` or `confidence < CONFIDENCE_THRESHOLD` → `clarify`.
- `kind: "skill"` → resolves `skill_id` through `matchSkills` (id, then name, then alias);
  zero matches → `error`, multiple matches → `clarify` ("Which one — X or Y?"), missing
  required `SkillParameter`s → `clarify`.
- A matched skill with `requires_confirmation: true`, or an `adhoc`/off-allowlist action, or a
  `run_script` under `script_policy: "prompt"` → `confirm`, carrying a `pending` action for
  `executeAction` to run once confirmed.
- `script_policy: "off"` or `"registered_only"` (for `adhoc` scripts) → hard `error`, never
  reaches confirmation — spec §10's "highest-risk surface" rule.
- `kind: "plan"` → every step goes through the same checks; the first step that errors or
  needs clarifying decides for the whole plan ("Step 2: …"), more than `MAX_PLAN_STEPS`
  → `error`, and any step that needs a yes turns the whole plan into one `confirm`.
- `kind: "info"` → `answer`, built from `now` (time or date), never from the model's text.
- `speech` is empty when every step's skill is `quiet`.

`executeStep(step)` in `dispatch/dispatch.ts` runs one `PendingAction`: `resolveTarget` fills
the built-in placeholders (`{date}`, `{clipboard}` — the clipboard only for `open_url` skills)
in the same single `fillTemplate` pass as the parameters, then `executeAction` dispatches with
the timeout. Unregistered actions are dispatched exactly as approved.

`confirm(prompt) → yes|no` (spec §9) is `parseConfirmation(text)`: a regex classifier over the
re-armed transcript, called from `useJarvos.handleTranscript` when `awaitingRef.current.mode ===
"confirm"`. Returns `null` (neither) to re-prompt "— yes or no?" without leaving Awaiting.

---

## `listSkills` / `registerSkill` / `updateSkill` / `removeSkill`

**Module:** [`frontend/src/platform/platform.ts`](../frontend/src/platform/platform.ts) (storage),
[`frontend/src/screens/Settings.tsx`](../frontend/src/screens/Settings.tsx) (CRUD UI)

```ts
async function loadSkills(): Promise<Skill[]>
async function saveSkills(skills: Skill[]): Promise<void>
```

```ts
// frontend/src/types.ts
interface Skill {
  id: string;
  name: string;
  description: string;      // NL trigger guidance fed to the LLM
  aliases: string[];
  action_type: ActionType;
  target: string;            // app id/path, URL, or script — may contain {param} placeholders
  parameters: SkillParameter[];
  requires_confirmation: boolean;
  enabled: boolean;
}
interface SkillParameter { name: string; type: "string" | "number" | "boolean"; required: boolean }
```

There's a single persistence pair, not four ops: `listSkills()` is `loadSkills()` (Tauri
`get_skills` command, or `localStorage["jarvos.skills"]` in browser preview; seeds
`DEFAULT_SKILLS` — Notepad, Calculator, File Explorer — on first run). `registerSkill`,
`updateSkill`, and `removeSkill` are all read-modify-write call sites in `Settings.tsx` around
`persistSkills(next: Skill[])`, which calls `saveSkills` then `notifySettingsChanged()` to
broadcast the change to the overlay window:

- register: `saveDraft()` when `draft.id` is empty → `[...skills, skill]`
- update: `saveDraft()` when editing → `skills.map(s => s.id === draft.id ? skill : s)`
- remove: the "Remove" button → `skills.filter(x => x.id !== s.id)`

`validateDraft()` enforces the uniqueness (name/alias must not clash with another skill) and
shape rules (URL targets need `https?://`, required params must appear as `{name}` in `target`)
before a draft becomes a `Skill`.

---

## `executeAction`

**Module:** [`frontend/src/dispatch/dispatch.ts`](../frontend/src/dispatch/dispatch.ts), OS
adapter in [`frontend/src/platform/platform.ts`](../frontend/src/platform/platform.ts)

```ts
const ACTION_TIMEOUT_MS = 15_000;

async function executeAction(
  actionType: ActionType,
  target: string,
  timeoutMs: number = ACTION_TIMEOUT_MS,
): Promise<DispatchResult>
```

```ts
// frontend/src/types.ts
interface DispatchResult { ok: boolean; error?: string }
```

Takes the resolved `action_type`/`target` off an `IntentDecision.pending` (not the raw `Intent`
— params are already substituted into `target` via `applyParams` by this point). Races
`platform.dispatchAction(actionType, target)` against a `setTimeout` that resolves
`{ ok: false, error: "The action timed out." }` — spec §8.3's every-action-times-out-to-Error
guarantee. `platform.dispatchAction` is the OS-abstraction boundary: in Tauri it invokes the
Rust `dispatch_action` command ([`src-tauri/src/main.rs`](../src-tauri/src/main.rs)); in the
browser preview only `open_url` genuinely works (`window.open`), `launch_app`/`run_script`
return a fixed "needs the desktop app" error.

---

## `speak`

**Module:** [`frontend/src/audio/tts.ts`](../frontend/src/audio/tts.ts)

```ts
function ttsAvailable(): boolean
function listVoices(): SpeechSynthesisVoice[]
function speak(text: string, voiceName: string, lang: string): TtsPlayback

interface TtsPlayback {
  readonly level: number;  // 0..1 envelope, read every frame while Speaking
  done: Promise<void>;
  cancel(): void;
}
```

Wraps `window.speechSynthesis`. `speak()` is the `playbackEnvelope` constructor from spec §9:
`level` starts at `0.7` on `onstart`, pulses to `0.55–1.0` on each `onboundary` (word boundary)
event, and decays by `0.08` every 33ms via `setInterval` — this is what drives the orb ring's
Speaking-state animation (`useJarvos.levelSource()` reads `ttsRef.current?.level`). `cancel()`
stops synthesis and resolves `done` immediately, used both for interruption (spec §8.5: user
speaks during Speaking) and session teardown.

---

## `getConfig` / `setConfig`

**Module:** [`frontend/src/platform/platform.ts`](../frontend/src/platform/platform.ts)

```ts
async function loadConfig(): Promise<Config>
async function saveConfig(config: Config): Promise<void>
```

```ts
// frontend/src/types.ts (abbreviated — see file for full field list)
interface Config {
  wake_word: string; wake_word_enabled: boolean; hotkey: string; push_to_talk: boolean;
  mic_device_id: string; output_device_id: string; language: string; model_id: string;
  tts_enabled: boolean; tts_voice: string;
  allowlist_mode: "strict" | "prompt";
  script_policy: "registered_only" | "prompt" | "off";
  reduced_motion_override: "auto" | "on" | "off";
  onboarding_completed: boolean;
}
```

`getConfig()` is `loadConfig()` — Tauri `get_config` command, or `localStorage["jarvos.config"]`
in browser preview — always normalized against `DEFAULT_CONFIG` (`{ ...DEFAULT_CONFIG, ...raw
}`) so new fields backfill silently on upgrade. `setConfig(patch)` in the spec is a **whole-object
replace** in the implementation, not a partial patch: `saveConfig(config: Config)` persists the
full object. The patch semantics live one layer up, in `Settings.tsx`'s `set(key, value)` /
`persist(next)`, which spread the change onto the current `cfg` before calling `saveConfig`.
Every write also calls `notifySettingsChanged()` (Tauri event `jarvos://settings-changed`, or a
`localStorage` ping) so the overlay window's `useJarvos` picks it up via `onSettingsChanged` →
`reloadSettings()`.

---

## `setOrbState`

**Module:** [`frontend/src/state/orbMachine.ts`](../frontend/src/state/orbMachine.ts) (state),
[`frontend/src/state/useJarvos.ts`](../frontend/src/state/useJarvos.ts) (payload/binding)

```ts
type OrbState = "idle" | "wake" | "listening" | "thinking" | "executing"
              | "speaking" | "success" | "error" | "awaiting";

class OrbMachine {
  get state(): OrbState;
  subscribe(fn: (state: OrbState) => void): () => void;
  transition(to: OrbState): boolean;  // false + no-op if illegal per EXITS table
  dismiss(): boolean;                 // any state → idle (Esc / click-away, §8.5)
}
```

`OrbMachine` enforces the spec §6.2/§8.1 transition table (`EXITS`) verbatim and carries no
payload itself — it's a pure state machine over `OrbState`. The `payload` half of
`setOrbState(state, payload)` (captions, echoed transcript, mic-unavailable message) is carried
alongside each `machine.transition(...)` call as ordinary React state in `useJarvos`
(`setCaption`, `setEcho`, `setMicUnavailable`, `setAwaitingTyped`) — see e.g. `toError()`,
`toSuccess()`, `runPending()`, `applyDecision()`. `OrbCanvas`/`Orb.tsx` subscribe to both the
`orb` state and these payload fields to render.

---

## Config/skill storage backend (Tauri commands)

**Module:** [`src-tauri/src/main.rs`](../src-tauri/src/main.rs)

Underlies `getConfig`/`setConfig`/`listSkills`/register-update-removeSkill and `resolveIntent`
when running under the desktop shell (`platform.isTauri()`):

| Command | Rust fn | Called from |
| --- | --- | --- |
| `get_config` / `set_config` | `get_config` / `set_config` | `platform.loadConfig` / `saveConfig` |
| `get_skills` / `set_skills` | `get_skills` / `set_skills` | `platform.loadSkills` / `saveSkills` |
| `dispatch_action` | `dispatch_action` | `platform.dispatchAction` (backs `executeAction`) |
| `ollama_get` / `ollama_post` | `ollama_get` / `ollama_post` | `platform.ollamaListModels` / `ollamaChat` (backs `resolveIntent`) |
| `ollama_pull` | `pull::ollama_pull` (`src-tauri/src/pull.rs`: streams Ollama's `/api/pull`, emits `jarvos://ollama-pull` progress events at most every 250 ms) | `platform.ollamaPull` (first-start guide and Settings → Model) |
| `hide_overlay` / `open_settings` / `register_hotkey` | same | `platform.hideOverlay` / `openSettingsWindow` / `applyHotkey` |
| `register_rewrite_hotkey` | same (`src-tauri/src/rewrite.rs` runs the flow) | `platform.applyRewriteHotkey` |
| `set_tray_language` | same (tray menu texts in English or German; starts from `config.json`'s `language`) | `platform.setTrayLanguage` (the orb window, `i18n/ui.ts`'s `uiLang`) |
| `autostart_status` / `autostart_set` | `autostart::*` (`src-tauri/src/autostart.rs`: the user's HKCU Run value, in the Microsoft Store copy the package's startup task `JarvosStartup`; `null` / error off Windows) | `platform.autostartStatus` / `setAutostart` |
| `store_package` | `store::store_package` (`src-tauri/src/store.rs`: true when the process runs from the Microsoft Store package) | `platform.isStorePackage` |
| `read_clipboard_text` | `rewrite::read_clipboard_text` (text only; none = `""`) | `platform.readClipboardText` (backs the `{clipboard}` placeholder) |
| `inbox_status` / `inbox_set_key` / `inbox_clear_key` / `inbox_add` / `inbox_search` | `inbox::*` (`src-tauri/src/inbox.rs`) | `platform.inboxHasKey` / `inboxSetKey` / `inboxClearKey` / `saveInboxNote` / `searchNotes` |
| `claude_status` / `claude_set_key` / `claude_clear_key` / `claude_intent` | `claude::*` (`src-tauri/src/claude.rs`) | `platform.claudeStatus` / `claudeSetKey` / `claudeClearKey` / `claudeIntent` (backs `resolveIntentClaude`) |
| `owner_unlock` / `owner_lock` | `claude::owner_unlock` / `owner_lock` (owner code for the developer options) | `platform.ownerUnlock` / `ownerLock` |
| `connector_status` / `connector_set` / `connector_clear` / `connector_call` | `connector::*` (`src-tauri/src/connector.rs`, contract in `docs/CONNECTOR.md`) | `platform.connectorStatus` / `connectorSet` / `connectorClear` / `connectorCall` (Settings → Developer options; `useJarvos.runConnector`) |
| `stt_status` / `stt_transcribe` | `stt::stt_status` / `stt::stt_transcribe` (`src-tauri/src/stt.rs`) | `audio/stt.ts`'s `LocalSttEngine` (backs `sttEngine`/`sttEngineReady`) |
| `tts_status` / `tts_speak` | `tts::tts_status` / `tts::tts_speak` (`src-tauri/src/tts.rs`) | `audio/tts.ts`'s `LocalTtsEngine` (backs `ttsEngineKind`/`ttsEngineReady`) |

`get_config`/`get_skills`/`set_config`/`set_skills` persist to `config.json`/`skills.json` via
`storage::read_json`/`write_json`; `dispatch_action` fans out to `os::adapter()`'s
`launch_app`/`open_url`/`run_script`; `ollama_get`/`ollama_post`/`ollama_pull` reject any `base_url` that
isn't `127.0.0.1`/`localhost`/`::1` (`ensure_local`) — the enforcement point for spec §1's
zero-network-egress claim (among the app's commands the opt-in SignalForge inbox and the
opt-in `claude_intent` are the exceptions, and neither takes a URL from the caller; the updater
plugin has a fixed endpoint).

`claude_intent` takes `{ system, context, messages, schema, via }`. With `via: "api_key"` it
POSTs to `https://api.anthropic.com/v1/messages` (`claude-haiku-5-5`, effort `low`, the
`system` block with `cache_control`, `output_config.format` = the schema) using the key from
`anthropic.json`, which the webview can set or clear but never read. With
`via: "claude_code"` it first checks the owner code (`owner.json`, compared by SHA-256 on every
call), then runs the `claude` CLI with no tools, no MCP servers, project settings only, no
session saved, in an empty folder of the data directory, the prompt on stdin, killed after
60 s. Both return the structured answer as JSON text; errors are fixed sentences, never a
response body. Requests are bounded (≤ 6 messages, each ≤ 4,000 characters, the last from the
user). In the browser preview (`!isTauri()`), config/skills fall back to
`localStorage` and `dispatch_action`/Ollama calls go straight to `fetch` — see each op's section
above.

`stt_status` reports `{ available, engine, detail }` by checking whether a `whisper-cli`
binary and GGML model exist (`JARVOS_WHISPER_BIN`/`JARVOS_WHISPER_MODEL` overrides first, then the
resource dir's `whisper/`, which the Windows installer fills with `whisper-cli.exe` and
`ggml-base.en-q5_1.bin`) — no process is spawned just to check. `stt_transcribe` takes the 16kHz mono PCM
bytes the webview already resampled, wraps them in a WAV header, runs `whisper-cli` against the
temp file, and deletes that temp file immediately after (win or lose) before returning the
transcript — see `docs/STT.md`.

`tts_status` reports `{ available, engine, detail }` the same way, checking for a `piper`
binary plus a `<voice>.onnx`/`<voice>.onnx.json` pair (bundled resources, or
`JARVOS_PIPER_BIN`/`JARVOS_PIPER_MODEL` overrides). `tts_speak` takes the reply text, runs
`piper` against a temp WAV file, reads the synthesized audio back into memory, deletes the
temp file immediately after (win or lose), and returns the raw WAV bytes for the webview to
play from a `Blob` — used only when the webview itself has no offline voice to speak with —
see `docs/TTS.md`.
