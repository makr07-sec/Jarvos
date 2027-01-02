import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assistantCancelTimer,
  assistantForget,
  assistantOverview,
  assistantSettle,
  assistantWish,
  onAssistant,
  onSpeechDownload,
  speech,
  speechDownload,
  speechStatus,
  type Overview,
  type SpeechProgress,
} from "../conversation/bridge";
import { remember } from "../conversation/speed";
import type { AssistantEvent } from "../conversation/talk";
import { translator } from "../i18n/ui";
import { normalizeConfig } from "../platform/platform";
import type { Config } from "../types";
import TalkSettings from "./TalkSettings";

vi.mock("../conversation/bridge", () => ({
  speech: { say: vi.fn() },
  speechStatus: vi.fn(),
  speechDownload: vi.fn(),
  onSpeechDownload: vi.fn(),
  assistantOverview: vi.fn(),
  assistantForget: vi.fn(),
  assistantSettle: vi.fn(),
  assistantCancelTimer: vi.fn(),
  assistantWish: vi.fn(),
  onAssistant: vi.fn(),
}));
const played = vi.hoisted(() => vi.fn());
vi.mock("../conversation/player", () => ({
  Player: class {
    prepareSound = () => Promise.resolve(() => ({ done: Promise.resolve(played()) }));
    close = () => {};
  },
}));

const NOTHING: Overview = { memory: [], noticed: [], timers: [], jobs: [], wishes: { mail: false, sound: false, news: true, place: null } };
const READY = { supported: true, installed: true, downloading: false, present: 748e6, total: 748e6 };
const OVER: SpeechProgress = { done: 0, total: 0, over: true, error: null };
const EMPTY = { ...READY, installed: false, present: 0 };

let persist: ReturnType<typeof vi.fn<(next: Config) => Promise<void>>>;
let assistantEvent: (e: AssistantEvent) => void;
let progress: (p: SpeechProgress) => void;

function open(config: Partial<Config> = {}, lang: "en" | "de" = "en") {
  const cfg = normalizeConfig({ dev_options: true, ...config });
  return render(<TalkSettings cfg={cfg} persist={persist} tr={translator(lang)} locale={lang === "de" ? "de-CH" : "en-GB"} />);
}

