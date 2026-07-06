import { afterEach, describe, expect, it, vi } from "vitest";
import { executeAction } from "./dispatch";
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
