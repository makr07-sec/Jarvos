import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Settings from "./Settings";
import { inboxClearKey, inboxHasKey } from "../platform/platform";

vi.mock("../platform/platform", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../platform/platform")>();
  return {
    ...actual,
    ollamaListModels: vi.fn().mockResolvedValue(["llama3"]),
    inboxHasKey: vi.fn(actual.inboxHasKey),
    inboxClearKey: vi.fn(actual.inboxClearKey),
  };
});

class FakeAnalyser {
  fftSize = 512;
  smoothingTimeConstant = 0.6;
  connect() {}
  getByteTimeDomainData() {}
}

class FakeAudioContext {
  createMediaStreamSource() {
    return { connect() {} };
  }
  createAnalyser() {
    return new FakeAnalyser();
  }
  close() {
    return Promise.resolve();
  }
}

beforeEach(() => {
  window.localStorage.clear();
  (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }),
      enumerateDevices: vi.fn().mockResolvedValue([]),
    },
  });
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("Settings — first-run onboarding", () => {
  it("shows the 3-step onboarding modal on first launch, with no dismissible checklist", async () => {
    render(<Settings />);
    expect(await screen.findByRole("dialog")).toBeDefined();
    expect(screen.getByText("Get started (1 of 3)")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Got it, don't show this again" })).toBeNull();
  });

  it("does not show the modal once onboarding_completed is already true", async () => {
    window.localStorage.setItem("jarvos.config", JSON.stringify({ onboarding_completed: true }));
    render(<Settings />);
    await screen.findByRole("heading", { level: 1, name: /JarvOS Settings/ });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("gates completion on all 3 steps and persists onboarding_completed only once all are done", async () => {
    // Start with no skills so the starter-skill step isn't already satisfied by the seeded defaults.
    window.localStorage.setItem("jarvos.skills", JSON.stringify([]));
    render(<Settings />);

    const dialog = await screen.findByRole("dialog");
    const modelSelect = await screen.findByLabelText("Onboarding model");
    await waitFor(() => expect(within(dialog).getByRole("option", { name: "llama3" })).toBeDefined());
    fireEvent.change(modelSelect, { target: { value: "llama3" } });

    // Finish isn't reachable/enabled yet — still on step 1.
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("Get started (2 of 3)")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Test microphone" }));
    await screen.findByRole("button", { name: "Microphone verified" });

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("Get started (3 of 3)")).toBeDefined();

    const finishBefore = screen.getByRole("button", { name: "Finish" });
    expect(finishBefore).toHaveProperty("disabled", true);

    fireEvent.click(screen.getByRole("button", { name: "Enable a starter skill" }));
    await screen.findByRole("button", { name: "Starter skill enabled" });

    const finish = screen.getByRole("button", { name: "Finish" });
    expect(finish).toHaveProperty("disabled", false);
    fireEvent.click(finish);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem("jarvos.config") ?? "{}");
      expect(saved.onboarding_completed).toBe(true);
    });
  });

  it("supports Back navigation without losing already-completed step state", async () => {
    render(<Settings />);
    const dialog = await screen.findByRole("dialog");
    const modelSelect = await screen.findByLabelText("Onboarding model");
    await waitFor(() => expect(within(dialog).getByRole("option", { name: "llama3" })).toBeDefined());
    fireEvent.change(modelSelect, { target: { value: "llama3" } });

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("Get started (2 of 3)")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByText("Get started (1 of 3)")).toBeDefined();
    expect(screen.getByText(/✓ Pick a model/)).toBeDefined();
  });
});

describe("Settings — rewrite hotkey and SignalForge inbox", () => {
  beforeEach(() => {
    window.localStorage.setItem("jarvos.config", JSON.stringify({ onboarding_completed: true }));
  });

  it("starts with the rewrite hotkey off and no inbox key", async () => {
    render(<Settings />);
    const field = await screen.findByLabelText("Rewrite-selection hotkey");
    expect((field as HTMLInputElement).value).toBe("off");
    expect(screen.getByRole("button", { name: "Turn off" })).toHaveProperty("disabled", true);
    expect(screen.getByText("No key saved yet.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Save key" })).toHaveProperty("disabled", true);
  });

  it("removes a saved API key on Reset to defaults", async () => {
    vi.mocked(inboxHasKey).mockResolvedValueOnce(true);
    render(<Settings />);
    await screen.findByText("A key is saved.");
    fireEvent.click(screen.getByRole("button", { name: "Reset to defaults" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm reset" }));
    await screen.findByText("API key removed.");
    expect(inboxClearKey).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Remove key" })).toHaveProperty("disabled", true);
  });

  it("keeps the API key out of the saved config and explains when the desktop app is needed", async () => {
    render(<Settings />);
    const input = await screen.findByLabelText("SignalForge API key");
    fireEvent.change(input, { target: { value: "sf_live_secret123" } });
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    await screen.findByText(/needs the JarvOS desktop app/);
    expect(window.localStorage.getItem("jarvos.config") ?? "").not.toContain("sf_live_");
  });
});
