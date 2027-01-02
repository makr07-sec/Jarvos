import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Settings from "./Settings";
import {
  autostartStatus,
  claudeStatus,
  dispatchAction,
  inboxClearKey,
  inboxHasKey,
  normalizeConfig,
  ollamaListModels,
  ollamaPull,
  setAutostart,
  isStorePackage,
} from "../platform/platform";

vi.mock("../platform/platform", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../platform/platform")>();
  return {
    ...actual,
    ollamaListModels: vi.fn().mockResolvedValue(["llama3"]),
    inboxHasKey: vi.fn(actual.inboxHasKey),
    inboxClearKey: vi.fn(actual.inboxClearKey),
    claudeStatus: vi.fn(actual.claudeStatus),
    autostartStatus: vi.fn(actual.autostartStatus),
    setAutostart: vi.fn(actual.setAutostart),
    isStorePackage: vi.fn(actual.isStorePackage),
    ollamaPull: vi.fn(actual.ollamaPull),
    dispatchAction: vi.fn(actual.dispatchAction),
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

  it("downloads the recommended model from the first step and picks it", async () => {
    vi.mocked(ollamaListModels).mockResolvedValueOnce([]).mockResolvedValueOnce(["llama3.2:latest"]);
    vi.mocked(ollamaPull).mockImplementationOnce(async (_model, onProgress) => {
      onProgress({ status: "pulling 6a07", completed: 7e8, total: 2e9 });
      await new Promise((r) => setTimeout(r, 0));
    });
    render(<Settings />);
    fireEvent.click(await screen.findByRole("button", { name: "Download Llama 3.2 (about 2 GB)" }));
    expect(ollamaPull).toHaveBeenCalledWith("llama3.2", expect.any(Function));
    expect(await screen.findByLabelText("Onboarding model")).toBeDefined();
    await waitFor(() =>
      expect(JSON.parse(window.localStorage.getItem("jarvos.config") ?? "{}").model_id).toBe("llama3.2:latest"),
    );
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

  it("offers starting at sign-in only where Windows reports it, and shows what Windows says", async () => {
    render(<Settings />);
    await screen.findByLabelText("Rewrite-selection hotkey");
    expect(screen.queryByLabelText("Start JarvOS when I sign in to Windows")).toBeNull();
    cleanup();

    vi.mocked(autostartStatus).mockResolvedValueOnce(true);
    vi.mocked(setAutostart).mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("Couldn't change it."));
    render(<Settings />);
    const box = (await screen.findByLabelText("Start JarvOS when I sign in to Windows")) as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(screen.getByText(/without opening a window/)).toBeDefined();
    fireEvent.click(box);
    await waitFor(() => expect(box.checked).toBe(false));
    expect(setAutostart).toHaveBeenLastCalledWith(false);
    fireEvent.click(box);
    expect(await screen.findByText("Couldn't change it.")).toBeDefined();
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(false);
    expect(window.localStorage.getItem("jarvos.config") ?? "").not.toContain("autostart");

    // Switched on again in Task Manager while Settings was open: read again on focus.
    vi.mocked(autostartStatus).mockResolvedValueOnce(true);
    fireEvent.focus(window);
    await waitFor(() => expect(box.checked).toBe(true));
  });

  it("a Microsoft Store copy shows no update check, the browser preview does", async () => {
    vi.mocked(isStorePackage).mockResolvedValueOnce(true);
    const { unmount } = render(<Settings />);
    expect(await screen.findByText("Updates come through the Microsoft Store.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Check for updates" })).toBeNull();
    unmount();
    render(<Settings />);
    expect(await screen.findByRole("button", { name: "Check for updates" })).toBeDefined();
    expect(screen.queryByText("Updates come through the Microsoft Store.")).toBeNull();
  });

  it("Reset to defaults switches starting at sign-in off", async () => {
    vi.mocked(autostartStatus).mockResolvedValueOnce(true);
    vi.mocked(setAutostart).mockResolvedValueOnce(false);
    render(<Settings />);
    const box = (await screen.findByLabelText("Start JarvOS when I sign in to Windows")) as HTMLInputElement;
    await waitFor(() => expect(box.checked).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Reset to defaults" }));
    expect(screen.getByText(/JarvOS no longer starts\s+when you sign in/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Confirm reset" }));
    await waitFor(() => expect(box.checked).toBe(false));
    expect(setAutostart).toHaveBeenLastCalledWith(false);
  });
});

describe("Settings — Claude and developer options", () => {
  const stored = () => JSON.parse(window.localStorage.getItem("jarvos.config") ?? "{}") as Record<string, unknown>;
  const open = async (config: Record<string, unknown> = {}) => {
    window.localStorage.setItem("jarvos.config", JSON.stringify({ onboarding_completed: true, ...config }));
    render(<Settings />);
    return screen.findByLabelText("Use Claude");
  };

  it("starts off; switching it on without a key says requests will fail", async () => {
    const mode = await open();
    expect((mode as HTMLSelectElement).value).toBe("off");
    expect(screen.getByText("No Anthropic key saved yet.")).toBeDefined();
    fireEvent.change(mode, { target: { value: "fallback" } });
    await screen.findByText(/no Anthropic key is saved yet/);
    expect(stored().claude_mode).toBe("fallback");
    expect(screen.queryByLabelText("Connect through")).toBeNull();
  });

  it("seven taps on the version show the developer options; Claude Code stays locked without the owner code", async () => {
    await open();
    const version = screen.getByRole("button", { name: /^JarvOS v/ });
    for (let i = 0; i < 6; i++) fireEvent.click(version);
    expect(screen.queryByRole("group", { name: "Developer options" })).toBeNull();
    fireEvent.click(version);
    expect(await screen.findByRole("group", { name: "Developer options" })).toBeDefined();
    expect(screen.getByText("Developer options are on. They are at the bottom of this page.")).toBeDefined();
    expect(screen.getByText("Locked.")).toBeDefined();
    expect(stored().dev_options).toBe(true);
    const via = screen.getByLabelText("Connect through");
    const claudeCode = within(via).getByRole("option", { name: /Claude Code on this computer/ });
    expect(claudeCode).toHaveProperty("disabled", true);
    expect(screen.getByText(/needs the owner code/)).toBeDefined();
  });

  it("with the owner code set, Claude Code replaces the API key field", async () => {
    vi.mocked(claudeStatus).mockResolvedValueOnce({ key_set: false, owner: true });
    await open({ dev_options: true });
    const via = await screen.findByLabelText("Connect through");
    await waitFor(() =>
      expect(within(via).getByRole("option", { name: /Claude Code on this computer/ })).toHaveProperty("disabled", false),
    );
    fireEvent.change(via, { target: { value: "claude_code" } });
    await screen.findByText(/signed in to your own Claude account/);
    expect(screen.queryByLabelText("Anthropic API key")).toBeNull();
    expect(stored().claude_via).toBe("claude_code");
  });

  it("hiding the developer options goes back to the API key", async () => {
    await open({ dev_options: true, claude_via: "claude_code" });
    fireEvent.click(await screen.findByRole("button", { name: "Hide developer options" }));
    await waitFor(() => expect(stored().dev_options).toBe(false));
    expect(stored().claude_via).toBe("api_key");
    expect(screen.queryByRole("group", { name: "Developer options" })).toBeNull();
  });

  it("the custom connection lives in the developer options and keeps its key out of the config", async () => {
    await open({ dev_options: true });
    expect(await screen.findByText("No connection saved.")).toBeDefined();
    const save = screen.getByRole("button", { name: "Save connection" });
    expect(save).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Name you say"), { target: { value: "the company" } });
    fireEvent.change(screen.getByLabelText("Address"), { target: { value: "https://example.org" } });
    fireEvent.change(screen.getByLabelText("Key"), { target: { value: "jv_secret_123456" } });
    fireEvent.click(save);
    await screen.findByText(/needs the JarvOS desktop app/);
    expect(window.localStorage.getItem("jarvos.config") ?? "").not.toContain("jv_secret");
    expect(stored().connector_name ?? "").toBe("");
  });

  it("an unknown Claude setting in a file reads as off", () => {
    const c = normalizeConfig({ claude_mode: "yes", claude_via: "other", dev_options: "true" });
    expect([c.claude_mode, c.claude_via, c.dev_options]).toEqual(["off", "api_key", false]);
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

  it("adds a shipped skill pack once, then shows it as added", async () => {
    await openSettings([oldSkill]);
    fireEvent.click(await screen.findByRole("button", { name: "Add Music" }));
    await waitFor(() => expect(storedSkills().map((s) => s.id)).toEqual(["notepad", "spotify", "youtube-music"]));
    expect(await screen.findByText("Added 2 skills from Music.")).toBeDefined();
    expect((screen.getByRole("button", { name: "Music added" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("previews an imported skill pack and adds it asking first, with its script switched off", async () => {
    await openSettings([oldSkill]);
    const pack = {
      format: "jarvos-skill-pack",
      version: 1,
      name: "Team skills",
      skills: [
        { ...oldSkill, id: "deploy", name: "Deploy", action_type: "run_script", target: "deploy.ps1" },
        { ...oldSkill, id: "n2", name: "notepad" },
      ],
    };
    const input = screen.getByLabelText("Import JarvOS skill pack file");
    fireEvent.change(input, { target: { files: [new File([JSON.stringify(pack)], "team.json")] } });
    const preview = await screen.findByRole("group", { name: "Skill pack to import" });
    expect(
      within(preview).getByText(
        /“Team skills” adds 1 skill\. They ask before they run; 1 that opens an app or runs a script arrives switched off\./,
      ),
    ).toBeDefined();
    expect(within(preview).getByText("deploy.ps1")).toBeDefined();
    expect(within(preview).getByText(/Left out: notepad/)).toBeDefined();
    fireEvent.click(within(preview).getByRole("button", { name: "Add 1 skill" }));
    await waitFor(() => expect(storedSkills().map((s) => s.id)).toEqual(["notepad", "deploy"]));
    expect(storedSkills()[1]).toMatchObject({ requires_confirmation: true, enabled: false });
    expect(screen.queryByRole("group", { name: "Skill pack to import" })).toBeNull();
    expect(await screen.findByText("Added 1 skill from “Team skills”. Left out: notepad (“notepad” conflicts with the existing skill “Notepad”).")).toBeDefined();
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

describe("Settings — World Monitor", () => {
  const openSection = async (language: string) => {
    vi.mocked(dispatchAction).mockClear();
    window.localStorage.setItem("jarvos.config", JSON.stringify({ onboarding_completed: true, language }));
    render(<Settings />);
    await screen.findByRole("heading", { level: 1, name: language === "de" ? "JarvOS-Einstellungen" : /JarvOS Settings/ });
    return within(screen.getByRole("group", { name: "World Monitor" }));
  };

  it("opens the website only on a click", async () => {
    const section = await openSection("en");
    expect(
      section.getByText(
        "Third-party service, opens in your browser. Free for personal use only. Its privacy rules apply.",
      ),
    ).toBeDefined();
    const button = section.getByRole("button", { name: "Open World Monitor" });
    expect(dispatchAction).not.toHaveBeenCalled();
    vi.mocked(dispatchAction).mockResolvedValueOnce({ ok: true });
    fireEvent.click(button);
    await waitFor(() => expect(dispatchAction).toHaveBeenCalledTimes(1));
    expect(dispatchAction).toHaveBeenCalledWith("open_url", "https://www.worldmonitor.app/");
    expect(section.queryByText("Couldn't open World Monitor.")).toBeNull();
  });

  it("shows the button, the note and a failure in German", async () => {
    const section = await openSection("de");
    expect(
      section.getByText(
        "Externer Dienst eines Drittanbieters, öffnet im Browser. Kostenlos nur für die private Nutzung. Es gelten dessen Datenschutzregeln.",
      ),
    ).toBeDefined();
    vi.mocked(dispatchAction).mockResolvedValueOnce({ ok: false });
    fireEvent.click(section.getByRole("button", { name: "World Monitor öffnen" }));
    const error = await section.findByText("World Monitor liess sich nicht öffnen.");
    expect(error.className).toBe("settings-error");
  });

  it("shows the reason when the website could not be opened", async () => {
    const section = await openSection("en");
    vi.mocked(dispatchAction).mockResolvedValueOnce({ ok: false, error: "no browser found" });
    fireEvent.click(section.getByRole("button", { name: "Open World Monitor" }));
    const error = await section.findByText("no browser found");
    expect(error.className).toBe("settings-error");
  });
});

describe("Settings — language of the window", () => {
  it("shows Settings and the first-start guide in German when the language is Deutsch", async () => {
    vi.mocked(ollamaListModels).mockResolvedValueOnce([]);
    window.localStorage.setItem("jarvos.config", JSON.stringify({ language: "de" }));
    render(<Settings />);
    expect(await screen.findByRole("heading", { level: 1, name: "JarvOS-Einstellungen" })).toBeDefined();
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Los geht's (1 von 3)")).toBeDefined();
    expect(await within(dialog).findByRole("button", { name: "Llama 3.2 laden (etwa 2 GB)" })).toBeDefined();
  });

  it("switches to German as soon as Deutsch is picked", async () => {
    window.localStorage.setItem("jarvos.config", JSON.stringify({ onboarding_completed: true }));
    render(<Settings />);
    await screen.findByRole("heading", { level: 1, name: /JarvOS Settings/ });
    fireEvent.change(screen.getByLabelText("Language"), { target: { value: "de" } });
    expect(await screen.findByRole("heading", { level: 1, name: "JarvOS-Einstellungen" })).toBeDefined();
    expect(screen.getByText("Aktivierung")).toBeDefined();
    expect(screen.getByLabelText("Sprache")).toBeDefined();
    expect(screen.getByRole("button", { name: "Skill hinzufügen" })).toBeDefined();
  });
});
