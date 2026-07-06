import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import App from "./App";

afterEach(() => {
  cleanup();
  window.location.hash = "";
  window.localStorage.clear();
});

describe("App", () => {
  it("renders the orb overlay: brand, state label, dismissal hint", async () => {
    render(<App />);
    expect(await screen.findByText("JARVOS")).toBeDefined();
    expect(screen.getByText("Idle")).toBeDefined();
    expect(screen.getByText(/ESC TO DISMISS/)).toBeDefined();
  });

  it("routes #/settings to the conventional settings window", async () => {
    window.location.hash = "#/settings";
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: /JarvOS Settings/ })).toBeDefined();
    // All spec §6.5 sections present.
    for (const section of [
      "Activation",
      "Audio & Voice",
      "Model",
      "Permissions & Safety",
      "Skills",
      "Accessibility",
      "About",
    ]) {
      expect(screen.getByRole("heading", { level: 2, name: section })).toBeDefined();
    }
  });
});
