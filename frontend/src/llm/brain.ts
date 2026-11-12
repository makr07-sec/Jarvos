// Which model handles a request. Local first: it is fast, free and private.
// Claude only when the user switched it on (Settings → Claude): for every
// request, or when the local model can't help (no match, a question back,
// low confidence, or the local model isn't reachable).

import type { Config, Intent, Skill } from "../types";
import { CONFIDENCE_THRESHOLD } from "./intent";
import { resolveIntent, type ClarifyContext } from "./ollama";
import { resolveIntentClaude } from "./claude";
import type { VoiceLang } from "../i18n/voice";

/** The local answer isn't one JarvOS can act on. */
export function needsClaude(intent: Intent): boolean {
  return intent.kind === "none" || intent.kind === "clarify" || intent.confidence < CONFIDENCE_THRESHOLD;
}

export interface BrainHooks {
  /** Called right before Claude is asked, e.g. for an "Asking Claude…" caption. */
  onClaude?: () => void;
}

export async function resolveCommand(
  transcript: string,
  skills: Skill[],
  config: Config,
  context?: ClarifyContext,
  hooks: BrainHooks = {},
  lang: VoiceLang = "en",
): Promise<Intent> {
  const now = new Date();
  const claude = () => {
    hooks.onClaude?.();
    return resolveIntentClaude(transcript, skills, config, context, now, lang);
  };
  const localModel = () => resolveIntent(transcript, skills, config, context, now, lang);
  if (config.claude_mode === "always") return claude();
  if (config.claude_mode !== "fallback") return localModel();
  let local: Intent;
  try {
    local = await localModel();
  } catch (localError) {
    try {
      return await claude();
    } catch {
      // Neither answered: the local model is the one the user relies on
      // first, so its reason ("is Ollama running?") is the one to fix.
      throw localError;
    }
  }
  if (!needsClaude(local)) return local;
  try {
    return await claude();
  } catch (e) {
    // Claude unreachable or not set up: a question back from the local model
    // still helps; a plain "no match" would hide why Claude didn't answer.
    if (local.kind === "none") throw e;
    return local;
  }
}
