// Intent branching + allowlist policy (spec §8.2, §8.3, §10). Pure — no I/O.

import type {
  ActionType,
  BuiltinPlaceholder,
  Config,
  Intent,
  IntentDecision,
  IntentStep,
  PendingAction,
  Skill,
} from "../types";
import { BUILTIN_PLACEHOLDERS } from "../types";

/** Below this the assistant clarifies instead of guessing (§8.2). */
export const CONFIDENCE_THRESHOLD = 0.6;

/** A longer request is refused rather than run: a misheard sentence must not
 *  fan out into a long chain of actions. */
export const MAX_PLAN_STEPS = 4;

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

/** Fill {name} placeholders in a single pass. Inserted values are never
 *  scanned again, so a spoken value can't smuggle in another placeholder.
 *  In a URL every value is percent-encoded: speech can add words to a search,
 *  never a new query parameter, path or host. Unknown placeholders stay. */
export function fillTemplate(
  template: string,
  values: Record<string, string>,
  actionType: ActionType,
): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(values, key)) return whole;
    const value = values[key];
    return actionType === "open_url" ? encodeURIComponent(value) : value;
  });
}

/** Built-in placeholders a skill's target uses, in order of appearance. */
export function builtinsIn(template: string): BuiltinPlaceholder[] {
  const found = new Set<BuiltinPlaceholder>();
  for (const m of template.matchAll(/\{(\w+)\}/g)) {
    const name = m[1] as BuiltinPlaceholder;
    if (BUILTIN_PLACEHOLDERS.includes(name)) found.add(name);
  }
  return [...found];
}

/** Today's date as YYYY-MM-DD in local time (the {date} placeholder). */
export function isoDate(now: Date): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function defaultSpeech(actionType: ActionType, name: string): string {
  return actionType === "run_script" ? `Running ${name}.` : `Opening ${name}.`;
}

type StepResult =
  | {
      kind: "ready";
      action: PendingAction;
      /** The question for this step alone, or null when it needs no yes. */
      confirm: string | null;
      /** Why an unregistered step needs a yes; kept in a plan's one question. */
      warning: string | null;
      quiet: boolean;
      label: string;
    }
  | { kind: "clarify"; question: string }
  | { kind: "error"; message: string };

const NOT_KNOWN = "I don't know how to do that.";

/** "1,000" / "1'000" / "1 000" → 1000, "2,5" → 2.5, "1.5" → 1.5; anything
 *  else → null, so JarvOS asks instead of running with a wrong number. */
