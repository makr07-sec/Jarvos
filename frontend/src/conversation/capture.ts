// The microphone for the conversation: 16 kHz mono with echo cancellation, so
// JarvOS can listen while it speaks. It stays open between conversations, like
// the level meter in audio/mic.ts, and keeps the last two seconds in memory:
// what is said right after the wake word isn't lost.

import { microphoneError } from "../audio/mic";
import { RATE, STEP } from "./ear";

const KEEP = Math.round((2 * RATE) / STEP);
/** No sound at all for this long: the computer slept, or a device is gone. */
const DEAD_MS = 5_000;

export interface Capture {
  /** 0..1 for the orb. */
  readonly level: number;
  /** The last seconds, oldest first. */
  past(): Float32Array[];
  stop(): void;
}

export async function startCapture(
  deviceId: string,
  on: { step: (sound: Float32Array) => void; lost: () => void },
): Promise<Capture> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        // It would turn the microphone up and down for every other program too.
        autoGainControl: false,
      },
    });
  } catch (e) {
    throw microphoneError(e);
  }
  // The browser converts to 16 kHz itself, with a proper filter.
  const ctx = new AudioContext({ sampleRate: RATE });
  const kept: Float32Array[] = [];
  let level = 0;
  let lastStep = performance.now();
  let watch: ReturnType<typeof setInterval> | null = null;
  const stop = () => {
    if (watch !== null) clearInterval(watch);
    stream.getTracks().forEach((t) => t.stop());
    if (ctx.state !== "closed") void ctx.close();
  };
  try {
    await ctx.audioWorklet.addModule(new URL("capture.js", document.baseURI).href);
  } catch (e) {
    stop();
    throw e;
  }
  const node = new AudioWorkletNode(ctx, "jarvos-capture", { numberOfOutputs: 1 });
  node.port.onmessage = (e: MessageEvent<Float32Array>) => {
    const step = e.data;
    lastStep = performance.now();
    kept.push(step);
    if (kept.length > KEEP) kept.shift();
    const rms = Math.sqrt(step.reduce((sum, s) => sum + s * s, 0) / step.length);
    level = Math.max(Math.min(1, rms * 5), level * 0.8);
    on.step(step);
  };
  ctx.createMediaStreamSource(stream).connect(node);
  // Only a connected node runs; it puts out silence.
  node.connect(ctx.destination);
  const lost = () => {
    stop();
    on.lost();
  };
  // Unplugged, or taken over by another program.
  stream.getTracks().forEach((t) => {
    t.onended = lost;
  });
  await ctx.resume();
  watch = setInterval(() => {
    if (performance.now() - lastStep > DEAD_MS) lost();
  }, 1_000);
  return {
    get level() {
      return level;
    },
    past: () => [...kept],
    stop,
  };
}
