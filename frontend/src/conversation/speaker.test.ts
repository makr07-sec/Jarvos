import { describe, expect, it, vi } from "vitest";
import { Speaker, type Clip } from "./speaker";

interface Played extends Clip {
  text: string;
  end: () => void;
  state: "playing" | "paused" | "stopped" | "over";
}

function studio() {
  const made: string[] = [];
  const played: Played[] = [];
  const events: string[] = [];
  const speaker = new Speaker(
    (text) => {
      made.push(text);
      if (text === "kaputt") return Promise.reject(new Error("no voice"));
      return Promise.resolve(() => {
        let end = () => {};
        const done = new Promise<void>((resolve) => {
          end = resolve;
        });
        const clip: Played = {
          text,
          level: 0.5,
          done,
          state: "playing",
          pause: () => void (clip.state = "paused"),
          resume: () => void (clip.state = "playing"),
          stop: () => {
            clip.state = "stopped";
            end();
          },
          end: () => {
            clip.state = "over";
            end();
          },
        };
        played.push(clip);
        return clip;
      });
    },
    { sentence: (t) => events.push(t), idle: () => events.push("idle") },
  );
  return { speaker, made, played, events };
}

const settle = () => vi.waitFor(() => Promise.resolve()).then(() => new Promise((r) => setTimeout(r)));

describe("Speaker", () => {
  it("speaks in order and prepares only what comes next", async () => {
    const { speaker, made, played, events } = studio();
    ["eins", "zwei", "drei", "vier"].forEach((t) => speaker.say(t));
    expect(made).toEqual(["eins", "zwei"]);
    await settle();
    expect(events).toEqual(["eins"]);
    expect(made).toEqual(["eins", "zwei", "drei"]);
    expect(speaker.level).toBe(0.5);
    for (const i of [0, 1, 2, 3]) {
      played[i].end();
      await settle();
    }
    expect(events).toEqual(["eins", "zwei", "drei", "vier", "idle"]);
    expect(speaker.busy).toBe(false);
    expect(speaker.lately).toBe("eins zwei drei vier");
  });

  it("pauses within a sentence and between two", async () => {
    const { speaker, played, events } = studio();
    speaker.say("eins");
    speaker.say("zwei");
    await settle();
    speaker.pause();
    expect(played[0].state).toBe("paused");
    expect(speaker.level).toBe(0);
    played[0].end();
    await settle();
    expect(events).toEqual(["eins"]);
    speaker.resume();
    await settle();
    expect(events).toEqual(["eins", "zwei"]);
  });

  it("isn't held any more once the last sentence is over", async () => {
    const { speaker, played, events } = studio();
    speaker.say("eins");
    await settle();
    speaker.pause();
    played[0].end();
    await settle();
    expect(speaker.busy).toBe(false);
    speaker.say("zwei");
    await settle();
    expect(events).toEqual(["eins", "idle", "zwei"]);
  });

  it("is quiet at once when cut, and can speak again", async () => {
    const { speaker, played, events } = studio();
    speaker.say("eins");
    speaker.say("zwei");
    await settle();
    speaker.cut();
    await settle();
    expect(played[0].state).toBe("stopped");
    expect(events).toEqual(["eins"]);
    speaker.say("neu");
    await settle();
    expect(events).toEqual(["eins", "neu"]);
  });

  it("lets something urgent in between", async () => {
    const { speaker, played, events } = studio();
    ["eins", "zwei", "drei"].forEach((t) => speaker.say(t));
    await settle();
    speaker.next("Timer");
    played[0].end();
    await settle();
    played[1].end();
    await settle();
    expect(events).toEqual(["eins", "Timer", "zwei"]);
    speaker.cut();
    speaker.next("allein");
    await settle();
    expect(events).toEqual(["eins", "Timer", "zwei", "allein"]);
  });

  it("goes on when a sentence can't be made", async () => {
    const { speaker, played, events } = studio();
    speaker.say("kaputt");
    speaker.say("gut");
    await settle();
    played[0].end();
    await settle();
    expect(events).toEqual(["gut", "idle"]);
  });
});
