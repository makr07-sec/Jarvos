import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const clickAt = vi.fn();
const openSettingsWindow = vi.fn(() => Promise.resolve());

vi.mock("../state/useJarvos", () => ({
  useJarvos: () => ({
    orb: "idle",
    caption: "",
    echo: "",
    hintVisible: true,
    micUnavailable: null,
    awaitingTyped: false,
    typedFallback: false,
    config: { language: "en", onboarding_completed: false, reduced_motion_override: null },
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
  setTrayLanguage: () => Promise.resolve(),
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
