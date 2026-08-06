import { describe, expect, it } from "vitest";
import { resampleTo16kInt16 } from "./stt";

describe("resampleTo16kInt16", () => {
  it("returns an empty buffer for empty input", () => {
    expect(resampleTo16kInt16(new Float32Array(0), 48000)).toHaveLength(0);
  });

  it("passes samples through unchanged (aside from quantization) at 16kHz", () => {
    const input = new Float32Array([0, 0.5, -0.5, 1, -1]);
    const out = resampleTo16kInt16(input, 16000);
    expect(Array.from(out)).toEqual([0, 16384, -16383, 32767, -32767]);
  });

  it("clamps out-of-range samples instead of wrapping", () => {
    const out = resampleTo16kInt16(new Float32Array([2, -2]), 16000);
    expect(Array.from(out)).toEqual([32767, -32768]);
  });

  it("halves the sample count when downsampling from 32kHz", () => {
    const input = new Float32Array(320); // 10ms @ 32kHz
    const out = resampleTo16kInt16(input, 32000);
    expect(out.length).toBe(160); // 10ms @ 16kHz
  });

  it("interpolates between neighboring samples when downsampling", () => {
    // A ramp from -1 to 1: downsampling should stay monotonic, not alias.
    const n = 480; // 10ms @ 48kHz
    const input = new Float32Array(n);
    for (let i = 0; i < n; i++) input[i] = -1 + (2 * i) / (n - 1);
    const out = resampleTo16kInt16(input, 48000);
    expect(out.length).toBe(160); // 10ms @ 16kHz
    for (let i = 1; i < out.length; i++) {
      expect(out[i]).toBeGreaterThanOrEqual(out[i - 1]);
    }
  });
});
