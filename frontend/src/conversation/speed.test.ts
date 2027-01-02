import { beforeEach, describe, expect, it } from "vitest";
import { remember, speed } from "./speed";

describe("speed", () => {
  beforeEach(() => window.localStorage.clear());

  it("shows the middle of the last answers, with Claude and without", () => {
    expect(speed(false)).toBeNull();
    [700, 900, 5_000].forEach((think) => remember({ hear: 800, think, speak: 300, own: false }));
    remember({ hear: 700, think: 5, speak: 150, own: true });
    expect(speed(false)).toEqual({ count: 3, total: 2_000, hear: 800, think: 900, speak: 300 });
    expect(speed(true)).toMatchObject({ count: 1, total: 855 });
  });

  it("keeps only the last ones and survives a damaged entry", () => {
    for (let i = 0; i < 60; i++) remember({ hear: i, think: 0, speak: 0, own: false });
    expect(speed(false)?.count).toBe(40);
    window.localStorage.setItem("jarvos.talk.speed", '[null, {"hear": "x"}, {"hear": 1, "think": 2, "speak": 3}]');
    expect(speed(false)).toMatchObject({ count: 1, total: 6 });
    window.localStorage.setItem("jarvos.talk.speed", "{");
    expect(speed(false)).toBeNull();
  });
});
