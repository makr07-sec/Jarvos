// The whole way through the orb window, with a pretend shell: hotkey, sound,
// request, answer, question. The parts have their own tests next to this file.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claudeStatus, hideOverlay, showOverlay, type HotkeyPhase } from "../platform/platform";
import Orb from "../screens/Orb";
import { speechStatus } from "./bridge";
import { STEP } from "./ear";
import type { AssistantEvent } from "./talk";
import { talkWanted } from "./useTalk";
import { normalizeConfig } from "../platform/platform";

const shell = vi.hoisted(() => ({
  log: [] as string[],
  /** What the recogniser will have understood. */
  words: "",
  hotkey: (_: string) => {},
  assistant: (_: unknown) => {},
  /** Null while nobody waits for "Hey Jarvis". */
  wakeWord: null as (() => void) | null,
  microphone: (_: Float32Array) => {},
  microphones: 0,
  /** Whether timers may be told here. */
  listening: false,
  /** Ends the sentence being spoken. */
  spoken: () => {},
}));

vi.mock("../audio/wakeword", () => ({
  wakeWordAvailable: () => true,
  startWakeWordListener: (_phrase: string, _lang: string, onWake: () => void) => {
    shell.wakeWord = onWake;
    return { stop: () => (shell.wakeWord = null) };
  },
}));
vi.mock("../orb/OrbCanvas", () => ({ default: () => null }));
vi.mock("../platform/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../platform/platform")>()),
  isTauri: () => true,
  loadConfig: vi.fn(() => Promise.resolve(JSON.parse(window.localStorage.getItem("jarvos.config") ?? "{}") as unknown).then(normalize)),
  loadSkills: () => Promise.resolve([]),
  onSettingsChanged: () => Promise.resolve(() => undefined),
  onShellEvent: (on: { onHotkey: (phase: HotkeyPhase) => void }) => {
    shell.hotkey = on.onHotkey as (phase: string) => void;
    return Promise.resolve(() => undefined);
  },
  setTrayLanguage: () => Promise.resolve(),
  claudeStatus: vi.fn(),
  showOverlay: vi.fn(() => Promise.resolve()),
  hideOverlay: vi.fn(() => Promise.resolve()),
  notifyFailure: () => Promise.resolve(),
  logToFile: () => Promise.resolve(),
}));
const normalize = (raw: unknown) => normalizeConfig(raw);
vi.mock("./bridge", () => ({
  speech: {
    feed: (sound: Float32Array) => Promise.resolve(Array.from({ length: sound.length / 512 }, (_, i) => (sound[i * 512] > 0 ? 1 : 0))),
    transcribe: () => Promise.resolve(shell.words),
    say: () => Promise.resolve(new ArrayBuffer(0)),
    warm: () => Promise.resolve(),
    rest: () => Promise.resolve(),
  },
  speechStatus: vi.fn(),
  onAssistant: (cb: (e: unknown) => void) => {
    shell.assistant = cb;
    return Promise.resolve(() => undefined);
  },
  assistant: {
    open: () => Promise.resolve(),
    say: (text: string) => Promise.resolve(void shell.log.push(`say ${text}`)),
    reflex: () => Promise.resolve(null),
    interrupt: () => shell.log.push("interrupt"),
    answer: (id: number, yes: boolean) => shell.log.push(`answer ${id} ${yes}`),
    close: () => shell.log.push("close"),
    listening: (yes: boolean) => (shell.listening = yes),
  },
}));
vi.mock("./capture", () => ({
  startCapture: (_: string, on: { step: (sound: Float32Array) => void }) => {
    shell.microphone = on.step;
    shell.microphones++;
    return Promise.resolve({ level: 0, past: () => [], stop: () => shell.microphones-- });
  },
}));
vi.mock("./player", () => ({
  Player: class {
    prepare = () =>
      Promise.resolve(() => {
        const done = new Promise<void>((resolve) => (shell.spoken = resolve));
        return { level: 0.5, done, pause() {}, resume() {}, stop: () => shell.spoken() };
      });
    chime = () => {};
    close = () => {};
  },
}));

const ON = { onboarding_completed: true, dev_options: true, claude_mode: "always", claude_via: "claude_code", language: "de" };
const event = (e: AssistantEvent) => act(async () => shell.assistant(e));
const caption = () => document.querySelector(".orb-caption")?.textContent;

async function openOrb(config: Record<string, unknown> = ON) {
  window.localStorage.setItem("jarvos.config", JSON.stringify(config));
  render(<Orb />);
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
}

