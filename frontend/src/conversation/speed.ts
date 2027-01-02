// How long the user waits for an answer: kept on this computer for the last
// requests, so Settings can show where the time goes.

import type { Timing } from "./talk";

const KEY = "jarvos.talk.speed";
const KEEP = 40;

function load(): Timing[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    const number = (v: unknown) => typeof v === "number" && Number.isFinite(v);
    return Array.isArray(saved) ? saved.filter((t: Partial<Timing> | null) => t && number(t.hear) && number(t.think) && number(t.speak)) : [];
  } catch {
    return [];
  }
}

export function remember(timing: Timing): void {
  window.localStorage.setItem(KEY, JSON.stringify([...load(), timing].slice(-KEEP)));
}

const middle = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

export interface Speed {
  count: number;
  total: number;
  hear: number;
  think: number;
  speak: number;
}

/** The middle of the last answers, with Claude or by JarvOS alone. */
export function speed(own: boolean): Speed | null {
  const all = load().filter((t) => Boolean(t.own) === own);
  if (all.length === 0) return null;
  const of = (pick: (t: Timing) => number) => middle(all.map(pick));
  return { count: all.length, total: of((t) => t.hear + t.think + t.speak), hear: of((t) => t.hear), think: of((t) => t.think), speak: of((t) => t.speak) };
}
