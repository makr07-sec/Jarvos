// Live microphone amplitude for the reactive ring (design: ring tracks mic
// input at 60fps during Listening). Also the mic-availability probe — the
// spec requires mic-unavailable to be a first-class, explained state.

import { tr } from "../i18n/ui";

export interface MicMonitor {
  /** Current smoothed level, 0..1. Safe to read every frame. */
  readonly level: number;
  stop(): void;
}

export class MicUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MicUnavailableError";
  }
}

/** Why getUserMedia failed, as a sentence the user can act on. */
export function microphoneError(e: unknown): MicUnavailableError {
  const err = e as DOMException;
  if (err.name === "NotAllowedError") {
    return new MicUnavailableError(
      tr(
        "Microphone access is blocked — allow it in your system privacy settings.",
        "Der Mikrofonzugriff ist gesperrt – erlaube ihn in den Datenschutzeinstellungen deines Systems.",
      ),
    );
  }
  if (err.name === "NotFoundError" || err.name === "OverconstrainedError") {
    return new MicUnavailableError(tr("No microphone found — plug one in and try again.", "Kein Mikrofon gefunden – schliess eines an und versuch es nochmals."));
  }
  return new MicUnavailableError(tr("Couldn't open the microphone.", "Das Mikrofon liess sich nicht öffnen."));
}

export async function startMicMonitor(deviceId?: string): Promise<MicMonitor> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new MicUnavailableError(tr("No microphone access in this environment.", "Hier gibt es keinen Zugriff auf ein Mikrofon."));
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: deviceId ? { deviceId: { exact: deviceId } } : true,
    });
  } catch (e) {
    throw microphoneError(e);
  }

  const ctx = new AudioContext();
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  analyser.smoothingTimeConstant = 0.6;
  source.connect(analyser);
  const buf = new Uint8Array(analyser.fftSize);

  const monitor = {
    _level: 0,
    get level() {
      analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) {
        const v = (buf[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / buf.length);
      // Perceptual boost: speech RMS rarely exceeds ~0.3.
      this._level = Math.min(1, rms * 3.5);
      return this._level;
    },
    stop() {
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close();
    },
  };
  return monitor;
}

export async function listAudioDevices(): Promise<{ inputs: MediaDeviceInfo[]; outputs: MediaDeviceInfo[] }> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) {
    return { inputs: [], outputs: [] };
  }
  const devices = await navigator.mediaDevices.enumerateDevices();
  return {
    inputs: devices.filter((d) => d.kind === "audioinput"),
    outputs: devices.filter((d) => d.kind === "audiooutput"),
  };
}
