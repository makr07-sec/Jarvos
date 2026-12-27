import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hub, type HubStatus } from "../conversation/bridge";
import { translator } from "../i18n/ui";
import HubSettings from "./HubSettings";

vi.mock("../conversation/bridge", () => ({
  hub: { status: vi.fn(), connect: vi.fn(), cancel: vi.fn(), disconnect: vi.fn() },
}));

const OFF: HubStatus = { connected: false, apps: [], problem: null };
const ON: HubStatus = {
  connected: true,
  problem: null,
  apps: [
    { name: "Notes", writes: true, problem: null },
    { name: "Hatch", writes: false, problem: null },
  ],
};

const open = (lang: "en" | "de" = "en") => render(<HubSettings tr={translator(lang)} />);

beforeEach(() => {
  vi.mocked(hub.status).mockResolvedValue(OFF);
  vi.mocked(hub.cancel).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Settings: HelveticLabs", () => {
  it("says what happens without asking, after a yes, and never", async () => {
    open("de");
    expect(await screen.findByRole("button", { name: "Mit HelveticLabs verbinden" })).toBeDefined();
    expect(screen.getByText(/etwas erstellen oder abhaken/)).toBeDefined();
    expect(screen.getByText(/löschen, kaufen, Nachrichten senden, Konto oder Einstellungen ändern/)).toBeDefined();
    expect(screen.getByText("Was Claude dort liest, geht an Anthropic.")).toBeDefined();
  });

  it("connects through the browser and lists the apps", async () => {
    let finish: (s: HubStatus) => void = () => undefined;
    vi.mocked(hub.connect).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Connect with HelveticLabs" }));
    expect((await screen.findByRole("status")).textContent).toContain("press “Allow”");
    expect(screen.queryByRole("button", { name: "Connect with HelveticLabs" })).toBeNull();
    await act(async () => finish(ON));
    expect(await screen.findByText("Notes: reads, and changes things only after your yes")).toBeDefined();
    expect(screen.getByText("Hatch: reads")).toBeDefined();
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeDefined();
  });

  it("can be cancelled while the browser is open", async () => {
    let fail: (reason: string) => void = () => undefined;
    vi.mocked(hub.connect).mockReturnValue(new Promise((_, reject) => (fail = reject)));
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Connect with HelveticLabs" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(hub.cancel).toHaveBeenCalledTimes(1);
    await act(async () => fail("Connecting was cancelled."));
    expect((await screen.findByRole("alert")).textContent).toBe("Connecting was cancelled.");
    expect(screen.getByRole("button", { name: "Connect with HelveticLabs" })).toBeDefined();
  });

  it("names an app that doesn't answer, and an outage of HelveticLabs", async () => {
    vi.mocked(hub.status).mockResolvedValue({
      connected: true,
      problem: "HelveticLabs can't be reached.",
      apps: [
        { name: "Notes", writes: false, problem: "Notes can't be reached right now." },
        { name: "Hatch", writes: false, problem: "Sign in there once first." },
      ],
    });
    open();
    expect(await screen.findByText("Notes can't be reached right now.")).toBeDefined();
    expect(screen.getByText("Hatch: Sign in there once first.")).toBeDefined();
    expect(screen.getByRole("alert").textContent).toBe("HelveticLabs can't be reached.");
    expect(screen.queryByText(/No app offers/)).toBeNull();
  });

  it("says when no app offers anything", async () => {
    vi.mocked(hub.status).mockResolvedValue({ ...ON, apps: [] });
    open();
    expect(await screen.findByText("No app offers anything to JarvOS yet.")).toBeDefined();
  });

  it("disconnects, and shows how things are when only half of it worked", async () => {
    vi.mocked(hub.status).mockResolvedValueOnce(ON);
    vi.mocked(hub.disconnect).mockRejectedValue("JarvOS forgot the connection, but HelveticLabs can't be reached.");
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    expect((await screen.findByRole("alert")).textContent).toContain("forgot the connection");
    await waitFor(() => expect(screen.getByRole("button", { name: "Connect with HelveticLabs" })).toBeDefined());
  });
});
