// Local-LLM intent resolution via Ollama structured outputs (spec §8.2).
// The registry is supplied as the set of available operations, and the model
// must answer through a JSON schema — never free-text parsing (hard req).

import type { ActionType, Config, Intent, IntentStep, Skill } from "../types";
import { activeConnectorName } from "../types";
import { ollamaChat } from "../platform/platform";
import { MAX_PLAN_STEPS } from "./intent";
import { clockLine, intentRules, replyLanguageLine } from "./prompt";
import type { VoiceLang } from "../i18n/voice";
import { tr } from "../i18n/ui";

const ACTION_TYPE_SCHEMA = { type: ["string", "null"], enum: ["launch_app", "open_url", "run_script", null] };
const PARAMS_SCHEMA = { type: "object", additionalProperties: { type: "string" } };

const INTENT_SCHEMA = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["skill", "adhoc", "plan", "note", "recall", "info", "connector", "clarify", "none"] },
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

function systemPrompt(skills: Skill[], now: Date, lang: VoiceLang, connectorName: string): string {
  // The clock and the language go last, so the part before them stays the
  // same between requests and the local model can reuse its prompt cache.
  return [intentRules(skills, "local", connectorName), "", clockLine(now), replyLanguageLine(lang)].join("\n");
}

interface OllamaChatResponse {
  message?: { content?: string };
}

const KINDS: readonly Intent["kind"][] = [
  "skill",
  "adhoc",
  "plan",
  "note",
  "recall",
  "info",
  "connector",
  "clarify",
  "none",
];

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

/** Untrusted model output → a well-typed Intent; anything odd becomes "none".
 *  `allowAnswer` only for Claude: a spoken answer from the small local model
 *  would be a guess, even if it ignored its schema and sent one. */
export function coerceIntent(raw: unknown, allowAnswer = false): Intent {
  const o = asRecord(raw);
  const kinds: readonly Intent["kind"][] = allowAnswer ? [...KINDS, "answer"] : KINDS;
  const kind = kinds.find((k) => k === o.kind) ?? "none";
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
  lang: VoiceLang = "en",
): Promise<Intent> {
  if (!config.model_id) {
    throw new Error(tr("No local model selected — pick one in Settings → Model.", "Kein lokales Modell gewählt – wähle eines unter Einstellungen → Modell."));
  }
  const messages: { role: string; content: string }[] = [
    { role: "system", content: systemPrompt(skills, now, lang, activeConnectorName(config)) },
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
  if (!content) throw new Error(tr("The local model returned an empty response.", "Das lokale Modell hat leer geantwortet."));
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error(tr("The local model did not return structured output.", "Das lokale Modell hat keine strukturierte Antwort geliefert."));
  }
  return coerceIntent(parsed);
}
