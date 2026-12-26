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
import { activeConnectorName, BUILTIN_PLACEHOLDERS } from "../types";
import { voiceText, type VoiceLang, type VoiceText } from "../i18n/voice";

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

function defaultSpeech(actionType: ActionType, name: string, t: VoiceText): string {
  return actionType === "run_script" ? t.running(name) : t.opening(name);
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
  t: VoiceText,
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
      if (n === null) return { question: t.whatNumber(p.name) };
      values[p.name] = String(n);
      continue;
    }
    values[p.name] = raw;
  }
  if (missing.length > 0) {
    return { question: t.whatValue(missing) };
  }
  return { values };
}

function decideSkillStep(
  ref: string,
  params: Record<string, string>,
  skills: Skill[],
  config: Config,
  t: VoiceText,
): StepResult {
  const matches = matchSkills(ref, skills);
  if (matches.length === 0) return { kind: "error", message: t.notKnown };
  if (matches.length > 1) {
    return { kind: "clarify", question: t.whichOne(matches.map((s) => s.name)) };
  }
  const skill = matches[0];
  if (skill.action_type === "run_script" && config.script_policy === "off") {
    return { kind: "error", message: t.scriptsOff };
  }
  const filled = paramValues(skill, params, t);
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
    confirm: skill.requires_confirmation ? t.confirmSkill(skill.name) : null,
    warning: null,
    quiet: skill.quiet,
    label: skill.name,
  };
}

function decideAdhocStep(
  actionType: ActionType | null,
  target: string | null,
  config: Config,
  t: VoiceText,
): StepResult {
  // A concrete action that is not in the registry.
  if (!actionType || !target) return { kind: "error", message: t.notKnown };
  const action: PendingAction = { action_type: actionType, template: target, values: {}, target, skill: null };
  if (actionType === "run_script") {
    // §8.3: registered_only means no free-form shell from voice, ever.
    if (config.script_policy === "off") {
      return { kind: "error", message: t.scriptsOff };
    }
    if (config.script_policy === "registered_only") {
      return { kind: "error", message: t.onlyRegisteredScripts };
    }
    return {
      kind: "ready",
      action,
      confirm: t.unregisteredScriptConfirm,
      warning: t.unregisteredScriptWarning(target),
      quiet: false,
      label: target,
    };
  }
  // launch_app / open_url outside the allowlist.
  if (config.allowlist_mode === "strict") {
    return { kind: "error", message: t.notOnAllowlist };
  }
  return {
    kind: "ready",
    action,
    confirm: t.notOnAllowlistConfirm(target),
    warning: t.notOnAllowlistWarning(target),
    quiet: false,
    label: target,
  };
}

function decideStep(step: IntentStep, skills: Skill[], config: Config, t: VoiceText): StepResult {
  return step.skill_id
    ? decideSkillStep(step.skill_id, step.params, skills, config, t)
    : decideAdhocStep(step.action_type, step.target, config, t);
}

/** Time or date, answered from the clock, never from the model, in the
 *  language of the request (24-hour clock). */
