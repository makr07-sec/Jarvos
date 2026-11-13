# JarvOS — Project Specification

**Version:** 1.1 (consolidated) · **Type:** Local-first desktop voice assistant · **Interface:** single reactive orb

> **How to use this file.** This is the complete **conceptual** specification — product, features, screens, data, logic, and requirements. It deliberately contains **no** technology, framework, hosting, or third-party service choices. Pair it with your separate **architecture / tech-stack file** when handing off to implementation; the tech file resolves every item flagged `⚠️ (tech)` and the Open Questions in §12.

---

## 1. Product Vision

JarvOS is a local-first desktop voice assistant whose entire interface is a single living orb. You summon it by voice or hotkey, speak a request in natural language, and a **local language model** interprets your intent and executes real actions on your machine — opening apps, dashboards, files, and running registered scripts — while **speaking a reply back**. It runs entirely on-device: speech, reasoning, and action dispatch never leave the computer. Its perceived intelligence lives not in a chat log but in how one orb moves, glows, and breathes. Product promise: *confident companionship* — alive but unhurried at rest, attentive when addressed, quietly capable when working.

**Non-negotiable product properties:**
- On-device only for the core loop (STT, reasoning, dispatch, TTS). Zero network egress by default. No telemetry. The one exception the user can switch on (owner decision 2026-11-12) is Claude as the reasoning core: off by default, the user's own Anthropic API key, no tools, every action still passes the allowlist. A Claude Code path that uses a claude.ai sign-in exists only behind the owner code in the hidden developer options and is never offered to other users.
- No chat log, no history persistence. The only transcript ever shown is the transient command echo.
- The orb is the product. The only other surface is a conventional Settings window.

---

## 2. Target Users

| User | Needs | Frustrated today by |
|---|---|---|
| **Power users / developers** (primary) | Hands-free launching of apps, dashboards, scripts; a local automation surface | Cloud assistants are slow, send voice off-device, can't run local actions |
| **Privacy-conscious users** | An assistant that provably never phones home (except the update check at launch, owner decision 2026-11-06) | Alexa/Siri/Copilot require network and harvest voice |
| **Tinkerers / indie builders** | An extensible command registry wired to their own workflows | Closed assistants can't be scripted against local tools |

Common thread: they already live in the OS. They don't want another app to manage — they want a presence that does things and gets out of the way.

---

## 3. Core Features

### MVP
- Voice activation via **wake word** (configurable phrase) **and global hotkey** (push-to-talk)
- **On-device speech-to-text** transcription
- **Local-LLM intent resolution** — natural language → structured command
- Command registry with three action types: **launch app**, **open dashboard/URL**, **run registered script**
- **Full-screen orb UI**, all 9 visual states + status caption + command echo
- **Spoken replies (TTS)** — JarvOS voices a response **and** performs the action
- **Allowlist / permission policy** with configurable strictness + confirmation gate for risky actions
- **Clarification loop** (Awaiting state) for ambiguous / low-confidence / confirmation-required intent
- **Settings screen** (activation, audio/voice, model, permissions, skills CRUD, accessibility)
- Pointer/keyboard fallbacks (click orb, Esc to dismiss)
- Background **daemon + system-tray** presence; summoned full-screen **always-on-top overlay**
- Graceful mic-unavailable and reduced-motion handling
- **OS-abstraction dispatch layer** (Windows MVP; macOS + Linux behind the same interface)

