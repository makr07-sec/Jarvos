// Spoken replies via the platform speech synthesizer (on-device voices).
// Exposes a coarse output envelope for the Speaking-state ring: word-boundary
// events pulse the level, which decays between words — mirroring how the
// design reference drives the ring during Speaking.

export interface TtsPlayback {
  /** Current envelope level 0..1; read every frame while Speaking. */
  readonly level: number;
  done: Promise<void>;
  cancel(): void;
}

export function ttsAvailable(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

export function listVoices(): SpeechSynthesisVoice[] {
  if (!ttsAvailable()) return [];
  return window.speechSynthesis.getVoices();
}

export function speak(text: string, voiceName: string, lang: string): TtsPlayback {
  if (!ttsAvailable() || !text.trim()) {
    return { level: 0, done: Promise.resolve(), cancel: () => {} };
  }
  const synth = window.speechSynthesis;
  synth.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  if (lang) utter.lang = lang;
  const voice = listVoices().find((v) => v.name === voiceName);
  if (voice) utter.voice = voice;

  let level = 0;
  let decay: ReturnType<typeof setInterval> | undefined;
  let settle: () => void;
  const done = new Promise<void>((resolve) => {
    settle = resolve;
  });

  const finish = () => {
    if (decay) clearInterval(decay);
    level = 0;
    settle();
  };

  decay = setInterval(() => {
    level = Math.max(0, level - 0.08);
  }, 33);
  utter.onboundary = () => {
    level = 0.55 + Math.random() * 0.45;
  };
  utter.onstart = () => {
    level = 0.7;
  };
  utter.onend = finish;
  utter.onerror = finish;
  synth.speak(utter);

  return {
    get level() {
      return level;
    },
    done,
    cancel: () => {
      synth.cancel();
      finish();
    },
  };
}
