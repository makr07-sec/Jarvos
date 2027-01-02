// The conversation's side of src-tauri/src/assistant and src-tauri/src/speech.

import { isTauri } from "../platform/platform";
import type { AssistantEvent, Reply } from "./talk";

async function invoke<T>(cmd: string, args?: Record<string, unknown> | Uint8Array, headers?: Record<string, string>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args, headers ? { headers } : undefined);
}

async function on<T>(event: string, cb: (payload: T) => void): Promise<() => void> {
  if (!isTauri()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<T>(event, (e) => cb(e.payload));
}

// ---------- hearing and speaking ----------

const bytes = (sound: Float32Array) => new Uint8Array(sound.buffer, sound.byteOffset, sound.byteLength);

export const speech = {
  feed: (sound: Float32Array, fresh: boolean) => invoke<number[]>("ear_feed", bytes(sound), { "x-reset": fresh ? "1" : "0" }),
  transcribe: (sound: Float32Array) => invoke<string>("ear_transcribe", bytes(sound)),
  say: (text: string) => invoke<ArrayBuffer>("voice_say", { text }),
  /** Loads the models before they are needed. */
  warm: () => invoke<void>("speech_warm"),
  /** Gives their memory back. */
  rest: () => invoke<void>("speech_rest"),
};

export interface SpeechStatus {
  /** Only Windows so far. */
  supported: boolean;
  installed: boolean;
  downloading: boolean;
  /** Bytes. */
  present: number;
  total: number;
}

export async function speechStatus(): Promise<SpeechStatus> {
  if (!isTauri()) return { supported: false, installed: false, downloading: false, present: 0, total: 0 };
  return invoke<SpeechStatus>("speech_status");
}

/** Resolves when everything is there; rejects with a sentence. */
export const speechDownload = () => invoke<void>("speech_download");

export interface SpeechProgress {
  done: number;
  total: number;
  /** It ended; `error` says why it failed. */
  over: boolean;
  error: string | null;
}

export const onSpeechDownload = (cb: (p: SpeechProgress) => void) => on("jarvos://speech-download", cb);

// ---------- the assistant ----------

export const assistant = {
  open: () => invoke<void>("assistant_open"),
  say: (text: string) => invoke<void>("assistant_say", { text }),
  reflex: (text: string, german: boolean) => invoke<Reply | null>("assistant_reflex", { text, german }),
  interrupt: () => void invoke("assistant_interrupt").catch(() => undefined),
  answer: (id: number, yes: boolean) => void invoke("assistant_answer", { id, yes }).catch(() => undefined),
  close: () => void invoke("assistant_close").catch(() => undefined),
  /** Timers wait for this after JarvOS started, so none is lost. */
  listening: (yes: boolean) => void invoke("assistant_listening", { on: yes }).catch(() => undefined),
};

export const onAssistant = (cb: (e: AssistantEvent) => void) => on("jarvos://assistant", cb);

/** What is allowed for good, and what the briefing uses. */
export interface Wishes {
  /** Mail and calendar through the user's Claude account. */
  mail: boolean;
  /** Volume and music: asked once. */
  sound: boolean;
  news: boolean;
  place: { name: string } | null;
}

export interface Overview {
  memory: { text: string; since: string }[];
  /** Noticed by JarvOS in a conversation; kept only after a yes. */
  noticed: { text: string; since: string }[];
  /** `repeat`: a routine; days from 1 = Monday. `run`: JarvOS does it itself. */
  timers: { id: number; due: number; text: string; repeat?: { at: string; days: number[] }; run?: boolean }[];
  jobs: { id: number; title: string; folder: string; state: "running" | "done" | "failed" | "stopped"; result: string }[];
  wishes: Wishes;
}

/** What JarvOS remembers and what is running, for Settings. */
export const assistantOverview = () => invoke<Overview>("assistant_overview");

/** Keeps or drops something JarvOS noticed. */
export const assistantSettle = (text: string, keep: boolean) => invoke<void>("assistant_settle", { text, keep });

export const assistantCancelTimer = (id: number) => invoke<void>("assistant_cancel_timer", { id });

/** Changes only what is given; an empty place removes it. */
export const assistantWish = (change: { mail?: boolean; sound?: boolean; news?: boolean; place?: string }) => invoke<Wishes>("assistant_wish", change);

export const assistantForget = (text: string) => invoke<void>("assistant_forget", { text });

// ---------- the HelveticLabs account ----------

export interface HubStatus {
  connected: boolean;
  /** `writes`: it can create or tick off something there, not only read. */
  apps: { name: string; writes: boolean; problem: string | null }[];
  /** Why the apps couldn't be looked up. */
  problem: string | null;
}

export const hub = {
  status: () => invoke<HubStatus>("hub_status"),
  /** Opens the browser; resolves once the user allowed it there. */
  connect: () => invoke<HubStatus>("hub_connect"),
  cancel: () => invoke<void>("hub_cancel"),
  disconnect: () => invoke<HubStatus>("hub_disconnect"),
};
