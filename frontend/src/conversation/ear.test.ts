import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Ear, STEP } from "./ear";

const step = (value = 0) => new Float32Array(STEP).fill(value);
const ms = (n: number) => Math.round(n / 32);

/** Speech is marked in the sound itself: a step filled with 1 is a voice. */
function make(transcripts: string[], delay = 0) {
  const events: string[] = [];
  const written: number[] = [];
  const fresh: boolean[] = [];
  const ear = new Ear(
    {
      feed: (sound, isFresh) => {
        fresh.push(isFresh);
        return Promise.resolve(Array.from({ length: sound.length / STEP }, (_, i) => sound[i * STEP]));
      },
      transcribe: (sound) => {
        written.push(sound.length / STEP);
        const text = transcripts.shift() ?? "?";
        return new Promise((resolve) => setTimeout(() => resolve(text), delay));
      },
    },
    { voice: () => events.push("voice"), heard: (t) => events.push(`heard ${t}`), failed: (e) => events.push(`failed ${String(e)}`) },
  );
  /** In real time, so a slow transcript arrives while sound goes on. */
  const say = async (length: number, value: number) => {
    for (let i = 0; i < ms(length); i++) {
      ear.push(step(value));
      await vi.advanceTimersByTimeAsync(32);
    }
  };
  return { ear, events, written, fresh, talk: (n: number) => say(n, 1), quiet: (n: number) => say(n, 0) };
}

describe("Ear", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("writes down a sentence once it is over", async () => {
    const { ear, events, written, talk, quiet } = make(["Wie spät ist es?"], 200);
    ear.start();
    await quiet(2000);
    await talk(1500);
    expect(events).toEqual(["voice"]);
    expect(ear.hearing).toBe(true);
    await quiet(500);
    expect(events).toEqual(["voice"]);
    await quiet(300);
    expect(events).toEqual(["voice", "heard Wie spät ist es?"]);
    // Half a second from before the first word, not the two seconds of silence.
    expect(written[0]).toBeLessThan(ms(1500 + 480 + 420));
    expect(written[0]).toBeGreaterThan(ms(1500 + 300));
    expect(ear.hearing).toBe(false);
  });

  it("lets a sentence breathe", async () => {
    const { ear, events, talk, quiet } = make(["Such die Datei", "Such die Datei von gestern."], 300);
    ear.start();
    await talk(800);
    await quiet(550);
    await talk(800);
    await quiet(1000);
    expect(events).toEqual(["voice", "heard Such die Datei von gestern."]);
  });

  it("waits longer when it breaks off", async () => {
    const { ear, events, talk, quiet } = make(["Stell einen Timer auf"]);
    ear.start();
    await talk(800);
    await quiet(1200);
    expect(events).toEqual(["voice"]);
    await quiet(400);
    expect(events).toEqual(["voice", "heard Stell einen Timer auf"]);
  });

  it("ignores a click or a cough", async () => {
    const { ear, events, talk, quiet } = make([]);
    ear.start();
    await talk(64);
    await quiet(600);
    await talk(64);
    await quiet(2000);
    expect(events).toEqual([]);
  });

  it("hears a short stopp", async () => {
    const { ear, events, talk, quiet } = make(["Stopp."]);
    ear.start();
    await talk(96);
    await quiet(1000);
    expect(events).toEqual(["voice", "heard Stopp."]);
  });

  it("takes along what was said right after the wake word", async () => {
    const { ear, events, fresh, quiet } = make(["Hey Jarvis, wie spät ist es?"]);
    ear.start(Array.from({ length: ms(1000) }, () => step(1)));
    await quiet(800);
    expect(events).toEqual(["voice", "heard Hey Jarvis, wie spät ist es?"]);
    expect(fresh[0]).toBe(true);
    expect(fresh.slice(1).every((f) => !f)).toBe(true);
  });

  it("ends a sentence on request, and one without end", async () => {
    const { ear, events, talk } = make(["Eins", "Zwei"], 100);
    ear.start();
    await talk(1000);
    ear.finish();
    ear.finish();
    await talk(200);
    expect(events).toEqual(["voice", "heard Eins"]);
    events.length = 0;
    await talk(46_000);
    expect(events).toEqual(["voice", "heard Zwei", "voice"]);
  });

  it("says when it can't listen", async () => {
    const { events, ...rest } = make([]);
    const deaf = new Ear(
      { feed: () => Promise.reject(new Error("no model")), transcribe: () => Promise.resolve("") },
      { voice: () => {}, heard: () => {}, failed: (e) => events.push(String(e)) },
    );
    deaf.start();
    deaf.push(step());
    await vi.advanceTimersByTimeAsync(1);
    expect(events).toEqual(["Error: no model"]);
    expect(deaf.open).toBe(false);
    rest.ear.push(step(1));
    expect(rest.ear.hearing).toBe(false);
  });
});
