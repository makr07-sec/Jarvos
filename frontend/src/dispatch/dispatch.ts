// Action execution: routes through the OS-abstraction boundary with the
// spec-mandated timeout (§8.3 — every action times out to Error with reason).

import type { ActionType, DispatchResult } from "../types";
import { dispatchAction } from "../platform/platform";

export const ACTION_TIMEOUT_MS = 15_000;

export async function executeAction(
  actionType: ActionType,
  target: string,
  timeoutMs: number = ACTION_TIMEOUT_MS,
  skillId?: string,
): Promise<DispatchResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<DispatchResult>((resolve) => {
    timer = setTimeout(
      () => resolve({ ok: false, error: "The action timed out." }),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([dispatchAction(actionType, target, skillId), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