/** 600 ms of voice, then a second of silence. */
async function says(text: string) {
  shell.words = text;
  await act(async () => {
    for (let i = 0; i < 50; i++) shell.microphone(new Float32Array(STEP).fill(i < 18 ? 0.1 : 0));
    await new Promise((r) => setTimeout(r, 20));
  });
}

beforeEach(() => {
  shell.log.length = 0;
  shell.microphones = 0;
  vi.mocked(claudeStatus).mockResolvedValue({ key_set: false, owner: true });
  vi.mocked(speechStatus).mockResolvedValue({ supported: true, installed: true, downloading: false, present: 1, total: 1 });
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("the conversation in the orb window", () => {
  it("hears, asks Claude, speaks from the first sentence and listens again", async () => {
    await openOrb();
    expect(shell.microphones).toBe(1);
    act(() => shell.hotkey("pressed"));
    await waitFor(() => expect(caption()).toBe("Ich höre…"));
    await says("Wie wird das Wetter?");
    expect(shell.log).toEqual(["say Wie wird das Wetter?"]);
    await event({ kind: "text", text: "Es wird sonnig heute. Am Abend" });
    await waitFor(() => expect(caption()).toBe("Es wird sonnig heute."));
    await event({ kind: "text", text: " kommt Regen." });
    await event({ kind: "done", error: null });
    await act(async () => shell.spoken());
    await waitFor(() => expect(caption()).toBe("Am Abend kommt Regen."));
    await act(async () => shell.spoken());
    await waitFor(() => expect(caption()).toBe("Ich höre…"));
    await says("Danke.");
    expect(shell.log).toHaveLength(1);
    expect(hideOverlay).toHaveBeenCalled();
  });

  it("shows a question with its details; the button answers it", async () => {
    await openOrb();
    act(() => shell.hotkey("pressed"));
    await says("Wie viel Uhr ist es, sag es mit einem Befehl.");
    await event({ kind: "ask", id: 7, question: { en: "May I?", de: "Darf ich den Befehl ausführen?", detail: "Get-Date" } });
    expect(showOverlay).toHaveBeenCalled();
    expect(screen.getByText("Get-Date")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Ja" }));
    expect(shell.log[shell.log.length - 1]).toBe("answer 7 true");
    expect(screen.queryByText("Get-Date")).toBeNull();
  });

  it("starts with the wake word, which rests during the conversation", async () => {
    await openOrb();
    await act(async () => shell.wakeWord?.());
    expect(shell.wakeWord).toBeNull();
    await says("Hey Jarvis, wie spät ist es?");
    expect(shell.log).toEqual(["say Wie spät ist es?"]);
    await act(async () => {
      fireEvent.keyDown(window, { code: "Escape" });
    });
    expect(shell.log).toContain("interrupt");
    expect(shell.wakeWord).not.toBeNull();
  });

  it("push to talk: the next press goes on, the hotkey alone ends it", async () => {
    await openOrb({ ...ON, push_to_talk: true });
    act(() => shell.hotkey("pressed"));
    await act(async () => shell.hotkey("released"));
    act(() => shell.hotkey("pressed"));
    expect(caption()).toBe("Ich höre…");
    cleanup();
    await openOrb();
    act(() => shell.hotkey("pressed"));
    expect(caption()).toBe("Ich höre…");
    act(() => shell.hotkey("pressed"));
    expect(caption()?.trim()).toBe("");
  });

  it("ends when the window goes: no microphone, no Claude", async () => {
    await openOrb();
    expect(shell.listening).toBe(true);
    act(() => shell.hotkey("pressed"));
    cleanup();
    expect(shell.listening).toBe(false);
    expect(shell.microphones).toBe(0);
    expect(shell.log).toContain("close");
  });

  it.each([
    ["without the owner code", () => vi.mocked(claudeStatus).mockResolvedValue({ key_set: true, owner: false })],
    ["before the voice is loaded", () => vi.mocked(speechStatus).mockResolvedValue({ supported: true, installed: false, downloading: false, present: 0, total: 1 })],
  ])("stays off %s", async (_, prepare) => {
    prepare();
    await openOrb();
    expect(shell.microphones).toBe(0);
  });

  it("is only wanted with the developer options, Claude Code and every request", () => {
    expect(talkWanted(normalizeConfig(ON))).toBe(true);
    expect(talkWanted(normalizeConfig({ ...ON, dev_options: false }))).toBe(false);
    expect(talkWanted(normalizeConfig({ ...ON, claude_via: "api_key" }))).toBe(false);
    expect(talkWanted(normalizeConfig({ ...ON, claude_mode: "fallback" }))).toBe(false);
  });
});
