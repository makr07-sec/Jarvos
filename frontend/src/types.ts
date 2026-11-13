// Domain model — mirrors handoff/JarvOS-spec.md §7 (conceptual data model).

export type ActionType = "launch_app" | "open_url" | "run_script";

export interface SkillParameter {
  name: string;
  type: "string" | "number" | "boolean";
  required: boolean;
}

export interface Skill {
  id: string;
  name: string;
  /** Natural-language trigger guidance supplied to the LLM. */
  description: string;
  aliases: string[];
  action_type: ActionType;
  /** App id / path, URL, or script text depending on action_type. */
  target: string;
  parameters: SkillParameter[];
  requires_confirmation: boolean;
  /** Do it without a spoken reply (the orb still shows Success). Together
   *  with requires_confirmation this is the skill's autonomy level:
   *  ask first / do it and say so / do it quietly. */
  quiet: boolean;
  enabled: boolean;
}

/** Placeholders JarvOS fills itself at dispatch time, never the model.
 *  Reserved: a skill parameter may not use these names. */
export const BUILTIN_PLACEHOLDERS = ["clipboard", "date"] as const;
export type BuiltinPlaceholder = (typeof BUILTIN_PLACEHOLDERS)[number];

export type AllowlistMode = "strict" | "prompt";
export type ScriptPolicy = "registered_only" | "prompt" | "off";
export type ReducedMotionOverride = "auto" | "on" | "off";
/** When Claude handles a request: never, when the local model can't, or always. */
export type ClaudeMode = "off" | "fallback" | "always";
/** How JarvOS reaches Claude: the user's own API key, or (developer option,
 *  owner only) the Claude Code CLI signed in on this computer. */
export type ClaudeVia = "api_key" | "claude_code";

export interface Config {
  wake_word: string;
  wake_word_enabled: boolean;
  hotkey: string;
  /** Global hotkey that rewrites the selected text in any app through the
   *  local model. Empty = off (the default). */
  rewrite_hotkey: string;
  push_to_talk: boolean;
  mic_device_id: string;
  output_device_id: string;
  language: string;
  model_id: string;
  tts_enabled: boolean;
  tts_voice: string;
  allowlist_mode: AllowlistMode;
  script_policy: ScriptPolicy;
  reduced_motion_override: ReducedMotionOverride;
  /** First-run stepper (model, mic, starter skill) completed once and never shown again. */
  onboarding_completed: boolean;
  /** Native tray notification when an action/Ollama error hits while the overlay is hidden. */
  os_notifications: boolean;
  /** Opt-in, off by default (spec §11 no-history promise): appends executed
   *  action records (timestamp, skill id, action type, target, result) to a
   *  local rotating log file. Never leaves the machine. */
  audit_log_enabled: boolean;
  /** Opt-in, off by default: writes warn/error-level diagnostic log lines
   *  (e.g. failed actions/Ollama calls) to a local file for troubleshooting.
   *  Distinct from audit_log_enabled — this is engine diagnostics, not a
   *  record of what JarvOS did. Never leaves the machine. */
  log_to_file: boolean;
  /** Opt-in, off by default: Claude as the reasoning core (llm/brain.ts).
   *  The transcript and the skill list then go to Anthropic. */
  claude_mode: ClaudeMode;
  /** Only read while dev_options is on; otherwise always the API key. */
  claude_via: ClaudeVia;
  /** Hidden developer options (Settings → About → tap the version 7 times). */
  dev_options: boolean;
  /** The name the user says for their custom connection ("the company");
   *  empty = no connection. Address and key live in Rust (connector.rs).
   *  Only used while dev_options is on: see activeConnectorName. */
  connector_name: string;
  /** Opt-in, off by default: "what do my notes say about ..." searches the
   *  SignalForge notes (with the inbox key) and reads the best matches aloud,
   *  so anyone in earshot hears them. */
  notes_search: boolean;
}

export const DEFAULT_CONFIG: Config = {
  wake_word: "jarvis",
  wake_word_enabled: true,
  hotkey: "Ctrl+Shift+J",
  rewrite_hotkey: "",
  push_to_talk: false,
  mic_device_id: "",
  output_device_id: "",
  language: "en",
  model_id: "",
  tts_enabled: true,
  tts_voice: "",
  allowlist_mode: "strict",
  script_policy: "registered_only",
  reduced_motion_override: "auto",
  onboarding_completed: false,
  os_notifications: true,
  audit_log_enabled: false,
  log_to_file: false,
  claude_mode: "off",
  claude_via: "api_key",
  dev_options: false,
  connector_name: "",
  notes_search: false,
};