### Post-MVP
- Multi-step / chained commands ("open my design files and start a timer") — done in 1.6.0: up to 4 steps, checked before anything runs, one confirmation for the whole plan
- Parameterized skills (params extracted from speech: app name, URL, duration) — done: declared parameters, percent-encoded into URLs; built-in `{date}` and `{clipboard}` (URLs only)
- Context awareness (active window, time, calendar) feeding intent resolution
- Custom connection (developer option, 1.9.0): briefing, open decisions, approve/reject, pass a task on — the user's own service behind a fixed contract (docs/CONNECTOR.md); changes always ask first
- Claude as an optional reasoning core (requests the local model can't handle, or all of them; spoken answers to questions) — done in 1.7.0: off by default, user's own API key, `kind: "answer"` only from Claude
- Multilingual STT/TTS — **DE / FR / IT / EN** (Swiss relevance) — DE + EN done in 1.8.0: the language is detected per command, JarvOS's own lines and the model's replies follow it; FR/IT are recognized but answered in English

### Future
- Plugin / skill import format or marketplace
- Cross-device handoff
- Local memory of recurring intents for faster matching

---

## 4. Platform & Structural Requirements

*(Product/structural requirements only — the concrete runtime is a tech-file decision.)*

- **MVP target OS: Windows.** macOS and Linux are first-class goals, not afterthoughts.
- The **action-dispatch layer is an OS-abstraction interface from day one.** Each capability has per-OS adapters:
  - `launch_app`, `open_url`, `run_script`
  - global hotkey capture
  - wake-word audio hook
  - always-on-top full-screen overlay
  - system-tray presence
- Build the **Windows adapter** for MVP; stub macOS/Linux behind the same interface so they slot in without refactoring.
- JarvOS is a **background daemon** with a **tray icon**. Activation summons a **full-screen always-on-top overlay** (the orb); dismiss dissolves it back to tray. The overlay is chrome-free; the Settings window is a separate conventional focusable window.
- `⚠️ (tech)` The cross-platform shell/runtime must support always-on-top overlay + global hotkey + tray on all three OSes. Naming it is a tech-file decision.

---

## 5. User Stories (MVP)

- As the **owner**, I want to summon JarvOS by wake word, so I can start a request without touching the keyboard.
- As the **owner**, I want to hold a hotkey to talk in a noisy room, so false wake-word triggers don't fire.
- As the **owner**, I want my speech transcribed on-device, so my voice never leaves my machine.
- As the **owner**, I want to see what JarvOS heard (command echo), so I can confirm intent before it acts.
- As the **owner**, I want JarvOS to open a named app/dashboard/script when I ask, so I can launch my workflow hands-free.
- As the **owner**, I want JarvOS to **speak its reply and do the action**, so I get confirmation without looking at the screen.
- As the **owner**, I want JarvOS to ask for clarification when a request is ambiguous, so it never guesses wrong on an action.
- As the **owner**, I want risky/unknown actions to require confirmation, so a misheard command can't damage my system.
- As the **owner**, I want a clear visual/state signal at every moment, so I always know whether it's idle, hearing, thinking, doing, or done.
- As the **owner**, I want to dismiss JarvOS instantly with Esc or click-away, so I'm never trapped in a listening state.
- As the **owner**, I want a **Settings screen**, so I can configure JarvOS without editing files.
- As the **owner**, I want to **add/edit my own skills** in Settings, so I can wire JarvOS to my workflows.
- As the **owner**, I want to **change the wake word**, so I can pick a phrase that doesn't false-trigger.
- As the **owner**, I want to switch from **strict to prompt mode**, so I can allow new actions on the fly when I accept the risk.
- As a **color-blind owner**, I want each state distinguished by motion + caption, not just hue, so the interface stays legible.

---

## 6. Screens

Two surfaces: the **Orb overlay** (the product) and a **conventional Settings window**.

### 6.1 Orb overlay — persistent elements

| Element | Data shown | Rules |
|---|---|---|
| **Status caption** | Current state in plain language (`Listening…`, `Thinking…`, `Opening Spotify…`) | One line, centered ~120px below glow boundary. Fade-in 200ms, cross-fade on change. Absent/near-invisible at Idle. Never wraps. |
| **Command echo** | Transcribed request in quotes, ~60% opacity | Appears only after transcription completes; persists through Thinking/Executing; auto-clears on Idle. The **only** transcript the UI ever shows — nothing persisted. |

### 6.2 Orb — visual + functional state machine (centerpiece)

9 states. Each: form / color / glow / particle-shader / motion, plus the functional trigger and exits. Every hue means **exactly one thing**.

| # | State | Color (hex) | Motion signature | Entered when | Exits to |
|---|---|---|---|---|---|
| 01 | **Idle** | Muted cyan `#3AA` region | Breathing scale 1.0→1.05, 6–8s ease-in-out, infinite | At rest, no session | Wake |
| 02 | **Wake** | Cyan full brightness, white-hot core | ~350ms spring overshoot (cubic-bezier 0.34,1.56,0.64,1), settle ~250ms; one ripple | Activation trigger fires | Listening |
| 03 | **Listening** | Electric cyan | Reactive ring tracks mic amplitude, 60fps; silence → thin ring | Wake settles; mic open | Thinking (end-of-speech) · Idle (dismiss/timeout) |
| 04 | **Thinking** | Indigo / violet | Two counter-rotating particle rings; ring collapses inward on entry, hue cyan→indigo | End-of-speech; transcript → LLM | Executing · Awaiting · Error |
| 05 | **Executing** | Amber / gold | Single bright perimeter progress arc, ~0.9s confident rotation | Intent resolved to permitted action | Speaking · Success · Error |
| 06 | **Speaking** | Cyan-white | Core pulses on syllables; ring tracks TTS output envelope | A spoken reply plays | Success |
| 07 | **Success** | Green `#4C8` region (**success only**) | ~400ms one-shot bloom + expanding ripple | Action fully resolved | Idle |
| 08 | **Error** | Desaturated red (**failure only**) | ~500ms horizontal shake, one glow flicker, then steady low ember | Action failed / not permitted / not understood | Awaiting · Idle |
| 09 | **Awaiting** | Cooler/dimmer cyan | Slow questioning sway ~3.4s; thin dashed ring; re-arms mic | Ambiguous / low-confidence / multiple matches / confirmation required | Listening/Thinking (on reply) · Idle (cancel) |

**State color system:** Cyan = listening/awake · Indigo = thinking · Amber = executing · Green = success · Red = error. Color is **never** the sole carrier of state — motion signature + caption are redundant channels.

**Material / mood:** luminous plasma/glass — hot inner core, volumetric bloom, faint internal nebula, near-black cool background. Cinematic and serene at rest; decisive under load. Nothing strobes without reason.

**Transitions (must be implemented explicitly):** Idle→Wake spring; Wake→Listening ring fades up over ~200ms; Listening→Thinking ring collapse + hue shift; Thinking→Executing particles straighten into directional flow; Executing→Speaking arc reforms into TTS ring; Speaking→Success green bloom; Success→Error desaturate + shake; Error→Awaiting sway.

### 6.3 Orb — validation & edge cases
- **Empty/garbled transcription** → Error ("Didn't catch that") → Idle; no LLM call.
- **Low-confidence intent** (below threshold) → Awaiting (clarify), never guess.
- **Multiple registry matches** → Awaiting with disambiguation question.
- **Action not permitted** → Awaiting confirmation (prompt mode) or Error (strict mode).
- **Long-running Thinking/Executing** → hold state calmly; caption updates with progress; never reads as freeze.
- **Mic permission denied / no device** → dim neutral orb; caption explains how to grant access; never a silent dead end.
- **`prefers-reduced-motion`** → continuous spins/shakes/breathing become slow opacity cross-fades; caption carries more weight.
- **Interruption** → speaking during Thinking/Speaking returns to Listening.

### 6.4 Confirmation model (hands-free)
Risky or non-allowlisted actions confirm **by voice** through the **Awaiting** state: the orb poses the question in its caption, the user answers by voice ("yes"/"no"), and **Esc / click-away = cancel**. No modal, no buttons — consistent with the chrome-free orb.

### 6.5 Settings window

> `⚠️ (design)` The Settings screen is **functionally specced, not visually designed** — the design pass covered the orb only. Recommendation for MVP: ship a **conventional, clean, unstyled functional window**; do not invest design effort here. The orb is the product.

**Access:** tray icon → "Settings" opens a normal focusable window (the orb stays chrome-free).

| Section | Fields / data | Actions | Validation |
|---|---|---|---|
| **Activation** | Wake-word phrase, wake-word on/off, global hotkey binding, push-to-talk on/off | Edit, rebind hotkey, test wake word | Wake word min length; hotkey not already system-bound |
| **Audio & Voice** | Mic input device, output device, language, TTS on/off, TTS voice | Select, test mic, test voice | Device must exist; fallback to default if unplugged |
| **Model** | Local model identifier *(concrete value from tech file)* | Select / refresh available models | Model must be present locally |
| **Permissions & Safety** | `allowlist_mode` (strict/prompt), `script_policy` (registered_only/prompt/off) | Toggle | Warn on relaxing from strict |
| **Skills** | Per skill: name, trigger description, action_type, target, params, requires_confirmation, enabled | Add / edit / remove / enable-disable | Unique name+aliases; valid target; required params declared |
| **Accessibility** | reduced-motion override (auto/on/off) | Toggle | — |
| **About** | Version, local-only privacy statement | — | — |

**Settings edge cases:** invalid skill target → inline error, not savable; duplicate alias → reject with conflict message; hotkey conflict → reject; mic/voice test failure → surface device error, never silent.

---

## 7. Data Model (conceptual)

```
Skill / Command
  id, name, description (NL trigger guidance for the LLM),
  action_type ∈ {launch_app, open_url, run_script},
  target (app id / URL / script ref),
  parameters[] (name, type, required),
  requires_confirmation: bool,
  quiet: bool,            # do it without a spoken reply (autonomy: ask / tell / quiet)
  enabled: bool

AppEntry        name, aliases[], launch_target, platform
Dashboard       name, aliases[], url
ScriptEntry     name, aliases[], command/script_ref, requires_confirmation

Config (singleton, local)
  wake_word, wake_word_enabled, hotkey, push_to_talk,
  mic_device_id, output_device_id, language,
  model_id, tts_enabled, tts_voice,
  allowlist_mode ∈ {strict, prompt},
  script_policy ∈ {registered_only, prompt, off},
  reduced_motion_override ∈ {auto, on, off},
  claude_mode ∈ {off, fallback, always}, claude_via ∈ {api_key, claude_code},
  dev_options (hidden developer options; claude_code also needs the owner code)

Interaction (ephemeral, in-memory; NOT persisted by default)
  transcript, resolved_intent, action_taken, result,
  confidence, started_at, ended_at
```

**Relationships:** a `Skill` references one `AppEntry | Dashboard | ScriptEntry` as its `target`. `Interaction` references the resolved `Skill` (if any). No multi-user entities; `Config` is a single local document. Skills are fully CRUD-managed through Settings → Skills.

---

## 8. Business Logic

### 8.1 State machine
The 9 states in §6.2 are the canonical engine; transitions match §6.2 exactly.

### 8.2 Intent resolution pipeline
1. `transcript` → local LLM, with the active `Skill` registry supplied as available structured operations.
2. LLM returns a structured intent:
   ```
   { action_type, target, params{}, confidence, speech? }
   ```
3. Branch on confidence + match count + policy:
   - high confidence, single match, permitted → **Executing**
   - low confidence OR multiple matches → **Awaiting** (clarify)
   - matched but `requires_confirmation` / not permitted under current policy → **Awaiting** (confirm)
   - no match → **Error** ("I don't know how to do that")

> `⚠️ (tech)` **Intent extraction must use structured / function-calling output, not free-text JSON parsing.** This is a hard reliability requirement on the local-LLM runtime — if the chosen runtime can't emit structured/tool output, that's a conflict to resolve in the tech file.

### 8.3 Action dispatch rules
- Allowlist enforced before any execution.
- `allowlist_mode = strict` → unknown targets rejected to Error. `prompt` → unknown/risky targets routed to Awaiting-confirm.
- `script_policy = registered_only` (default) → only named registered scripts run; **no free-form shell from voice**. `prompt` → unknown scripts confirm first. `off` → scripts disabled.
- Every action has a timeout; on timeout → Error with reason.
- Dispatch goes through the **OS-abstraction interface** (§4); each `action_type` resolves to the current-OS adapter.

### 8.4 Response
On a resolved action, JarvOS **both** performs the action **and** speaks a reply (TTS) — the Speaking state drives the ring from the TTS envelope. TTS is on by default, toggleable in Settings.

### 8.5 Session rules
- Silence timeout in Listening → Idle.
- Esc / click-away from any active state → Idle.
- Speaking again during Thinking/Speaking → Listening (interrupt).
- No interaction written to durable history by default.

---

## 9. API Surface (conceptual operations)

Local in-process operations, not network endpoints:

- `detectWakeWord(audioStream) → wakeEvent`
- `startListening()` / `stopListening()`
- `transcribe(audio) → text`
- `resolveIntent(text, skillRegistry, context) → intent`  *(structured output)*
- `listSkills()` / `registerSkill(skill)` / `updateSkill(id)` / `removeSkill(id)`
- `executeAction(intent) → result | error`  *(routes through OS adapter)*
- `speak(text) → playbackEnvelope`
- `getConfig()` / `setConfig(patch)`
- `setOrbState(state, payload)`  *(UI binding for the canvas state machine)*
- `confirm(prompt) → yes|no`  *(drives the Awaiting confirmation loop, voice-first)*

---

## 10. Authentication & Authorization

- **One human role: Owner.** No login/accounts — physical/OS access to the machine is the authentication boundary.
- **Authorization governs what JarvOS may do**, not who the user is:
  - **Allowlist** of permitted apps/URLs/scripts is the core permission surface.
  - `requires_confirmation` per skill gates risky actions (voice yes/no via Awaiting).
  - `allowlist_mode` (strict/prompt) and `script_policy` (registered_only/prompt/off) set posture; both editable in Settings.
- **Highest-risk surface = `run_script`.** MVP default: registered named scripts only, no free-form shell from voice.

---

## 11. Non-Functional Requirements

- **Latency:** visual reaction to voice < **100ms**; orb renders at **60fps**, GPU-friendly. Thinking/Executing must never *appear* frozen (progressive caption hints).
- **Privacy / local-first:** zero network egress for the core loop (STT, LLM, dispatch, TTS) by default; the opt-in Claude reasoning core is the exception (see §1). No telemetry. No persisted transcript/history by default.
- **Offline-capable** by design.
- **Accessibility:** non-color-redundant state (motion + caption per state); `prefers-reduced-motion` path; caption contrast legible over a dark animated background; mic-unavailable is never a dead end.
- **i18n:** wake word, STT, TTS language are config-driven; multilingual **DE/FR/IT/EN** is Post-MVP but `Config.language` already carries it.
- **Reliability:** action dispatch idempotent where possible; failures surface as Error with a human-readable reason, never a silent no-op.
- **Cross-platform:** Windows MVP; macOS + Linux behind the OS-abstraction interface.

---

## 12. Open Questions (tech-dependent — resolve with architecture file)

- ❓ `⚠️ (tech)` Cross-platform shell/runtime delivering always-on-top overlay + global hotkey + tray on Windows/macOS/Linux.
- ❓ `⚠️ (tech)` On-device **wake-word engine** and whether arbitrary custom phrases are supported.
- ❓ `⚠️ (tech)` **STT engine** and **TTS engine** selections (on-device, offline).
- ❓ `⚠️ (tech)` Local-**LLM runtime** — must support **structured / function-calling output** (hard requirement, §8.2).
- ❓ `⚠️ (tech)` Orb rendering approach (Canvas 2D vs WebGL/shaders) — WebGL preferred for additive glow/bloom quality; confirm in tech file.

---

*End of conceptual spec (v1.1). Attach the architecture / tech-stack file to produce the final integrated, implementation-ready specification.*
