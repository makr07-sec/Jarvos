// Local-LLM intent resolution via Ollama structured outputs (spec §8.2).
// The registry is supplied as the set of available operations, and the model
// must answer through a JSON schema — never free-text parsing (hard req).

import type { ActionType, Config, Intent, IntentStep, Skill } from "../types";
import { ollamaChat } from "../platform/platform";
import { MAX_PLAN_STEPS } from "./intent";

const ACTION_TYPE_SCHEMA = { type: ["string", "null"], enum: ["launch_app", "open_url", "run_script", null] };
const PARAMS_SCHEMA = { type: "object", additionalProperties: { type: "string" } };

const INTENT_SCHEMA = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["skill", "adhoc", "plan", "note", "info", "clarify", "none"] },
    skill_id: { type: ["string", "null"] },
    action_type: ACTION_TYPE_SCHEMA,
    target: { type: ["string", "null"] },
    params: PARAMS_SCHEMA,
    steps: {
      type: "array",
      // One more than allowed: a longer request then reaches decide() and is
      // refused, instead of the model silently cutting it to the first four.
      maxItems: MAX_PLAN_STEPS + 1,
      items: {
        type: "object",
        properties: {
          skill_id: { type: ["string", "null"] },
          action_type: ACTION_TYPE_SCHEMA,
          target: { type: ["string", "null"] },
          params: PARAMS_SCHEMA,
        },
        required: ["skill_id", "action_type", "target", "params"],
      },
    },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    speech: { type: "string" },
    question: { type: ["string", "null"] },
  },
  required: ["kind", "skill_id", "action_type", "target", "params", "steps", "confidence", "speech", "question"],
} as const;

/** "Thursday, 12 November 2026, 14:05" — so "tomorrow" or "tonight" in a
 *  request can be understood. Only the clock, nothing else about the machine. */
function clockLine(now: Date): string {
  const date = now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const time = now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return `${date}, ${time}`;
}

function systemPrompt(skills: Skill[], now: Date): string {
  const registry = skills
    .filter((s) => s.enabled)
    .map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      aliases: s.aliases,
      action_type: s.action_type,
      parameters: s.parameters,
    }));
  return [
    "You are JarvOS, a local desktop voice assistant. Map the user's spoken request to ONE structured intent.",
    "",
    "Registered skills (the allowlist of operations you can invoke):",
    JSON.stringify(registry, null, 2),
    "",
    "Rules:",
    '- If the request clearly matches one registered skill, answer kind="skill" with its skill_id and any extracted params.',
    '- If it is a concrete launch/open/run request that matches NO registered skill, answer kind="adhoc" with action_type and target (an app name, a full URL, or a script).',
    `- If the request asks for several actions in a row ("open X and then Y", "start A, B and C"), answer kind="plan" with one entry per action in steps, in the order spoken (at most ${MAX_PLAN_STEPS}). Each step has skill_id and params for a registered skill, or action_type and target for an unregistered action. Leave the top-level skill_id, action_type and target null.`,
    '- If the user asks what time it is or what today\'s date is, answer kind="info" with params.topic set to "time" or "date". Never state the time yourself.',
    '- If the user asks you to remember, note down or be reminded of something ("remember that ...", "remind me to ...", "note that ..."), answer kind="note" with params.text set to the thing to remember as one short standalone sentence (keep any time or date words), and action_type and target null.',
    '- If the request is ambiguous, could match several skills, or is missing a required parameter, answer kind="clarify" with a short spoken question.',
    '- If the request is not an action you could ever perform, answer kind="none".',
    "- confidence is your 0..1 certainty that the chosen intent is what the user meant. Be honest; never guess high.",
    "- speech is the short sentence JarvOS says while doing it (e.g. \"Opening Spotify.\"). Keep it under 12 words.",
    "- Extract parameter values from the request into params (string values).",
    '- steps is an empty list unless kind="plan".',
    "",
    // Last, so the part before it stays the same between requests and the
    // local model can reuse its prompt cache.
    `The local date and time now: ${clockLine(now)}.`,
  ].join("\n");
}

interface OllamaChatResponse {
  message?: { content?: string };
}

const KINDS: readonly Intent["kind"][] = ["skill", "adhoc", "plan", "note", "info", "clarify", "none"];

function asRecord(raw: unknown): Record<string, unknown> {
  return (typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
}

function coerceActionType(raw: unknown): ActionType | null {
  return raw === "launch_app" || raw === "open_url" || raw === "run_script" ? raw : null;
}

function coerceParams(raw: unknown): Record<string, string> {
  const params: Record<string, string> = {};
  for (const [k, v] of Object.entries(asRecord(raw))) {
    if (v !== null && v !== undefined) params[k] = String(v);
  }
  return params;
}

function coerceStep(raw: unknown): IntentStep {
  const s = asRecord(raw);
  return {
    skill_id: typeof s.skill_id === "string" && s.skill_id.trim() ? s.skill_id : null,
    action_type: coerceActionType(s.action_type),
    target: typeof s.target === "string" && s.target.trim() ? s.target : null,
    params: coerceParams(s.params),
  };
}

/** Untrusted model output → a well-typed Intent; anything odd becomes "none". */
export function coerceIntent(raw: unknown): Intent {
  const o = asRecord(raw);
  const kind = KINDS.find((k) => k === o.kind) ?? "none";
  return {
    kind,
    skill_id: typeof o.skill_id === "string" ? o.skill_id : null,
    action_type: coerceActionType(o.action_type),
    target: typeof o.target === "string" ? o.target : null,
    params: coerceParams(o.params),
    steps: kind === "plan" && Array.isArray(o.steps) ? o.steps.map(coerceStep) : [],
    confidence: typeof o.confidence === "number" ? Math.min(1, Math.max(0, o.confidence)) : 0,
    speech: typeof o.speech === "string" ? o.speech : "",
    question: typeof o.question === "string" ? o.question : null,
  };
}

export interface ClarifyContext {
  /** The question JarvOS asked in the Awaiting state. */
  question: string;
  /** The transcript that led to it. */
  original: string;
}

export async function resolveIntent(
  transcript: string,
  skills: Skill[],
  config: Config,
  context?: ClarifyContext,
  now: Date = new Date(),
): Promise<Intent> {
  if (!config.model_id) {
    throw new Error("No local model selected — pick one in Settings → Model.");
  }
  const messages: { role: string; content: string }[] = [
    { role: "system", content: systemPrompt(skills, now) },
  ];
  if (context) {
    messages.push(
      { role: "user", content: context.original },
      { role: "assistant", content: context.question },
    );
  }
  messages.push({ role: "user", content: transcript });

  const response = (await ollamaChat({
    model: config.model_id,
    messages,
    stream: false,
    format: INTENT_SCHEMA,
    options: { temperature: 0 },
  })) as OllamaChatResponse;

  const content = response.message?.content;
  if (!content) throw new Error("The local model returned an empty response.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error("The local model did not return structured output.");
  }
  return coerceIntent(parsed);
}
