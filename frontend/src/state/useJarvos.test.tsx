import { describe, it, expect, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { DEFAULT_CONFIG, type Config } from "../types";

const startMicMonitor = vi.hoisted(() => vi.fn((_device?: string) => Promise.resolve({ level: 0, stop: () => undefined })));
const stored = vi.hoisted(() => ({ hand: (_config: unknown) => {} }));

vi.mock("../audio/mic", async (real) => ({ ...(await real<object>()), startMicMonitor }));
vi.mock("../platform/platform", async (real) => ({
  ...(await real<object>()),
  loadConfig: () => new Promise((resolve) => { stored.hand = resolve; }),
}));

import { useJarvos } from "./useJarvos";

describe("useJarvos at the start", () => {
  it("opens the microphone only once the stored settings are read, and the chosen one", async () => {
    const hook = renderHook(() => useJarvos());
    await act(async () => { await Promise.resolve(); });
    expect(hook.result.current.settingsRead).toBe(false);
    expect(startMicMonitor).not.toHaveBeenCalled();

    const config: Config = { ...DEFAULT_CONFIG, language: "de", mic_device_id: "desk" };
    await act(async () => { stored.hand(config); });
    await waitFor(() => expect(hook.result.current.settingsRead).toBe(true));
    expect(startMicMonitor.mock.calls).toEqual([["desk"]]);
    hook.unmount();
  });
});
