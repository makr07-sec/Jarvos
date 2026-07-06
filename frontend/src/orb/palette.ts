// Per-state orb palette — verbatim from handoff/Design/JarvOS App.dc.html.
// Every hue means exactly one thing (spec §6.2): cyan = listening/awake,
// indigo = thinking, amber = executing, green = success (only), red = error
// (only). Values are RGB triplets for the canvas gradients.

import type { OrbState } from "../types";

export type Rgb = [number, number, number];

export interface StatePalette {
  inner: Rgb;
  mid: Rgb;
  outer: Rgb;
  glow: Rgb;
}

export const ORB_PALETTE: Record<OrbState, StatePalette> = {
  idle: { inner: [191, 238, 245], mid: [63, 180, 207], outer: [26, 108, 158], glow: [41, 182, 216] },
  wake: { inner: [234, 253, 255], mid: [120, 230, 245], outer: [21, 119, 181], glow: [120, 230, 245] },
  listening: { inner: [234, 253, 255], mid: [95, 227, 240], outer: [21, 119, 181], glow: [95, 227, 240] },
  thinking: { inner: [233, 226, 255], mid: [168, 140, 255], outer: [90, 63, 192], glow: [124, 92, 240] },
  executing: { inner: [255, 242, 214], mid: [255, 196, 92], outer: [217, 138, 31], glow: [245, 178, 74] },
  speaking: { inner: [242, 254, 255], mid: [127, 233, 245], outer: [42, 147, 196], glow: [140, 230, 245] },
  success: { inner: [227, 255, 240], mid: [86, 230, 160], outer: [31, 158, 98], glow: [64, 220, 140] },
  error: { inner: [255, 226, 226], mid: [236, 106, 106], outer: [163, 36, 36], glow: [232, 86, 86] },
  awaiting: { inner: [234, 253, 255], mid: [95, 227, 240], outer: [21, 119, 181], glow: [95, 227, 240] },
};
