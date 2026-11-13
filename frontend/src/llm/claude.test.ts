import { afterEach, describe, expect, it, vi } from "vitest";
import { CLAUDE_INTENT_SCHEMA, fromClaude, resolveIntentClaude } from "./claude";
import { intentRules } from "./prompt";
import * as platform from "../platform/platform";
import { DEFAULT_CONFIG, type Config } from "../types";

afterEach(() => {
  vi.restoreAllMocks();
});

const cfg = (over: Partial<Config> = {}): Config => ({ ...DEFAULT_CONFIG, ...over });

/** Every object in the schema, with its path, for the shape rules below. */
function objects(node: unknown, path = "$"): [string, Record<string, unknown>][] {
  if (typeof node !== "object" || node === null) return [];
  const o = node as Record<string, unknown>;
  const here: [string, Record<string, unknown>][] = o.type === "object" ? [[path, o]] : [];
  return [
    ...here,
    ...Object.entries(o).flatMap(([k, v]) =>
      Array.isArray(v) ? v.flatMap((x, i) => objects(x, `${path}.${k}[${i}]`)) : objects(v, `${path}.${k}`),
    ),
  ];
}

describe("CLAUDE_INTENT_SCHEMA", () => {
  it("is a closed shape Claude's structured outputs accept", () => {
    const all = objects(CLAUDE_INTENT_SCHEMA);
    expect(all.length).toBeGreaterThan(2);
    for (const [path, o] of all) {
      expect(o.additionalProperties, path).toBe(false);
      expect(Object.keys(o.properties as object).sort(), path).toEqual([...(o.required as string[])].sort());
    }
    const text = JSON.stringify(CLAUDE_INTENT_SCHEMA);
    for (const unsupported of ["minimum", "maximum", "maxItems", "minLength", "maxLength"]) {
      expect(text).not.toContain(unsupported);
    }
  });

  it("offers the answer kind", () => {
    expect(CLAUDE_INTENT_SCHEMA.properties.kind.enum).toContain("answer");
  });
});

describe("fromClaude", () => {
  it("turns name/value lists into params, also inside plan steps", () => {
    const intent = fromClaude({
      kind: "plan",
      skill_id: null,
      action_type: null,
      target: null,
      params: [],
      steps: [
        { skill_id: "web-search", action_type: null, target: null, params: [{ name: "query", value: "fish & chips" }] },
        { skill_id: null, action_type: "launch_app", target: "notepad", params: [] },
      ],
      confidence: 0.9,
      speech: "",
      question: null,
    });
    expect(intent.kind).toBe("plan");
    expect(intent.steps[0].params).toEqual({ query: "fish & chips" });
    expect(intent.steps[1]).toEqual({ skill_id: null, action_type: "launch_app", target: "notepad", params: {} });
  });

  it("reads an info topic and drops nameless entries", () => {
    const intent = fromClaude({
      kind: "info",
      params: [{ name: "topic", value: "time" }, { name: "", value: "x" }, "junk", null],
      steps: [],
      confidence: 1,
      speech: "",
      question: null,
    });
    expect(intent.params).toEqual({ topic: "time" });
  });

  it("keeps an answer's speech and treats junk as none", () => {
    const answer = fromClaude({ kind: "answer", params: [], steps: [], confidence: 0.9, speech: "About 384,000 km." });
    expect(answer).toMatchObject({ kind: "answer", speech: "About 384,000 km." });
    expect(fromClaude("nope").kind).toBe("none");
    expect(fromClaude([1, 2]).kind).toBe("none");
  });
});

describe("resolveIntentClaude", () => {
  const reply = JSON.stringify({
    kind: "answer",
    skill_id: null,
    action_type: null,
    target: null,
    params: [],
    steps: [],
    confidence: 0.9,
    speech: "Paris.",
    question: null,
  });

  it("sends the cached rules, the clock apart, and the clarify round", async () => {
    const call = vi.spyOn(platform, "claudeIntent").mockResolvedValue(reply);
    const now = new Date(2026, 10, 12, 14, 5);
    const intent = await resolveIntentClaude(
      "VS Code",
      [],
      cfg(),
      { original: "open the editor", question: "Which one?" },
      now,
    );
    expect(intent).toMatchObject({ kind: "answer", speech: "Paris." });
    const request = call.mock.calls[0][0];
    expect(request.system).toBe(intentRules([], "claude"));
    // ICU versions differ on the comma after the weekday.
    expect(request.context).toMatch(
      /^The local date and time now: Thursday,? 12 November 2026, 14:05\.\nThe user spoke English\. /,
    );
    expect(request.messages).toEqual([
      { role: "user", content: "open the editor" },
      { role: "assistant", content: "Which one?" },
      { role: "user", content: "VS Code" },
    ]);
    expect(request.schema).toBe(CLAUDE_INTENT_SCHEMA);
    expect(request.via).toBe("api_key");
  });

  it("uses Claude Code only while the developer options are on", async () => {
    const call = vi.spyOn(platform, "claudeIntent").mockResolvedValue(reply);
    await resolveIntentClaude("hi", [], cfg({ claude_via: "claude_code", dev_options: false }));
    await resolveIntentClaude("hi", [], cfg({ claude_via: "claude_code", dev_options: true }));
    expect(call.mock.calls.map((c) => c[0].via)).toEqual(["api_key", "claude_code"]);
  });

  it("refuses text that isn't JSON", async () => {
    vi.spyOn(platform, "claudeIntent").mockResolvedValue("Sure! Opening it.");
    await expect(resolveIntentClaude("hi", [], cfg())).rejects.toThrow("structured output");
  });
});

describe("intentRules", () => {
  it("only Claude is told it may answer questions", () => {
    expect(intentRules([], "claude")).toContain('kind="answer"');
    expect(intentRules([], "local")).not.toContain('kind="answer"');
    expect(intentRules([], "claude")).toContain('{"name", "value"}');
  });
});

describe("intentRules for the notes search", () => {
  it("both models can look a topic up in the user's notes", () => {
    for (const flavour of ["local", "claude"] as const) {
      expect(intentRules([], flavour)).toContain('kind="recall"');
    }
    expect(intentRules([], "claude")).toContain('kind="recall" use "text"');
    expect(CLAUDE_INTENT_SCHEMA.properties.kind.enum).toContain("recall");
  });
});

describe("intentRules with a custom connection", () => {
  it("adds the connection's rules only when one is set up", () => {
    expect(intentRules([], "local")).not.toContain('kind="connector"');
    const rules = intentRules([], "local", "the company");
    expect(rules).toContain('they call "the company"');
    expect(rules).toContain('params.action="decide"');
    expect(CLAUDE_INTENT_SCHEMA.properties.kind.enum).toContain("connector");
  });
});
