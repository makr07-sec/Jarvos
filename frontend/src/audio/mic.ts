// Live microphone amplitude for the reactive ring (design: ring tracks mic
// input at 60fps during Listening). Also the mic-availability probe — the
// spec requires mic-unavailable to be a first-class, explained state.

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

export async function startMicMonitor(deviceId?: string): Promise<MicMonitor> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new MicUnavailableError("No microphone access in this environment.");
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: deviceId ? { deviceId: { exact: deviceId } } : true,
    });
  } catch (e) {
    const err = e as DOMException;
    if (err.name === "NotAllowedError") {
      throw new MicUnavailableError(
        "Microphone access is blocked — allow it in your system privacy settings.",
      );
    }
    if (err.name === "NotFoundError" || err.name === "OverconstrainedError") {
      throw new MicUnavailableError("No microphone found — plug one in and try again.");
    }
    throw new MicUnavailableError("Couldn't open the microphone.");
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
