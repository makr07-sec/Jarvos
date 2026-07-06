// Canonical 9-state orb engine (spec §6.2 / §8.1). The transition table below
// is the spec's exit map verbatim — the orchestrator may only move along it.

import type { OrbState } from "../types";

const EXITS: Record<OrbState, readonly OrbState[]> = {
  // At rest → Wake on activation trigger.
  idle: ["wake"],
  // Wake settles into Listening; dismiss during the spring returns to Idle.
  wake: ["listening", "idle"],
  // End-of-speech → Thinking; dismiss/timeout → Idle;
  // empty/garbled transcription → Error with no LLM call (§6.3).
  listening: ["thinking", "idle", "error"],
  // Resolved → Executing; ambiguous/confirm → Awaiting; no match → Error;
  // user interrupts by speaking → Listening (§8.5); dismiss → Idle.
  thinking: ["executing", "awaiting", "error", "listening", "idle"],
  // Action done → Speaking (reply) or Success; failure/timeout → Error.
  executing: ["speaking", "success", "error", "idle"],
  // Reply finished → Success; interrupt → Listening; dismiss → Idle.
  speaking: ["success", "listening", "idle"],
  // One-shot bloom then back to rest.
  success: ["idle"],
  // Error may hand off to a clarification (Awaiting) or settle to Idle.
  error: ["awaiting", "idle"],
  // Reply re-arms the mic (Listening) or resolves directly (Thinking);
  // cancel → Idle.
  awaiting: ["listening", "thinking", "idle"],
};

export function canTransition(from: OrbState, to: OrbState): boolean {
  if (from === to) return false;
  return EXITS[from].includes(to);
}

export class OrbMachine {
  private current: OrbState = "idle";
  private listeners = new Set<(state: OrbState) => void>();

  get state(): OrbState {
    return this.current;
  }

  subscribe(fn: (state: OrbState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Attempt a spec-legal transition; returns false (and stays) if illegal. */
  transition(to: OrbState): boolean {
    if (!canTransition(this.current, to)) return false;
    this.current = to;
    this.listeners.forEach((fn) => fn(to));
    return true;
  }

  /** Esc / click-away from any active state → Idle (§8.5). */
  dismiss(): boolean {
    if (this.current === "idle") return false;
    this.current = "idle";
    this.listeners.forEach((fn) => fn("idle"));
    return true;
  }
}
