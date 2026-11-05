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
  enabled: boolean;
}

export type AllowlistMode = "strict" | "prompt";
export type ScriptPolicy = "registered_only" | "prompt" | "off";
export type ReducedMotionOverride = "auto" | "on" | "off";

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
};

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

/** Structured intent returned by the local LLM (spec §8.2). */
export interface Intent {
  /** "skill" = registered skill match; "adhoc" = unregistered but concrete
   *  action proposal; "note" = save `params.text` to the SignalForge inbox
   *  ("remember ...", "remind me ..."); "clarify" = needs user input;
   *  "none" = no match. */
  kind: "skill" | "adhoc" | "note" | "clarify" | "none";
  skill_id: string | null;
  action_type: ActionType | null;
  target: string | null;
  params: Record<string, string>;
  confidence: number;
  /** Short reply JarvOS speaks on success. */
  speech: string;
  /** Clarification/disambiguation question when kind = "clarify". */
  question: string | null;
}

/** What the pipeline decided to do with an intent (spec §8.2/§8.3 branching). */
export type IntentDecision =
  | { type: "execute"; action_type: ActionType; target: string; params: Record<string, string>; speech: string; skill: Skill | null }
  | { type: "note"; text: string; speech: string }
  | { type: "clarify"; question: string }
  | {
      type: "confirm";
      question: string;
      pending: { action_type: ActionType; target: string; params: Record<string, string>; speech: string; skill: Skill | null };
    }
  | { type: "error"; message: string };

export interface DispatchResult {
  ok: boolean;
  error?: string;
}
