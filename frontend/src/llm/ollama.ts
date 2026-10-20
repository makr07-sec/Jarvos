// Local-LLM intent resolution via Ollama structured outputs (spec §8.2).
// The registry is supplied as the set of available operations, and the model
// must answer through a JSON schema — never free-text parsing (hard req).

import type { Config, Intent, Skill } from "../types";
import { ollamaChat } from "../platform/platform";

const INTENT_SCHEMA = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["skill", "adhoc", "note", "clarify", "none"] },
    skill_id: { type: ["string", "null"] },
    action_type: { type: ["string", "null"], enum: ["launch_app", "open_url", "run_script", null] },
    target: { type: ["string", "null"] },
    params: { type: "object", additionalProperties: { type: "string" } },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    speech: { type: "string" },
    question: { type: ["string", "null"] },
  },
  required: ["kind", "skill_id", "action_type", "target", "params", "confidence", "speech", "question"],
} as const;

function systemPrompt(skills: Skill[]): string {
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
    '- If the user asks you to remember, note down or be reminded of something ("remember that ...", "remind me to ...", "note that ..."), answer kind="note" with params.text set to the thing to remember as one short standalone sentence (keep any time or date words), and action_type and target null.',
    '- If the request is ambiguous, could match several skills, or is missing a required parameter, answer kind="clarify" with a short spoken question.',
    '- If the request is not an action you could ever perform, answer kind="none".',
    "- confidence is your 0..1 certainty that the chosen intent is what the user meant. Be honest; never guess high.",
    "- speech is the short sentence JarvOS says while doing it (e.g. \"Opening Spotify.\"). Keep it under 12 words.",
    "- Extract parameter values from the request into params (string values).",
  ].join("\n");
}

interface OllamaChatResponse {
  message?: { content?: string };
}

function coerceIntent(raw: unknown): Intent {
  const o = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const kind = o.kind;
  const actionType = o.action_type;
  const params: Record<string, string> = {};
  if (typeof o.params === "object" && o.params !== null) {
    for (const [k, v] of Object.entries(o.params as Record<string, unknown>)) {
      params[k] = String(v);
    }
  }
  return {
    kind: kind === "skill" || kind === "adhoc" || kind === "note" || kind === "clarify" || kind === "none"
        ? kind
        : "none",
    skill_id: typeof o.skill_id === "string" ? o.skill_id : null,
    action_type:
      actionType === "launch_app" || actionType === "open_url" || actionType === "run_script"
        ? actionType
        : null,
    target: typeof o.target === "string" ? o.target : null,
    params,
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
): Promise<Intent> {
  if (!config.model_id) {
    throw new Error("No local model selected — pick one in Settings → Model.");
  }
  const messages: { role: string; content: string }[] = [
    { role: "system", content: systemPrompt(skills) },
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
