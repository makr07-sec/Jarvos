import { describe, expect, it } from "vitest";
import { coerceIntent } from "./ollama";

describe("coerceIntent (untrusted model output)", () => {
  it("keeps a plan's steps and drops junk inside them", () => {
    const i = coerceIntent({
      kind: "plan",
      confidence: 0.8,
      steps: [
        { skill_id: "notepad", action_type: null, target: null, params: { a: 1, b: null } },
        { skill_id: "  ", action_type: "format_disk", target: "", params: [] },
        "garbage",
      ],
    });
    expect(i.kind).toBe("plan");
    expect(i.steps).toEqual([
      { skill_id: "notepad", action_type: null, target: null, params: { a: "1" } },
      { skill_id: null, action_type: null, target: null, params: {} },
      { skill_id: null, action_type: null, target: null, params: {} },
    ]);
  });

  it("steps are ignored unless kind is plan", () => {
    const i = coerceIntent({ kind: "skill", skill_id: "x", steps: [{ skill_id: "y" }] });
    expect(i.steps).toEqual([]);
  });

  it("unknown kind → none; confidence clamped", () => {
    expect(coerceIntent({ kind: "hack", confidence: 7 })).toMatchObject({ kind: "none", confidence: 1 });
    expect(coerceIntent(null)).toMatchObject({ kind: "none", confidence: 0, steps: [] });
  });

  it("a spoken answer is Claude's only: from the local model it reads as none", () => {
    const raw = { kind: "answer", speech: "The moon is made of cheese.", confidence: 0.9 };
    expect(coerceIntent(raw).kind).toBe("none");
    expect(coerceIntent(raw, true).kind).toBe("answer");
  });

  it("info keeps its topic", () => {
    expect(coerceIntent({ kind: "info", params: { topic: "time" } })).toMatchObject({
      kind: "info",
      params: { topic: "time" },
    });
  });
});
