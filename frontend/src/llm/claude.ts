// Claude as the reasoning core (opt-in). Same structured intent as the local
// model, plus kind="answer" for questions. Claude gets no tools: what runs is
// still decided by decide() and the allowlist. The request goes through Rust
// (src-tauri/src/claude.rs), which holds the API key; this side never sees it.

import type { Config, Intent, Skill } from "../types";
import { activeConnectorName } from "../types";
import { claudeIntent, type ClaudeMessage } from "../platform/platform";
import { coerceIntent, type ClarifyContext } from "./ollama";
import { clockLine, intentRules, replyLanguageLine } from "./prompt";
import type { VoiceLang } from "../i18n/voice";
import { tr } from "../i18n/ui";

const NULLABLE_STRING = { anyOf: [{ type: "string" }, { type: "null" }] };
const ACTION_TYPE = {
  anyOf: [{ type: "string", enum: ["launch_app", "open_url", "run_script"] }, { type: "null" }],
};
/** Claude's structured outputs need a closed shape, so params is a list of
 *  name/value pairs instead of a free-form object. */
const PARAMS = {
  type: "array",
  items: {
    type: "object",
    properties: { name: { type: "string" }, value: { type: "string" } },
    required: ["name", "value"],
    additionalProperties: false,
  },
};

/** No numeric or length limits: Claude's structured outputs don't take them.
 *  decide() checks the step count and coerceIntent clamps confidence. */
export const CLAUDE_INTENT_SCHEMA = {
  type: "object",
  properties: {
    kind: {
      type: "string",
      enum: ["skill", "adhoc", "plan", "note", "recall", "info", "answer", "connector", "clarify", "none"],
    },
    skill_id: NULLABLE_STRING,
    action_type: ACTION_TYPE,
    target: NULLABLE_STRING,
    params: PARAMS,
    steps: {
      type: "array",
      items: {
        type: "object",
        properties: { skill_id: NULLABLE_STRING, action_type: ACTION_TYPE, target: NULLABLE_STRING, params: PARAMS },
        required: ["skill_id", "action_type", "target", "params"],
        additionalProperties: false,
      },
    },
    confidence: { type: "number" },
    speech: { type: "string" },
    question: NULLABLE_STRING,
  },
  required: ["kind", "skill_id", "action_type", "target", "params", "steps", "confidence", "speech", "question"],
  additionalProperties: false,
};

/** [{name, value}] → {name: value}; anything else → {} (coerceIntent then
 *  treats it like any other missing params). */
function paramsFromList(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;
  const params: Record<string, unknown> = {};
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const { name, value } = entry as { name?: unknown; value?: unknown };
    if (typeof name === "string" && name.trim()) params[name] = value;
  }
  return params;
}

/** Claude's answer (params as lists) → the shape coerceIntent reads. */
export function fromClaude(raw: unknown): Intent {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return coerceIntent(raw, true);
  const o = raw as Record<string, unknown>;
  return coerceIntent({
    ...o,
    params: paramsFromList(o.params),
    steps: Array.isArray(o.steps)
      ? o.steps.map((s: unknown) =>
          typeof s === "object" && s !== null
            ? { ...(s as Record<string, unknown>), params: paramsFromList((s as Record<string, unknown>).params) }
            : s,
        )
      : o.steps,
  }, true);
}

function messagesFor(transcript: string, context?: ClarifyContext): ClaudeMessage[] {
  const messages: ClaudeMessage[] = [];
  if (context) {
    messages.push({ role: "user", content: context.original }, { role: "assistant", content: context.question });
  }
  messages.push({ role: "user", content: transcript });
  return messages;
}

export async function resolveIntentClaude(
  transcript: string,
  skills: Skill[],
  config: Config,
  context?: ClarifyContext,
  now: Date = new Date(),
  lang: VoiceLang = "en",
): Promise<Intent> {
  const text = await claudeIntent({
    system: intentRules(skills, "claude", activeConnectorName(config)),
    context: `${clockLine(now)}\n${replyLanguageLine(lang)}`,
    messages: messagesFor(transcript, context),
    schema: CLAUDE_INTENT_SCHEMA,
    // The Claude Code path is a developer option; with them off it is never used.
    via: config.dev_options ? config.claude_via : "api_key",
  });
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(tr("Claude did not return structured output.", "Claude hat keine strukturierte Antwort geliefert."));
  }
  return fromClaude(parsed);
}
