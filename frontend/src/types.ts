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
}

export const DEFAULT_CONFIG: Config = {
  wake_word: "jarvis",
  wake_word_enabled: true,
  hotkey: "Ctrl+Shift+J",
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
   *  action proposal; "clarify" = needs user input; "none" = no match. */
  kind: "skill" | "adhoc" | "clarify" | "none";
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
