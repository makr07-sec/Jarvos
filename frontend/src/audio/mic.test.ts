import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { microphoneError, openMicrophone, startMicMonitor } from "./mic";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

const getUserMedia = vi.fn();
const query = vi.fn();

beforeEach(() => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  vi.stubGlobal("navigator", { ...navigator, language: "en", mediaDevices: { getUserMedia }, permissions: { query } });
  getUserMedia.mockResolvedValue("stream");
  query.mockResolvedValue({ state: "prompt" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("openMicrophone", () => {
  it("asks in JarvOS's own name before the web view could", async () => {
    invoke.mockResolvedValue(true);
    await expect(openMicrophone(true)).resolves.toBe("stream");
    expect(invoke).toHaveBeenCalledWith("microphone_allow", { again: false });
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
  });

  it("doesn't ask again once it is allowed", async () => {
    query.mockResolvedValue({ state: "granted" });
    await openMicrophone(true);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("asks when the web view can't tell", async () => {
    query.mockRejectedValue(new TypeError("unknown permission"));
    invoke.mockResolvedValue(true);
    await openMicrophone(true);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("leaves the microphone alone after a no and says how to change it", async () => {
    invoke.mockResolvedValue(false);
    await expect(startMicMonitor()).rejects.toThrow("click “Test mic”");
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("asks once more when the user clicks a microphone button", async () => {
    invoke.mockResolvedValue(false);
    await expect(startMicMonitor("usb", true)).rejects.toThrow();
    expect(invoke).toHaveBeenCalledWith("microphone_allow", { again: true });
  });
});

describe("microphoneError", () => {
  it("tells a block by the system from a missing microphone", () => {
    expect(microphoneError(new DOMException("", "NotAllowedError")).message).toContain("system privacy settings");
    expect(microphoneError(new DOMException("", "NotFoundError")).message).toContain("No microphone found");
  });
});
