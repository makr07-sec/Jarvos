import { describe, expect, it } from "vitest";
import { applyParams, decide, matchSkills, parseConfirmation } from "./intent";
import type { Config, Intent, Skill } from "../types";
import { DEFAULT_CONFIG } from "../types";

const skill = (over: Partial<Skill>): Skill => ({
  id: "spotify",
  name: "Spotify",
  description: "Play music",
  aliases: ["music"],
  action_type: "launch_app",
  target: "spotify",
  parameters: [],
  requires_confirmation: false,
  enabled: true,
  ...over,
});

const intent = (over: Partial<Intent>): Intent => ({
  kind: "skill",
  skill_id: "spotify",
  action_type: null,
  target: null,
  params: {},
  confidence: 0.9,
  speech: "Opening Spotify.",
  question: null,
  ...over,
});

const cfg = (over: Partial<Config> = {}): Config => ({ ...DEFAULT_CONFIG, ...over });

describe("decide (spec §8.2 branching)", () => {
  it("high confidence + single match + permitted → execute", () => {
    const d = decide(intent({}), [skill({})], cfg());
    expect(d.type).toBe("execute");
    if (d.type === "execute") {
      expect(d.target).toBe("spotify");
      expect(d.speech).toBe("Opening Spotify.");
    }
  });

  it("low confidence → clarify, never guess (§6.3)", () => {
    const d = decide(intent({ confidence: 0.3 }), [skill({})], cfg());
    expect(d.type).toBe("clarify");
  });

  it("kind note → note decision carrying the text to save", () => {
    const d = decide(
      intent({ kind: "note", skill_id: null, params: { text: " call Anna on Friday " }, speech: "I will remind you at 5." }),
      [],
      cfg(),
    );
    expect(d).toEqual({ type: "note", text: "call Anna on Friday", speech: "Saved to your inbox." });
  });

  it("kind note without text → asks what to remember", () => {
    const d = decide(intent({ kind: "note", skill_id: null, params: {} }), [], cfg());
    expect(d).toEqual({ type: "clarify", question: "What should I remember?" });
  });

  it("kind note with low confidence → clarify, nothing is saved", () => {
    const d = decide(intent({ kind: "note", params: { text: "x" }, confidence: 0.2 }), [], cfg());
    expect(d.type).toBe("clarify");
  });

  it("kind none → error 'I don't know how to do that'", () => {
    const d = decide(intent({ kind: "none" }), [skill({})], cfg());
    expect(d.type).toBe("error");
  });

  it("clarify kind carries the model's question", () => {
    const d = decide(intent({ kind: "clarify", question: "Which playlist?" }), [skill({})], cfg());
    expect(d).toEqual({ type: "clarify", question: "Which playlist?" });
  });

  it("unknown skill id → error", () => {
    const d = decide(intent({ skill_id: "nope" }), [skill({})], cfg());
    expect(d.type).toBe("error");
  });

  it("multiple alias matches → disambiguation question", () => {
    const skills = [
      skill({ id: "a", name: "Focus Playlist", aliases: ["playlist"] }),
      skill({ id: "b", name: "Evening Playlist", aliases: ["playlist"] }),
    ];
    const d = decide(intent({ skill_id: "playlist" }), skills, cfg());
    expect(d.type).toBe("clarify");
    if (d.type === "clarify") {
      expect(d.question).toContain("Focus Playlist");
      expect(d.question).toContain("Evening Playlist");
    }
  });

  it("disabled skills never match", () => {
    const d = decide(intent({}), [skill({ enabled: false })], cfg());
    expect(d.type).toBe("error");
  });

  it("requires_confirmation → confirm with pending action", () => {
    const d = decide(intent({}), [skill({ requires_confirmation: true })], cfg());
    expect(d.type).toBe("confirm");
    if (d.type === "confirm") expect(d.pending.target).toBe("spotify");
  });

  it("registered script runs under registered_only policy", () => {
    const s = skill({ action_type: "run_script", target: "backup.ps1" });
    const d = decide(intent({}), [s], cfg({ script_policy: "registered_only" }));
    expect(d.type).toBe("execute");
  });

  it("script_policy off disables even registered scripts", () => {
    const s = skill({ action_type: "run_script", target: "backup.ps1" });
    const d = decide(intent({}), [s], cfg({ script_policy: "off" }));
    expect(d.type).toBe("error");
  });

  it("missing required parameter → clarify asking for it", () => {
    const s = skill({
      target: "https://search.example/{query}",
      action_type: "open_url",
      parameters: [{ name: "query", type: "string", required: true }],
    });
    const d = decide(intent({}), [s], cfg());
    expect(d.type).toBe("clarify");
    if (d.type === "clarify") expect(d.question).toContain("query");
  });

  it("substitutes extracted params into the target", () => {
    const s = skill({
      target: "https://search.example/{query}",
      action_type: "open_url",
      parameters: [{ name: "query", type: "string", required: true }],
    });
    const d = decide(intent({ params: { query: "tauri" } }), [s], cfg());
    expect(d.type).toBe("execute");
    if (d.type === "execute") expect(d.target).toBe("https://search.example/tauri");
  });
});

describe("decide — adhoc actions vs allowlist (§8.3, §10)", () => {
  const adhoc = intent({ kind: "adhoc", skill_id: null, action_type: "open_url", target: "https://x.dev" });

  it("strict mode rejects unknown targets to Error", () => {
    const d = decide(adhoc, [], cfg({ allowlist_mode: "strict" }));
    expect(d.type).toBe("error");
  });

  it("prompt mode routes unknown targets to Awaiting-confirm", () => {
    const d = decide(adhoc, [], cfg({ allowlist_mode: "prompt" }));
    expect(d.type).toBe("confirm");
  });

  it("free-form scripts never run under registered_only, even in prompt allowlist", () => {
    const script = intent({ kind: "adhoc", skill_id: null, action_type: "run_script", target: "rm -rf /" });
    const d = decide(script, [], cfg({ allowlist_mode: "prompt", script_policy: "registered_only" }));
    expect(d.type).toBe("error");
  });

  it("script_policy prompt confirms unknown scripts first", () => {
    const script = intent({ kind: "adhoc", skill_id: null, action_type: "run_script", target: "echo hi" });
    const d = decide(script, [], cfg({ script_policy: "prompt" }));
    expect(d.type).toBe("confirm");
  });
});

describe("helpers", () => {
  it("matchSkills prefers id, then name, then alias — case-insensitive", () => {
    const skills = [skill({ id: "spotify", name: "Spotify", aliases: ["music"] })];
    expect(matchSkills("SPOTIFY", skills)).toHaveLength(1);
    expect(matchSkills("Music", skills)).toHaveLength(1);
    expect(matchSkills("", skills)).toHaveLength(0);
  });

  it("applyParams leaves unknown placeholders intact", () => {
    expect(applyParams("https://x/{a}/{b}", { a: "1" })).toBe("https://x/1/{b}");
  });

  it("parseConfirmation understands voice yes/no", () => {
    expect(parseConfirmation("Yes, go ahead.")).toBe("yes");
    expect(parseConfirmation("nope")).toBe("no");
    expect(parseConfirmation("never mind")).toBe("no");
    expect(parseConfirmation("what about tuesday")).toBeNull();
  });
});
