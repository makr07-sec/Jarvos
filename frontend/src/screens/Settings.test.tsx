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

describe("Settings — skills: autonomy and ready-made skills", () => {
  const storedSkills = () => JSON.parse(window.localStorage.getItem("jarvos.skills") ?? "[]") as Array<Record<string, unknown>>;
  const openSettings = async (skills: unknown[]) => {
    window.localStorage.setItem("jarvos.config", JSON.stringify({ onboarding_completed: true }));
    window.localStorage.setItem("jarvos.skills", JSON.stringify(skills));
    render(<Settings />);
    await screen.findByRole("heading", { level: 1, name: /JarvOS Settings/ });
  };
  const oldSkill = {
    id: "notepad",
    name: "Notepad",
    description: "",
    aliases: [],
    action_type: "launch_app",
    target: "notepad",
    parameters: [],
    requires_confirmation: false,
    enabled: true,
  };

  it("offers the ready-made skills to an older install and adds them", async () => {
    await openSettings([oldSkill]);
    fireEvent.click(await screen.findByRole("button", { name: "Add ready-made skills" }));
    await waitFor(() =>
      expect(storedSkills().map((s) => s.id)).toEqual(["notepad", "web-search", "map", "youtube", "search-clipboard"]),
    );
    expect(screen.queryByRole("button", { name: "Add ready-made skills" })).toBeNull();
  });

  it("doesn't nag once one ready-made skill is there (the others were removed on purpose)", async () => {
    await openSettings([oldSkill, { ...oldSkill, id: "map", name: "Map", aliases: [] }]);
    await screen.findByText("Notepad");
    expect(screen.queryByRole("button", { name: "Add ready-made skills" })).toBeNull();
  });

  it("skips a ready-made skill whose name the user already uses", async () => {
    await openSettings([{ ...oldSkill, id: "my-map", name: "Map", aliases: [] }]);
    expect(await screen.findByText("Ready-made: Web search, YouTube, Search clipboard.")).toBeDefined();
  });

  it("saves the chosen autonomy level as requires_confirmation + quiet", async () => {
    await openSettings([oldSkill]);
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("When asked"), { target: { value: "quiet" } });
    fireEvent.click(screen.getByRole("button", { name: "Save skill" }));
    await waitFor(() => expect(storedSkills()[0]).toMatchObject({ requires_confirmation: false, quiet: true }));
    expect(await screen.findByText("quiet")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect((screen.getByLabelText("When asked") as HTMLSelectElement).value).toBe("quiet");
    fireEvent.change(screen.getByLabelText("When asked"), { target: { value: "ask" } });
    fireEvent.click(screen.getByRole("button", { name: "Save skill" }));
    await waitFor(() => expect(storedSkills()[0]).toMatchObject({ requires_confirmation: true, quiet: false }));
    expect(await screen.findByText("asks first")).toBeDefined();
  });

  it("rejects {clipboard} outside a URL and a parameter named like a built-in", async () => {
    await openSettings([]);
    fireEvent.click(screen.getByRole("button", { name: "Add skill" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Paste app" } });
    fireEvent.change(screen.getByLabelText("Target"), { target: { value: "notepad {clipboard}" } });
    fireEvent.click(screen.getByRole("button", { name: "Save skill" }));
    expect(await screen.findByText("{clipboard} only works in an open_url target.")).toBeDefined();

    fireEvent.change(screen.getByLabelText("Target"), { target: { value: "notepad {date}" } });
    fireEvent.change(screen.getByLabelText(/^Parameters/), { target: { value: "date,string,optional" } });
    fireEvent.click(screen.getByRole("button", { name: "Save skill" }));
    expect(await screen.findByText(/"date" is filled in by JarvOS itself/)).toBeDefined();
    expect(storedSkills()).toEqual([]);
  });
});
