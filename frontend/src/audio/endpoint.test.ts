import { expect, it } from "vitest";
import { Endpoint } from "./endpoint";

const RATE = 48_000;
const BLOCK = 4096;

/** Milliseconds until the end is noticed, or null. */
function endsAfter(parts: [level: number, ms: number][]): number | null {
  const endpoint = new Endpoint();
  let at = 0;
  for (const [level, ms] of parts) {
    for (let t = 0; t < ms; t += (BLOCK / RATE) * 1000) {
      at += (BLOCK / RATE) * 1000;
      const sound = Float32Array.from({ length: BLOCK }, (_, i) => level * Math.SQRT2 * Math.sin(i / 5));
      if (endpoint.feed(sound, RATE)) return at;
    }
  }
  return null;
}

it("ends a second after the last word", () => {
  const end = endsAfter([[0.002, 800], [0.1, 2000], [0.002, 5000]]);
  expect(end).toBeGreaterThan(2800 + 1000);
  expect(end).toBeLessThan(2800 + 1500);
});

it("ends a command that began at once", () => {
  expect(endsAfter([[0.08, 1500], [0.003, 5000]])).toBeLessThan(3200);
});

it("isn't misled by a microphone that starts with pure silence", () => {
  expect(endsAfter([[0, 200], [0.012, 800], [0.12, 1500], [0.012, 5000]])).toBeLessThan(2500 + 1500);
});

it("lets a sentence breathe", () => {
  expect(endsAfter([[0.1, 1000], [0.002, 700], [0.1, 1000], [0.002, 600]])).toBeNull();
});

it("waits while nothing was said, also through a click", () => {
  expect(endsAfter([[0.002, 9000]])).toBeNull();
  expect(endsAfter([[0.002, 1000], [0.3, 80], [0.002, 5000]])).toBeNull();
});

it("leaves a loud room to the time limit", () => {
  expect(endsAfter([[0.06, 9000]])).toBeNull();
});