/** The custom connection's name while it can be used. It belongs to the
 *  developer options, so hiding them turns it off; the saved address and key
 *  stay until removed and work again once the options are shown. */
export function activeConnectorName(config: Config): string {
  return config.dev_options ? config.connector_name.trim() : "";
}

/** The 9 canonical orb states (spec §6.2). */
export type OrbState =
  | "idle"
  | "wake"
  | "listening"
  | "thinking"
  | "executing"
  | "speaking"
  | "success"
  | "error"
  | "awaiting";

/** One action inside a multi-step request (Intent.kind = "plan"). Same
 *  fields as a single skill/adhoc intent: a skill_id for a registered
 *  skill, or action_type + target for an unregistered action. */
export interface IntentStep {
  skill_id: string | null;
  action_type: ActionType | null;
  target: string | null;
  params: Record<string, string>;
}

/** Structured intent returned by the local LLM (spec §8.2). */
export interface Intent {
  /** "skill" = registered skill match; "adhoc" = unregistered but concrete
   *  action proposal; "plan" = several actions in order (`steps`);
   *  "note" = save `params.text` to the SignalForge inbox ("remember ...",
   *  "remind me ..."); "recall" = look `params.text` up in the user's
   *  SignalForge notes ("what do my notes say about ..."); "info" = the
   *  current time or date (`params.topic`),
   *  answered by JarvOS itself, never by the model; "answer" = a spoken
   *  answer to a question (`speech`), only from Claude; "connector" = the
   *  custom connection (`params.action`: briefing | approvals | decide |
   *  task, with `params.text` / `params.item` / `params.decision`);
   *  "clarify" = needs user input; "none" = no match. */
  kind: "skill" | "adhoc" | "plan" | "note" | "recall" | "info" | "answer" | "connector" | "clarify" | "none";
  skill_id: string | null;
  action_type: ActionType | null;
  target: string | null;
  params: Record<string, string>;
  /** Only for kind = "plan"; empty otherwise. */
  steps: IntentStep[];
  confidence: number;
  /** Short reply JarvOS speaks on success. */
  speech: string;
  /** Clarification/disambiguation question when kind = "clarify". */
  question: string | null;
}

/** One action ready to dispatch, after matching and policy checks. */
export interface PendingAction {
  action_type: ActionType;
  /** The skill's target as written, with its {placeholders}; for an
   *  unregistered action the target itself, and nothing is filled in. */
  template: string;
  /** Values for the skill's declared parameters (missing optional ones are
   *  empty). Built-in placeholders are added at dispatch, in the same single
   *  pass, so a spoken value can never turn into another placeholder. */
  values: Record<string, string>;
  /** `template` with `values` filled in, built-ins still open — for captions
   *  and confirmation questions. */
  target: string;
  skill: Skill | null;
}

/** One request to the custom connection (connector.rs). `item` is the
 *  spoken number of a waiting decision; `id` is filled in once JarvOS has
 *  looked it up, right before asking for the yes. */
export interface ConnectorCall {
  action: "briefing" | "approvals" | "decide" | "task";
  text?: string;
  item?: number;
  decision?: "approve" | "reject";
  id?: string;
}

/** One note found by the notes search (inbox.rs NoteHit). */
export interface NoteHit {
  title: string;
  excerpt: string;
}

/** What the notes search found (inbox.rs NotesFound): the best open notes,
 *  best first, and how many PIN-locked notes matched. Locked notes are
 *  never named, so their titles aren't said out loud. */
export interface NotesFound {
  hits: NoteHit[];
  locked: number;
}

/** What the pipeline decided to do with an intent (spec §8.2/§8.3 branching).
 *  `execute` and `confirm` carry one or more steps, run in order. */
export type IntentDecision =
  | { type: "execute"; steps: PendingAction[]; speech: string }
  | { type: "connector"; call: ConnectorCall; confirm: string | null }
  | { type: "confirm"; question: string; steps: PendingAction[]; speech: string }
  | { type: "note"; text: string; speech: string }
  | { type: "recall"; query: string }
  | { type: "answer"; speech: string }
  | { type: "clarify"; question: string }
  | { type: "error"; message: string };

export interface DispatchResult {
  ok: boolean;
  error?: string;
}