export function parseSpokenNumber(raw: string): number | null {
  const t = raw.trim().replace(/['\u2019\s]/g, "");
  let normalized: string;
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) normalized = t.replace(/,/g, "");
  else if (/^-?\d+,\d+$/.test(t)) normalized = t.replace(",", ".");
  else if (/^-?\d+(\.\d+)?$/.test(t)) normalized = t;
  else return null;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

/** Values for a skill's declared parameters, or the question to ask. Only
 *  declared parameters are used: the model never sees a skill's target, and
 *  built-in names can't be declared (Settings rejects them), so a model
 *  answer can't fill {clipboard} or {date}. */
function paramValues(
  skill: Skill,
  params: Record<string, string>,
): { values: Record<string, string> } | { question: string } {
  const values: Record<string, string> = {};
  const missing: string[] = [];
  for (const p of skill.parameters) {
    const raw = Object.prototype.hasOwnProperty.call(params, p.name) ? params[p.name].trim() : "";
    if (!raw) {
      if (p.required) missing.push(p.name);
      values[p.name] = "";
      continue;
    }
    if (p.type === "number") {
      const n = parseSpokenNumber(raw);
      if (n === null) return { question: `What number should I use for ${p.name}?` };
      values[p.name] = String(n);
      continue;
    }
    values[p.name] = raw;
  }
  if (missing.length > 0) {
    return { question: `What should I use for ${missing.join(" and ")}?` };
  }
  return { values };
}

function decideSkillStep(ref: string, params: Record<string, string>, skills: Skill[], config: Config): StepResult {
  const matches = matchSkills(ref, skills);
  if (matches.length === 0) return { kind: "error", message: NOT_KNOWN };
  if (matches.length > 1) {
    return { kind: "clarify", question: `Which one — ${matches.map((s) => s.name).join(" or ")}?` };
  }
  const skill = matches[0];
  if (skill.action_type === "run_script" && config.script_policy === "off") {
    return { kind: "error", message: "Scripts are turned off in Settings." };
  }
  const filled = paramValues(skill, params);
  if ("question" in filled) return { kind: "clarify", question: filled.question };
  return {
    kind: "ready",
    action: {
      action_type: skill.action_type,
      template: skill.target,
      values: filled.values,
      target: fillTemplate(skill.target, filled.values, skill.action_type),
      skill,
    },
    confirm: skill.requires_confirmation ? `Should I go ahead — ${skill.name}?` : null,
    warning: null,
    quiet: skill.quiet,
    label: skill.name,
  };
}

function decideAdhocStep(actionType: ActionType | null, target: string | null, config: Config): StepResult {
  // A concrete action that is not in the registry.
  if (!actionType || !target) return { kind: "error", message: NOT_KNOWN };
  const action: PendingAction = { action_type: actionType, template: target, values: {}, target, skill: null };
  if (actionType === "run_script") {
    // §8.3: registered_only means no free-form shell from voice, ever.
    if (config.script_policy === "off") {
      return { kind: "error", message: "Scripts are turned off in Settings." };
    }
    if (config.script_policy === "registered_only") {
      return { kind: "error", message: "I only run scripts you've registered in Settings." };
    }
    return {
      kind: "ready",
      action,
      confirm: "That script isn't registered. Run it anyway?",
      warning: `“${target}” is a script you haven't registered.`,
      quiet: false,
      label: target,
    };
  }
  // launch_app / open_url outside the allowlist.
  if (config.allowlist_mode === "strict") {
    return { kind: "error", message: "That's not on your allowlist." };
  }
  return {
    kind: "ready",
    action,
    confirm: `“${target}” isn't on your allowlist. Open it anyway?`,
    warning: `“${target}” isn't on your allowlist.`,
    quiet: false,
    label: target,
  };
}

function decideStep(step: IntentStep, skills: Skill[], config: Config): StepResult {
  return step.skill_id
    ? decideSkillStep(step.skill_id, step.params, skills, config)
    : decideAdhocStep(step.action_type, step.target, config);
}

/** Time or date, answered from the clock, never from the model. The replies
 *  are English for now, so the date is too (24-hour clock). */
function answerInfo(topic: string, now: Date): IntentDecision {
  const locale = "en-GB";
  if (topic === "time") {
    const time = now.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
    return { type: "answer", speech: `It's ${time}.` };
  }
  if (topic === "date") {
    const date = now.toLocaleDateString(locale, {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
    return { type: "answer", speech: `Today is ${date}.` };
  }
  return { type: "error", message: NOT_KNOWN };
}

/** Combine checked steps into one decision: one confirmation covers the whole
 *  request, so a plan never stops half-way to ask. */
function combine(results: StepResult[], modelSpeech: string): IntentDecision {
  const many = results.length > 1;
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (r.kind === "error") {
      return { type: "error", message: many ? `Step ${i + 1}: ${r.message}` : r.message };
    }
    if (r.kind === "clarify") return { type: "clarify", question: r.question };
  }
  const ready = results as Extract<StepResult, { kind: "ready" }>[];
  const steps = ready.map((r) => r.action);
  const labels = ready.map((r) => r.label);
  const allQuiet = ready.every((r) => r.quiet);
  const fallback = many
    ? `On it: ${labels.join(", then ")}.`
    : defaultSpeech(steps[0].action_type, labels[0]);
  const speech = allQuiet ? "" : modelSpeech.trim() || fallback;

  const confirming = ready.filter((r) => r.confirm !== null);
  if (confirming.length === 0) return { type: "execute", steps, speech };
  // A plan asks once, but still says why an unregistered step needs the yes.
  const warnings = ready.map((r) => r.warning).filter((w): w is string => w !== null);
  const question = many
    ? [...warnings, `Should I go ahead with all ${ready.length}: ${labels.join(", then ")}?`].join(" ")
    : (confirming[0].confirm as string);
  return { type: "confirm", question, steps, speech };
}

/** The §8.2/§8.3 branch: confidence + match count + permission policy. */
export function decide(intent: Intent, skills: Skill[], config: Config, now: Date = new Date()): IntentDecision {
  if (intent.kind === "none") {
    return { type: "error", message: NOT_KNOWN };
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

  if (intent.kind === "info") {
    return answerInfo((intent.params.topic ?? "").trim().toLowerCase(), now);
  }

  if (intent.kind === "answer") {
    // A spoken answer to a question (Claude only). It runs nothing.
    const speech = intent.speech.trim();
    return speech ? { type: "answer", speech } : { type: "error", message: NOT_KNOWN };
  }

  if (intent.kind === "skill") {
    return combine([decideSkillStep(intent.skill_id ?? "", intent.params, skills, config)], intent.speech);
  }

  if (intent.kind === "plan") {
    if (intent.steps.length === 0) return { type: "error", message: NOT_KNOWN };
    if (intent.steps.length > MAX_PLAN_STEPS) {
      return {
        type: "error",
        message: `That's more than ${MAX_PLAN_STEPS} steps at once. Ask for fewer.`,
      };
    }
    return combine(
      intent.steps.map((s) => decideStep(s, skills, config)),
      intent.speech,
    );
  }

  // kind === "adhoc"
  return combine([decideAdhocStep(intent.action_type, intent.target, config)], intent.speech);
}

/** Voice yes/no for the hands-free confirmation loop (§6.4). */
export function parseConfirmation(text: string): "yes" | "no" | null {
  const t = text.trim().toLowerCase().replace(/[.,!?]/g, "");
  if (/^(yes|yeah|yep|sure|ok|okay|go ahead|do it|confirm|please do)\b/.test(t)) return "yes";
  if (/^(no|nope|nah|cancel|stop|don't|do not|never mind|nevermind)\b/.test(t)) return "no";
  return null;
}