beforeEach(() => {
  persist = vi.fn<(next: Config) => Promise<void>>().mockResolvedValue(undefined);
  vi.mocked(speechStatus).mockResolvedValue(READY);
  vi.mocked(assistantOverview).mockResolvedValue(NOTHING);
  vi.mocked(assistantForget).mockResolvedValue(undefined);
  vi.mocked(onAssistant).mockImplementation((cb) => {
    assistantEvent = cb;
    return Promise.resolve(() => undefined);
  });
  vi.mocked(onSpeechDownload).mockImplementation((cb) => {
    progress = cb;
    return Promise.resolve(() => undefined);
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe("Settings: conversation", () => {
  it("says what happens without asking, after a yes, and never", async () => {
    open({}, "de");
    expect(await screen.findByText("Mit Claude reden")).toBeDefined();
    expect(screen.getByText(/lesen, suchen, Programme und Webseiten öffnen, Timer stellen/)).toBeDefined();
    expect(screen.getByText(/Dateien schreiben, Befehle ausführen, Claude-Aufträge starten/)).toBeDefined();
    expect(screen.getByText(/löschen, bezahlen, Nachrichten senden, Passwörter und Schlüssel lesen/)).toBeDefined();
    expect(screen.getByText(/An Anthropic gehen der erkannte Text/)).toBeDefined();
  });

  it("loads the speech files once, shows how far it is, then switches the conversation on", async () => {
    vi.mocked(speechStatus).mockResolvedValueOnce(EMPTY);
    vi.mocked(speechDownload).mockResolvedValue(undefined);
    open();
    const button = await screen.findByRole("button", { name: "Set up the conversation (748 MB)" });
    expect(screen.queryByLabelText("Talk with Claude")).toBeNull();
    fireEvent.click(button);
    expect(button).toHaveProperty("disabled", true);
    act(() => progress({ done: 210e6, total: 748e6, over: false, error: null }));
    expect(await screen.findByText("Loading speech recognition and voice: 210 of 748 MB")).toBeDefined();
    expect(persist).not.toHaveBeenCalled();
    act(() => progress(OVER));
    await waitFor(() => expect(persist).toHaveBeenCalledTimes(1));
    expect(persist.mock.calls[0][0]).toMatchObject({ claude_mode: "always", claude_via: "claude_code" });
    expect(await screen.findByLabelText("Talk with Claude")).toBeDefined();
  });

  it("notices the end of a download that began before it was opened", async () => {
    vi.mocked(speechStatus).mockResolvedValueOnce({ ...EMPTY, downloading: true });
    open();
    expect(await screen.findByRole("button", { name: /^Set up/ })).toHaveProperty("disabled", true);
    act(() => progress(OVER));
    expect(await screen.findByLabelText("Talk with Claude")).toBeDefined();
    expect(persist).toHaveBeenCalledTimes(1);
    expect(speechDownload).not.toHaveBeenCalled();
  });

  it("a failed download says why, stays off and can be tried again", async () => {
    vi.mocked(speechStatus).mockResolvedValue(EMPTY);
    vi.mocked(speechDownload).mockRejectedValue("The download broke off.");
    open();
    const button = await screen.findByRole("button", { name: /^Set up/ });
    fireEvent.click(button);
    expect(await screen.findByText("The download broke off.")).toBeDefined();
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    expect(persist).not.toHaveBeenCalled();
  });

  it("shows whether volume and music are allowed, and takes it back", async () => {
    vi.mocked(assistantOverview).mockResolvedValueOnce({ ...NOTHING, wishes: { ...NOTHING.wishes, sound: true } });
    vi.mocked(assistantWish).mockResolvedValue(NOTHING.wishes);
    open({}, "de");
    const sound = await screen.findByLabelText("Lautstärke und Musik ändern");
    await waitFor(() => expect(sound).toHaveProperty("checked", true));
    fireEvent.click(sound);
    await waitFor(() => expect(sound).toHaveProperty("checked", false));
    expect(assistantWish).toHaveBeenCalledWith({ sound: false });
  });

  it("mail and calendar are off until they are switched on", async () => {
    vi.mocked(assistantWish).mockResolvedValue({ mail: true, sound: false, news: true, place: null });
    open({}, "de");
    const mail = await screen.findByLabelText("Gmail und Google-Kalender");
    expect(mail).toHaveProperty("checked", false);
    expect(screen.getByText(/Es sendet, ändert und löscht nie eine Mail/)).toBeDefined();
    fireEvent.click(mail);
    await waitFor(() => expect(mail).toHaveProperty("checked", true));
    expect(assistantWish).toHaveBeenCalledWith({ mail: true });
  });

  it("saves the town, or says that it doesn't exist", async () => {
    vi.mocked(assistantWish).mockRejectedValueOnce("That place wasn't found.").mockResolvedValue({ mail: false, sound: false, news: true, place: { name: "Basel" } });
    open();
    const town = await screen.findByLabelText("Town for the weather");
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toHaveProperty("disabled", true);
    fireEvent.change(town, { target: { value: "Basell" } });
    fireEvent.click(save);
    expect(await screen.findByText("That place wasn't found.")).toBeDefined();
    expect(town).toHaveProperty("value", "Basell");
    fireEvent.change(town, { target: { value: "basel" } });
    fireEvent.click(save);
    await waitFor(() => expect(town).toHaveProperty("value", "Basel"));
    expect(assistantWish).toHaveBeenLastCalledWith({ place: "basel" });
  });

  it("asks whether to keep what it noticed, and deletes a routine", async () => {
    const day = { at: "07:00", days: [1, 2, 3, 4, 5] };
    vi.mocked(assistantOverview).mockResolvedValue({
      ...NOTHING,
      noticed: [{ text: "Ich wohne in Basel.", since: "2027-01-02" }],
      timers: [
        { id: 4, due: 1_800_000_000, text: "Gib mir das Briefing", repeat: day, run: true },
        { id: 5, due: 1_800_000_000, text: "Kehricht", repeat: { at: "18:00", days: [1, 4] } },
      ],
    });
    open({}, "de");
    expect(await screen.findByText("Werktags 07:00 – Gib mir das Briefing (macht JarvOS von selbst)")).toBeDefined();
    expect(screen.getByText("Mo, Do 18:00 – Kehricht")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Behalten: Ich wohne in Basel." }));
    await waitFor(() => expect(assistantSettle).toHaveBeenCalledWith("Ich wohne in Basel.", true));
    fireEvent.click(screen.getByRole("button", { name: "Verwerfen: Ich wohne in Basel." }));
    await waitFor(() => expect(assistantSettle).toHaveBeenCalledWith("Ich wohne in Basel.", false));
    fireEvent.click(screen.getByRole("button", { name: "Löschen: Kehricht" }));
    await waitFor(() => expect(assistantCancelTimer).toHaveBeenCalledWith(5));
  });

  it("shows how fast it answers", async () => {
    remember({ hear: 800, think: 900, speak: 300, own: false });
    remember({ hear: 700, think: 10, speak: 160, own: true });
    open({}, "de");
    expect(await screen.findByText("Mit Claude: 2.0 s (hören 0.8, denken 0.9, sprechen 0.3)")).toBeDefined();
    expect(screen.getByText("Von selbst: 0.9 s (hören 0.7, denken 0.0, sprechen 0.2)")).toBeDefined();
  });

  it("switches off back to the state before", async () => {
    open({ claude_mode: "always", claude_via: "claude_code" });
    const on = await screen.findByLabelText("Talk with Claude");
    expect(on).toHaveProperty("checked", true);
    fireEvent.click(on);
    expect(persist.mock.calls[0][0]).toMatchObject({ claude_mode: "off", claude_via: "api_key" });
  });

  it("is only offered on Windows", async () => {
    vi.mocked(speechStatus).mockResolvedValue({ ...EMPTY, supported: false });
    open();
    expect(await screen.findByText("The conversation only works on Windows so far.")).toBeDefined();
    expect(screen.queryByRole("button", { name: /^Set up/ })).toBeNull();
  });

  it("plays the voice", async () => {
    vi.mocked(speech.say).mockResolvedValue(new ArrayBuffer(8));
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Hear the voice" }));
    await waitFor(() => expect(played).toHaveBeenCalledTimes(1));
  });

  it("lists what it remembers and forgets it on request", async () => {
    vi.mocked(assistantOverview).mockResolvedValueOnce({ ...NOTHING, memory: [{ text: "Coffee without sugar.", since: "2026-12-26" }] });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Forget: Coffee without sugar." }));
    expect(assistantForget).toHaveBeenCalledWith("Coffee without sugar.");
    expect(await screen.findByText(/^Nothing yet/)).toBeDefined();
  });

  it("shows timers and jobs, and looks again when one ends", async () => {
    const job = { id: 1, title: "Run the tests", folder: "C:/x" };
    vi.mocked(assistantOverview).mockResolvedValueOnce({
      ...NOTHING,
      timers: [{ id: 1, due: 1_800_000_000, text: "Pasta" }],
      jobs: [{ ...job, state: "running", result: "" }],
    });
    open();
    expect(await screen.findByText(/Pasta$/)).toBeDefined();
    expect(screen.getByText("Run the tests (running)")).toBeDefined();
    vi.mocked(assistantOverview).mockResolvedValue({ ...NOTHING, jobs: [{ ...job, state: "done", result: "All green." }] });
    assistantEvent({ kind: "job", job: { ...job, state: "done", result: "All green." } } as AssistantEvent);
    expect(await screen.findByText("Run the tests (done): All green.")).toBeDefined();
  });
});
