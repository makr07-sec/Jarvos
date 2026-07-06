import { describe, expect, it } from "vitest";
import { OrbMachine, canTransition } from "./orbMachine";
import type { OrbState } from "../types";

describe("orb state machine (spec §6.2 exit map)", () => {
  it("allows exactly the spec's exits", () => {
    const allowed: [OrbState, OrbState][] = [
      ["idle", "wake"],
      ["wake", "listening"],
      ["listening", "thinking"],
      ["listening", "idle"],
      ["listening", "error"], // empty/garbled transcription, no LLM call
      ["thinking", "executing"],
      ["thinking", "awaiting"],
      ["thinking", "error"],
      ["thinking", "listening"], // interruption
      ["executing", "speaking"],
      ["executing", "success"],
      ["executing", "error"],
      ["speaking", "success"],
      ["speaking", "listening"], // interruption
      ["success", "idle"],
      ["error", "awaiting"],
      ["error", "idle"],
      ["awaiting", "listening"],
      ["awaiting", "thinking"],
      ["awaiting", "idle"],
    ];
    for (const [from, to] of allowed) {
      expect(canTransition(from, to), `${from} → ${to}`).toBe(true);
    }
  });

  it("rejects illegal jumps", () => {
    const forbidden: [OrbState, OrbState][] = [
      ["idle", "listening"], // must pass through wake
      ["idle", "executing"],
      ["listening", "executing"], // must think first (even yes/no replies)
      ["listening", "speaking"],
      ["success", "error"],
      ["success", "wake"],
      ["executing", "listening"],
      ["wake", "thinking"],
      ["awaiting", "executing"],
    ];
    for (const [from, to] of forbidden) {
      expect(canTransition(from, to), `${from} → ${to}`).toBe(false);
    }
  });

  it("never self-transitions", () => {
    const states: OrbState[] = [
      "idle",
      "wake",
      "listening",
      "thinking",
      "executing",
      "speaking",
      "success",
      "error",
      "awaiting",
    ];
    for (const s of states) expect(canTransition(s, s)).toBe(false);
  });

  it("walks the canonical happy path", () => {
    const m = new OrbMachine();
    const seen: OrbState[] = [];
    m.subscribe((s) => seen.push(s));
    for (const s of ["wake", "listening", "thinking", "executing", "speaking", "success", "idle"] as OrbState[]) {
      expect(m.transition(s)).toBe(true);
    }
    expect(seen).toEqual(["wake", "listening", "thinking", "executing", "speaking", "success", "idle"]);
  });

  it("dismiss returns to idle from any active state (§8.5)", () => {
    const m = new OrbMachine();
    m.transition("wake");
    m.transition("listening");
    m.transition("thinking");
    expect(m.dismiss()).toBe(true);
    expect(m.state).toBe("idle");
    expect(m.dismiss()).toBe(false); // already at rest
  });

  it("stays put on an illegal transition", () => {
    const m = new OrbMachine();
    expect(m.transition("executing")).toBe(false);
    expect(m.state).toBe("idle");
  });
});
