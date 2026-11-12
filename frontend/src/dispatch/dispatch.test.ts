import { afterEach, describe, expect, it, vi } from "vitest";
import { CLIPBOARD_MAX_CHARS, executeAction, executeStep, resolveTarget } from "./dispatch";
import type { PendingAction, Skill } from "../types";
import * as platform from "../platform/platform";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("executeAction (§8.3 dispatch rules)", () => {
  it("passes through a successful dispatch", async () => {
    vi.spyOn(platform, "dispatchAction").mockResolvedValue({ ok: true });
    const r = await executeAction("launch_app", "notepad");
    expect(r.ok).toBe(true);
  });

  it("surfaces adapter failures with a reason, never a silent no-op", async () => {
    vi.spyOn(platform, "dispatchAction").mockResolvedValue({ ok: false, error: "not found" });
    const r = await executeAction("launch_app", "ghost");
    expect(r).toEqual({ ok: false, error: "not found" });
  });

  it("every action has a timeout → Error with reason", async () => {
    vi.spyOn(platform, "dispatchAction").mockReturnValue(new Promise(() => {}));
    const r = await executeAction("run_script", "hang", 30);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/timed out/);
  });
});

describe("resolveTarget / executeStep (built-in placeholders)", () => {
  const skill = (target: string, action_type: Skill["action_type"] = "open_url"): Skill => ({
    id: "s",
    name: "S",
    description: "",
    aliases: [],
    action_type,
    target,
    parameters: [],
    requires_confirmation: false,
    quiet: false,
    enabled: true,
  });
  const step = (s: Skill, values: Record<string, string> = {}): PendingAction => ({
    action_type: s.action_type,
    template: s.target,
    values,
    target: s.target,
    skill: s,
  });

  it("fills {clipboard} percent-encoded, in the same pass as the parameters", async () => {
    vi.spyOn(platform, "readClipboardText").mockResolvedValue("  a&b {q} ");
    const r = await resolveTarget(step(skill("https://x/?c={clipboard}&q={q}"), { q: "z" }));
    // The clipboard text "{q}" stays text: it is never filled as a placeholder.
    expect(r).toEqual({ target: "https://x/?c=a%26b%20%7Bq%7D&q=z" });
  });

  it("does not touch the clipboard when the skill doesn't use it", async () => {
    const read = vi.spyOn(platform, "readClipboardText");
    expect(await resolveTarget(step(skill("https://x/")))).toEqual({ target: "https://x/" });
    expect(read).not.toHaveBeenCalled();
  });

  it("fills {date} from the local clock", async () => {
    const r = await resolveTarget(step(skill("journal.ps1 {date}", "run_script")), new Date(2026, 10, 2));
    expect(r).toEqual({ target: "journal.ps1 2026-11-02" });
  });

  it("a skill that declares its own date parameter keeps the spoken value", async () => {
    const s = { ...skill("https://cal.example/{date}"), parameters: [{ name: "date", type: "string" as const, required: true }] };
    // As decide() hands it over: the declared value already filled in.
    const pending = { ...step(s, { date: "2026-12-24" }), target: "https://cal.example/2026-12-24" };
    const r = await resolveTarget(pending, new Date(2026, 10, 2));
    expect(r).toEqual({ target: "https://cal.example/2026-12-24" });
  });

  it("refuses {clipboard} outside a web address (hand-edited skill file)", async () => {
    const read = vi.spyOn(platform, "readClipboardText");
    const r = await resolveTarget(step(skill("notepad {clipboard}", "launch_app")));
    expect(r).toEqual({ error: "The clipboard can only go into a web address." });
    expect(read).not.toHaveBeenCalled();
  });

  it("an empty, unreadable or huge clipboard is an error, not an empty search", async () => {
    const s = step(skill("https://x/?q={clipboard}"));
    vi.spyOn(platform, "readClipboardText").mockResolvedValueOnce("   ");
    expect(await resolveTarget(s)).toEqual({ error: "The clipboard is empty." });
    vi.spyOn(platform, "readClipboardText").mockRejectedValueOnce(new Error("denied"));
    expect(await resolveTarget(s)).toEqual({ error: "I couldn't read the clipboard." });
    vi.spyOn(platform, "readClipboardText").mockResolvedValueOnce("x".repeat(CLIPBOARD_MAX_CHARS + 1));
    expect(await resolveTarget(s)).toEqual({ error: "The text on the clipboard is too long." });
  });

  it("an unregistered action is dispatched exactly as approved", async () => {
    const dispatch = vi.spyOn(platform, "dispatchAction").mockResolvedValue({ ok: true });
    const adhoc: PendingAction = {
      action_type: "open_url",
      template: "https://y/?q={clipboard}",
      values: {},
      target: "https://y/?q={clipboard}",
      skill: null,
    };
    await executeStep(adhoc);
    expect(dispatch).toHaveBeenCalledWith("open_url", "https://y/?q={clipboard}", undefined);
  });

  it("executeStep stops before dispatch when a built-in fails", async () => {
    const dispatch = vi.spyOn(platform, "dispatchAction");
    vi.spyOn(platform, "readClipboardText").mockResolvedValue("");
    const r = await executeStep(step(skill("https://x/?q={clipboard}")));
    expect(r).toEqual({ ok: false, error: "The clipboard is empty." });
    expect(dispatch).not.toHaveBeenCalled();
  });
});
