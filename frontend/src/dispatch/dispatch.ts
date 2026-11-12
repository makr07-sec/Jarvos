// Action execution: routes through the OS-abstraction boundary with the
// spec-mandated timeout (§8.3 — every action times out to Error with reason).

import type { ActionType, DispatchResult, PendingAction } from "../types";
import { dispatchAction, readClipboardText } from "../platform/platform";
import { builtinsIn, fillTemplate, isoDate } from "../llm/intent";
import { voiceText, type VoiceLang } from "../i18n/voice";

export const ACTION_TIMEOUT_MS = 15_000;

/** Longest clipboard text that goes into a URL. A search for a whole
 *  document is almost always a mistake, and the URL would be huge. */
export const CLIPBOARD_MAX_CHARS = 500;

/** The final target for a step: fills the built-in placeholders a
 *  registered skill uses ({date}, {clipboard}) in the same single pass as its
 *  parameters. An unregistered action is dispatched exactly as approved. */
export async function resolveTarget(
  step: PendingAction,
  now: Date = new Date(),
  lang: VoiceLang = "en",
): Promise<{ target: string } | { error: string }> {
  if (!step.skill) return { target: step.template };
  const t = voiceText(lang);
  // A skill saved before the built-ins existed may declare its own {date}
  // parameter: its spoken value wins (Settings refuses such names now).
  const declared = new Set(step.skill.parameters.map((p) => p.name));
  const needed = builtinsIn(step.template).filter((name) => !declared.has(name));
  if (needed.length === 0) return { target: step.target };
  const values = { ...step.values };
  for (const name of needed) {
    if (name === "date") {
      values.date = isoDate(now);
    } else if (name === "clipboard") {
      // Settings only allows {clipboard} in a web address, where it is
      // percent-encoded; a hand-edited skill file must not reach a shell.
      if (step.action_type !== "open_url") {
        return { error: t.clipboardOnlyUrl };
      }
      let text: string;
      try {
        text = (await readClipboardText()).trim();
      } catch {
        return { error: t.clipboardUnreadable };
      }
      if (!text) return { error: t.clipboardEmpty };
      if (text.length > CLIPBOARD_MAX_CHARS) return { error: t.clipboardTooLong };
      values.clipboard = text;
    }
  }
  return { target: fillTemplate(step.template, values, step.action_type) };
}

export async function executeAction(
  actionType: ActionType,
  target: string,
  timeoutMs: number = ACTION_TIMEOUT_MS,
  skillId?: string,
  lang: VoiceLang = "en",
): Promise<DispatchResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<DispatchResult>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, error: voiceText(lang).timedOut }), timeoutMs);
  });
  try {
    return await Promise.race([dispatchAction(actionType, target, skillId), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Run one step end to end: built-ins, then dispatch with the timeout. */
export async function executeStep(
  step: PendingAction,
  timeoutMs: number = ACTION_TIMEOUT_MS,
  lang: VoiceLang = "en",
): Promise<DispatchResult> {
  const resolved = await resolveTarget(step, new Date(), lang);
  if ("error" in resolved) return { ok: false, error: resolved.error };
  return executeAction(step.action_type, resolved.target, timeoutMs, step.skill?.id, lang);
}
