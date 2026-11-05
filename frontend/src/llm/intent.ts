// Intent branching + allowlist policy (spec §8.2, §8.3, §10). Pure — no I/O.

import type { Config, Intent, IntentDecision, Skill } from "../types";

/** Below this the assistant clarifies instead of guessing (§8.2). */
export const CONFIDENCE_THRESHOLD = 0.6;

/** Resolve a skill reference (id, name, or alias) against the registry.
 *  Returns every enabled candidate so ambiguity can route to Awaiting. */
export function matchSkills(ref: string, skills: Skill[]): Skill[] {
  const needle = ref.trim().toLowerCase();
  if (!needle) return [];
  const enabled = skills.filter((s) => s.enabled);
  const byId = enabled.filter((s) => s.id.toLowerCase() === needle);
  if (byId.length > 0) return byId;
  const byName = enabled.filter((s) => s.name.toLowerCase() === needle);
  if (byName.length > 0) return byName;
  return enabled.filter((s) => s.aliases.some((a) => a.toLowerCase() === needle));
}

/** Substitute {param} placeholders in a target with extracted values. */
export function applyParams(target: string, params: Record<string, string>): string {
  return target.replace(/\{(\w+)\}/g, (whole, key: string) => params[key] ?? whole);
}

function missingRequiredParams(skill: Skill, params: Record<string, string>): string[] {
  return skill.parameters
    .filter((p) => p.required && !(p.name in params))
    .map((p) => p.name);
}

function defaultSpeech(actionType: string, name: string): string {
  switch (actionType) {
    case "open_url":
      return `Opening ${name}.`;
    case "run_script":
      return `Running ${name}.`;
    default:
      return `Opening ${name}.`;
  }
}

/** The §8.2/§8.3 branch: confidence + match count + permission policy. */
export function decide(intent: Intent, skills: Skill[], config: Config): IntentDecision {
  if (intent.kind === "none") {
    return { type: "error", message: "I don't know how to do that." };
  }
  if (intent.kind === "clarify") {
    return {
      type: "clarify",
      question: intent.question?.trim() || "Could you say that another way?",
    };
  }
  if (intent.confidence < CONFIDENCE_THRESHOLD) {
    return {
      type: "clarify",
      question: intent.question?.trim() || "I'm not sure I understood — could you rephrase?",
    };
  }

  if (intent.kind === "note") {
    const text = (intent.params.text ?? "").trim();
    if (!text) {
      return { type: "clarify", question: "What should I remember?" };
    }
    // Fixed line, not the model's: a note is all that gets saved, so the
    // reply must not promise a reminder or a time.
    return { type: "note", text, speech: "Saved to your inbox." };
  }

  if (intent.kind === "skill") {
    const matches = matchSkills(intent.skill_id ?? "", skills);
    if (matches.length === 0) {
      return { type: "error", message: "I don't know how to do that." };
    }
    if (matches.length > 1) {
      return {
        type: "clarify",
        question: `Which one — ${matches.map((s) => s.name).join(" or ")}?`,
      };
    }
    const skill = matches[0];
    if (skill.action_type === "run_script" && config.script_policy === "off") {
      return { type: "error", message: "Scripts are turned off in Settings." };
    }
    const missing = missingRequiredParams(skill, intent.params);
    if (missing.length > 0) {
      return { type: "clarify", question: `What should I use for ${missing.join(" and ")}?` };
    }
    const target = applyParams(skill.target, intent.params);
    const speech = intent.speech.trim() || defaultSpeech(skill.action_type, skill.name);
    const pending = {
      action_type: skill.action_type,
      target,
      params: intent.params,
      speech,
      skill,
    };
    if (skill.requires_confirmation) {
      return { type: "confirm", question: `Should I go ahead — ${skill.name}?`, pending };
    }
    return { type: "execute", ...pending };
  }

  // kind === "adhoc": a concrete action that is not in the registry.
  if (!intent.action_type || !intent.target) {
    return { type: "error", message: "I don't know how to do that." };
  }
  if (intent.action_type === "run_script") {
    // §8.3: registered_only means no free-form shell from voice, ever.
    if (config.script_policy === "off") {
      return { type: "error", message: "Scripts are turned off in Settings." };
    }
    if (config.script_policy === "registered_only") {
      return { type: "error", message: "I only run scripts you've registered in Settings." };
    }
    const pending = {
      action_type: intent.action_type,
      target: intent.target,
      params: intent.params,
      speech: intent.speech.trim() || "Running it.",
      skill: null,
    };
    return { type: "confirm", question: `That script isn't registered. Run it anyway?`, pending };
  }
  // launch_app / open_url outside the allowlist.
  if (config.allowlist_mode === "strict") {
    return { type: "error", message: "That's not on your allowlist." };
  }
  const pending = {
    action_type: intent.action_type,
    target: intent.target,
    params: intent.params,
    speech: intent.speech.trim() || defaultSpeech(intent.action_type, intent.target),
    skill: null,
  };
  return {
    type: "confirm",
    question: `“${intent.target}” isn't on your allowlist. Open it anyway?`,
    pending,
  };
}

/** Voice yes/no for the hands-free confirmation loop (§6.4). */
export function parseConfirmation(text: string): "yes" | "no" | null {
  const t = text.trim().toLowerCase().replace(/[.,!?]/g, "");
  if (/^(yes|yeah|yep|sure|ok|okay|go ahead|do it|confirm|please do)\b/.test(t)) return "yes";
  if (/^(no|nope|nah|cancel|stop|don't|do not|never mind|nevermind)\b/.test(t)) return "no";
  return null;
}
