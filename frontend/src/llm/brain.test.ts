import { afterEach, describe, expect, it, vi } from "vitest";
import { needsClaude, resolveCommand } from "./brain";
import * as ollama from "./ollama";
import * as claude from "./claude";
import { DEFAULT_CONFIG, type Config, type Intent } from "../types";

afterEach(() => {
  vi.restoreAllMocks();
});

const cfg = (over: Partial<Config> = {}): Config => ({ ...DEFAULT_CONFIG, model_id: "llama3", ...over });

const intent = (over: Partial<Intent> = {}): Intent => ({
  kind: "skill",
  skill_id: "notepad",
  action_type: null,
  target: null,
  params: {},
  steps: [],
  confidence: 0.9,
  speech: "",
  question: null,
  ...over,
});

function mocks(local: Intent | Error, remote: Intent | Error) {
  const l = vi.spyOn(ollama, "resolveIntent");
  if (local instanceof Error) l.mockRejectedValue(local);
  else l.mockResolvedValue(local);
  const c = vi.spyOn(claude, "resolveIntentClaude");
  if (remote instanceof Error) c.mockRejectedValue(remote);
  else c.mockResolvedValue(remote);
  return { local: l, claude: c };
}

describe("needsClaude", () => {
  it("is true for no match, a question back or low confidence", () => {
    expect(needsClaude(intent())).toBe(false);
    expect(needsClaude(intent({ kind: "none" }))).toBe(true);
    expect(needsClaude(intent({ kind: "clarify" }))).toBe(true);
    expect(needsClaude(intent({ confidence: 0.3 }))).toBe(true);
  });
});

describe("resolveCommand", () => {
  const answer = intent({ kind: "answer", skill_id: null, speech: "Paris." });

  it("off: only the local model, Claude is never asked", async () => {
    const m = mocks(intent({ kind: "none" }), answer);
    expect((await resolveCommand("hi", [], cfg())).kind).toBe("none");
    expect(m.claude).not.toHaveBeenCalled();
  });

  it("always: only Claude, and the hook fires first", async () => {
    const m = mocks(intent(), answer);
    const onClaude = vi.fn();
    expect(await resolveCommand("capital of France?", [], cfg({ claude_mode: "always" }), undefined, { onClaude })).toBe(
      answer,
    );
    expect(m.local).not.toHaveBeenCalled();
    expect(onClaude).toHaveBeenCalledOnce();
  });

  it("fallback: a confident local match stays local", async () => {
    const local = intent();
    const m = mocks(local, answer);
    expect(await resolveCommand("open notepad", [], cfg({ claude_mode: "fallback" }))).toBe(local);
    expect(m.claude).not.toHaveBeenCalled();
  });

  it("fallback: no local match or an unreachable local model goes to Claude", async () => {
    mocks(intent({ kind: "none" }), answer);
    expect(await resolveCommand("capital of France?", [], cfg({ claude_mode: "fallback" }))).toBe(answer);
    vi.restoreAllMocks();
    mocks(new Error("Ollama unreachable"), answer);
    expect(await resolveCommand("capital of France?", [], cfg({ claude_mode: "fallback" }))).toBe(answer);
  });

  it("fallback: when neither answers, the local model's reason is the one shown", async () => {
    mocks(new Error("No local model selected — pick one in Settings → Model."), new Error("No Anthropic API key is set."));
    await expect(resolveCommand("open notepad", [], cfg({ claude_mode: "fallback" }))).rejects.toThrow(
      "No local model selected",
    );
  });

  it("fallback: when Claude fails, a local question back still helps; a plain no-match shows why", async () => {
    const clarify = intent({ kind: "clarify", question: "Which editor?" });
    mocks(clarify, new Error("No Anthropic API key is set."));
    expect(await resolveCommand("open the editor", [], cfg({ claude_mode: "fallback" }))).toBe(clarify);
    vi.restoreAllMocks();
    mocks(intent({ kind: "none" }), new Error("No Anthropic API key is set."));
    await expect(resolveCommand("capital of France?", [], cfg({ claude_mode: "fallback" }))).rejects.toThrow(
      "No Anthropic API key",
    );
  });
});
