import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const clickAt = vi.fn();
const openSettingsWindow = vi.fn(() => Promise.resolve());
const answerQuestion = vi.fn();
const setTrayLanguage = vi.fn((_lang: string) => Promise.resolve());
const view = vi.hoisted(() => ({ question: null as null | { id: number; en: string; de: string; detail: string }, language: "en", settingsRead: true }));

vi.mock("../state/useJarvos", () => ({
  useJarvos: () => ({
    orb: "idle",
    caption: "",
    echo: "",
    hintVisible: true,
    micUnavailable: null,
    awaitingTyped: false,
    typedFallback: false,
    question: view.question,
    answerQuestion,
    settingsRead: view.settingsRead,
    config: { language: view.language, onboarding_completed: false, reduced_motion_override: null },
    levelSource: () => 0,
    clickAt,
    summon: vi.fn(),
    dismiss: vi.fn(),
    submitTyped: vi.fn(),
  }),
}));
vi.mock("../orb/OrbCanvas", () => ({ default: () => null }));
vi.mock("../platform/platform", () => ({
  openSettingsWindow: () => openSettingsWindow(),
  setTrayLanguage: (lang: string) => setTrayLanguage(lang),
}));

import Orb from "./Orb";

describe("Orb settings button", () => {
  beforeEach(() => {
    clickAt.mockClear();
    openSettingsWindow.mockClear();
  });

  it("opens Settings without summoning or dismissing the orb", () => {
    render(<Orb />);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(openSettingsWindow).toHaveBeenCalledTimes(1);
    expect(clickAt).not.toHaveBeenCalled();
  });

  it("points first-time users at the gear", () => {
    render(<Orb />);
    expect(screen.getByText("FIRST TIME? ⚙ TOP RIGHT → SETTINGS TO PICK A MODEL & ADD A SKILL")).toBeTruthy();
  });

  it("swallows a failure to open the window", async () => {
    openSettingsWindow.mockReturnValueOnce(Promise.reject(new Error("no window")));
    render(<Orb />);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    await Promise.resolve();
    expect(openSettingsWindow).toHaveBeenCalledTimes(1);
  });
});

describe("Orb and the language of the tray", () => {
  afterEach(() => {
    cleanup();
    view.language = "en";
    view.settingsRead = true;
  });

  it("says nothing before the stored language is known", () => {
    setTrayLanguage.mockClear();
    view.settingsRead = false;
    const orb = render(<Orb />);
    expect(setTrayLanguage).not.toHaveBeenCalled();
    view.settingsRead = true;
    view.language = "de";
    orb.rerender(<Orb />);
    expect(setTrayLanguage.mock.calls).toEqual([["de"]]);
  });
});

describe("Orb question of the conversation", () => {
  beforeEach(() => {
    cleanup();
    clickAt.mockClear();
    answerQuestion.mockClear();
  });
  afterEach(() => {
    view.question = null;
    view.language = "en";
  });

  it("shows exactly what would be done, and the buttons answer it", () => {
    view.question = { id: 7, en: "May I run the command on the screen?", de: "Darf ich den Befehl auf dem Bildschirm ausführen?", detail: "Get-Date\n\nC:\\Users" };
    view.language = "de";
    render(<Orb />);
    expect(screen.getByLabelText("Was JarvOS tun würde").textContent).toBe("Get-Date\n\nC:\\Users");
    fireEvent.click(screen.getByRole("button", { name: "Ja" }));
    expect(answerQuestion).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Nein" }));
    expect(answerQuestion).toHaveBeenLastCalledWith(false);
    // Reading the details neither summons nor dismisses the orb.
    fireEvent.click(screen.getByLabelText("Was JarvOS tun würde"));
    expect(clickAt).not.toHaveBeenCalled();
  });

  it("says when the details go on below", () => {
    const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(900);
    const shown = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
    view.question = { id: 7, en: "May I save this file?", de: "Darf ich diese Datei speichern?", detail: "one\ntwo" };
    render(<Orb />);
    expect(screen.getByText("There is more below: scroll down.")).toBeTruthy();
    const box = screen.getByLabelText("What JarvOS would do");
    box.scrollTop = 600;
    fireEvent.scroll(box);
    expect(screen.queryByText("There is more below: scroll down.")).toBeNull();
    height.mockRestore();
    shown.mockRestore();
  });

  it("has no buttons without a question", () => {
    render(<Orb />);
    expect(screen.queryByRole("button", { name: "Yes" })).toBeNull();
  });
});
