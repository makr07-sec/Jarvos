// Turns a sentence into sound: German with JarvOS's own voice
// (src-tauri/src/speech/voice.rs), English with a voice of Windows. Without a
// voice, or with spoken replies turned off, the sentence is shown for as long
// as it takes to read.

import { speak, ttsEngineKind } from "../audio/tts";
import type { VoiceLang } from "../i18n/voice";
import type { Clip } from "./speaker";

const READ_MS_PER_CHAR = 60;
const READ_MIN_MS = 1_200;

/** Nothing to hear, but the caption stays up long enough. */
export function silentClip(text: string): Clip {
  let settle: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const total = Math.max(READ_MIN_MS, text.length * READ_MS_PER_CHAR);
  let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(settle, total);
  return {
    level: 0,
    done,
    pause: () => {
      clearTimeout(timer);
      timer = undefined;
    },
    resume: () => {
      timer ??= setTimeout(settle, total);
    },
    stop: () => {
      clearTimeout(timer);
      settle();
    },
  };
}

function englishClip(text: string, voice: string): Clip {
  const playback = speak(text, voice, "en-GB");
  return {
    get level() {
      return playback.level;
    },
    done: playback.done,
    pause: () => window.speechSynthesis?.pause(),
    resume: () => window.speechSynthesis?.resume(),
    stop: () => {
      window.speechSynthesis?.resume();
      playback.cancel();
    },
  };
}

export class Player {
  private ctx: AudioContext | null = null;
  private meter: AnalyserNode | null = null;
  private readonly shape = new Uint8Array(256);

  constructor(private readonly german: (text: string) => Promise<ArrayBuffer>) {}

  /** One sentence, ready to start. Never fails: a sentence that can't be
   *  spoken is shown. */
  async prepare(text: string, lang: VoiceLang, voice: { on: boolean; english: string }): Promise<() => Clip> {
    if (!voice.on) return () => silentClip(text);
    if (lang === "en") return ttsEngineKind() === "none" ? () => silentClip(text) : () => englishClip(text, voice.english);
    try {
      const wav = await this.german(text);
      return wav.byteLength === 0 ? () => silentClip(text) : await this.prepareSound(wav);
    } catch {
      return () => silentClip(text);
    }
  }

  /** A finished WAV; rejects when it can't be played. */
  async prepareSound(wav: ArrayBuffer): Promise<() => Clip> {
    const sound = await this.context().decodeAudioData(wav);
    return () => this.play(sound);
  }

  /** Two soft notes: JarvOS is listening. */
  chime(): void {
    const ctx = this.context();
    void ctx.resume();
    [660, 990].forEach((hz, i) => {
      const at = ctx.currentTime + i * 0.09;
      const tone = ctx.createOscillator();
      const volume = ctx.createGain();
      tone.frequency.value = hz;
      volume.gain.setValueAtTime(0, at);
      volume.gain.linearRampToValueAtTime(0.06, at + 0.015);
      volume.gain.exponentialRampToValueAtTime(0.0005, at + 0.16);
      tone.connect(volume).connect(ctx.destination);
      tone.start(at);
      tone.stop(at + 0.18);
    });
  }

  close(): void {
    if (this.ctx && this.ctx.state !== "closed") void this.ctx.close();
    this.ctx = null;
    this.meter = null;
  }

  private context(): AudioContext {
    this.ctx ??= new AudioContext();
    return this.ctx;
  }

  private play(sound: AudioBuffer): Clip {
    const ctx = this.context();
    void ctx.resume();
    if (!this.meter) {
      this.meter = ctx.createAnalyser();
      this.meter.fftSize = 512;
      this.meter.connect(ctx.destination);
    }
    const meter = this.meter;
    const source = ctx.createBufferSource();
    source.buffer = sound;
    source.connect(meter);
    const done = new Promise<void>((resolve) => {
      source.onended = () => resolve();
    });
    source.start();
    const shape = this.shape;
    return {
      get level() {
        meter.getByteTimeDomainData(shape);
        const sum = shape.reduce((s, v) => s + ((v - 128) / 128) ** 2, 0);
        return Math.min(1, Math.sqrt(sum / shape.length) * 4);
      },
      done,
      pause: () => void ctx.suspend(),
      resume: () => void ctx.resume(),
      stop: () => {
        source.stop();
        // A stopped source only ends while the clock runs.
        void ctx.resume();
      },
    };
  }
}