function answerInfo(topic: string, now: Date, t: VoiceText): IntentDecision {
  if (topic === "time") {
    const time = now.toLocaleTimeString(t.locale, { hour: "numeric", minute: "2-digit" });
    return { type: "answer", speech: t.time(time) };
  }
  if (topic === "date") {
    const date = now.toLocaleDateString(t.locale, {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
    return { type: "answer", speech: t.date(date) };
  }
  return { type: "error", message: t.notKnown };
}

/** Combine checked steps into one decision: one confirmation covers the whole
 *  request, so a plan never stops half-way to ask. */
function combine(results: StepResult[], modelSpeech: string, t: VoiceText): IntentDecision {
  const many = results.length > 1;
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (r.kind === "error") {
      return { type: "error", message: many ? t.step(i + 1, r.message) : r.message };
    }
    if (r.kind === "clarify") return { type: "clarify", question: r.question };
  }
  const ready = results as Extract<StepResult, { kind: "ready" }>[];
  const steps = ready.map((r) => r.action);
  const labels = ready.map((r) => r.label);
  const allQuiet = ready.every((r) => r.quiet);
  const fallback = many ? t.onIt(labels) : defaultSpeech(steps[0].action_type, labels[0], t);
  const speech = allQuiet ? "" : modelSpeech.trim() || fallback;

  const confirming = ready.filter((r) => r.confirm !== null);
  if (confirming.length === 0) return { type: "execute", steps, speech };
  // A plan asks once, but still says why an unregistered step needs the yes.
  const warnings = ready.map((r) => r.warning).filter((w): w is string => w !== null);
  const question = many
    ? [...warnings, t.goAheadAll(ready.length, labels)].join(" ")
    : (confirming[0].confirm as string);
  return { type: "confirm", question, steps, speech };
}

/** The custom connection: reading is free, anything that changes something
 *  there asks first. A decision is confirmed with its title, which JarvOS
 *  looks up right before asking (useJarvos), so it isn't asked here. */
function decideConnector(params: Record<string, string>, config: Config, t: VoiceText): IntentDecision {
  const name = activeConnectorName(config);
  if (!name) return { type: "error", message: t.notKnown };
  const action = (params.action ?? "").trim().toLowerCase();
  if (action === "briefing" || action === "approvals") {
    return { type: "connector", call: { action }, confirm: null };
  }
  if (action === "task") {
    const text = (params.text ?? "").trim();
    if (!text) return { type: "clarify", question: t.whatPassOn };
    return { type: "connector", call: { action, text }, confirm: t.passOnConfirm(name, text) };
  }
  if (action === "decide") {
    const n = parseSpokenNumber(params.item ?? "");
    if (n === null || !Number.isInteger(n) || n < 1) return { type: "clarify", question: t.whichNumber };
    const decision = (params.decision ?? "").trim().toLowerCase();
    if (decision !== "approve" && decision !== "reject") return { type: "clarify", question: t.approveOrReject };
    return { type: "connector", call: { action, item: n, decision }, confirm: null };
  }
  return { type: "error", message: t.notKnown };
}

/** The §8.2/§8.3 branch: confidence + match count + permission policy.
 *  `lang` is the language of the request: JarvOS's own lines follow it. */
export function decide(
  intent: Intent,
  skills: Skill[],
  config: Config,
  now: Date = new Date(),
  lang: VoiceLang = "en",
): IntentDecision {
  const t = voiceText(lang);
  if (intent.kind === "none") {
    return { type: "error", message: t.notKnown };
  }
  if (intent.kind === "clarify") {
    return {
      type: "clarify",
      question: intent.question?.trim() || t.sayAnotherWay,
    };
  }
  if (intent.confidence < CONFIDENCE_THRESHOLD) {
    return {
      type: "clarify",
      question: intent.question?.trim() || t.notSure,
    };
  }

  if (intent.kind === "note") {
    const text = (intent.params.text ?? "").trim();
    if (!text) {
      return { type: "clarify", question: t.whatRemember };
    }
    // Fixed line, not the model's: a note is all that gets saved, so the
    // reply must not promise a reminder or a time.
    return { type: "note", text, speech: t.savedToInbox };
  }

  if (intent.kind === "recall") {
    // Off unless switched on: the notes are read aloud. Read-only otherwise:
    // the topic goes to the user's own SignalForge account, so it runs
    // without asking.
    if (!config.notes_search) return { type: "error", message: t.notesSearchOff };
    const query = (intent.params.text ?? "").trim();
    return query ? { type: "recall", query } : { type: "clarify", question: t.whatLookUp };
  }

  if (intent.kind === "info") {
    return answerInfo((intent.params.topic ?? "").trim().toLowerCase(), now, t);
  }

  if (intent.kind === "connector") {
    return decideConnector(intent.params, config, t);
  }

  if (intent.kind === "answer") {
    // A spoken answer to a question (Claude only). It runs nothing.
    const speech = intent.speech.trim();
    return speech ? { type: "answer", speech } : { type: "error", message: t.notKnown };
  }

  if (intent.kind === "skill") {
    return combine([decideSkillStep(intent.skill_id ?? "", intent.params, skills, config, t)], intent.speech, t);
  }

  if (intent.kind === "plan") {
    if (intent.steps.length === 0) return { type: "error", message: t.notKnown };
    if (intent.steps.length > MAX_PLAN_STEPS) {
      return { type: "error", message: t.tooManySteps(MAX_PLAN_STEPS) };
    }
    return combine(
      intent.steps.map((s) => decideStep(s, skills, config, t)),
      intent.speech,
      t,
    );
  }

  // kind === "adhoc"
  return combine([decideAdhocStep(intent.action_type, intent.target, config, t)], intent.speech, t);
}

// A word ends at a space or the end ("\b" doesn't work after "ö").
const YES =
  /^(yes|yeah|yep|sure|ok|okay|go ahead|do it|confirm|please do|ja|jawohl|jawoll|jo|klar|genau|gerne|sicher|mach es|mach das|mach schon|mach mal|los)(?=\s|$)/;
const NO =
  /^(no|nope|nah|cancel|stop|don't|do not|never mind|nevermind|nein|nei|nö|ne|nicht|lieber nicht|abbrechen|stopp|halt|vergiss es)(?=\s|$)/;
/** "mach das nicht", "ja nicht", "okay, don't": a negation anywhere means no. */
const NEGATED = /(^|\s)(nicht|not|don't|dont)(\s|$)/;

/** "ja … nein, stopp": taken back in the same breath. */
const WITHDRAWN = /(^|\s)(no|nope|nah|nein|nei|nö|nee|stop|stopp|halt|cancel|abbrechen|abbruch|never mind|nevermind|vergiss es)(\s|$)/;

/** Voice yes/no for the hands-free confirmation loop (§6.4), in English or
 *  German, whatever the request was in. When in doubt it's no: that only
 *  cancels. */
export function parseConfirmation(text: string): "yes" | "no" | null {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[.,!?;:…—–"„“”]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (NO.test(t) || NEGATED.test(t)) return "no";
  if (YES.test(t)) return WITHDRAWN.test(t) ? "no" : "yes";
  return null;
}
