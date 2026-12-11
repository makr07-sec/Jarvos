// Spoken replies via two tiers, tried in order:
// 1. The platform speech synthesizer — restricted to on-device (SAPI/OneCore
//    on Windows) voices only. `SpeechSynthesisVoice.localService` is the
//    spec-defined flag distinguishing a voice backed by the local OS engine
//    from one that requires a remote synthesis service; every voice this
//    tier will ever pick is filtered to `localService === true`. A voice
//    with `localService === false` (e.g. Chrome's networked "Google" voices,
//    or Edge's cloud "Online (Natural)" voices) is never selectable, even if
//    present in `speechSynthesis.getVoices()`. See docs/PRIVACY.md.
// 2. A bundled Piper engine (`src-tauri/src/tts.rs`), used only when tier 1
//    has zero offline voices to offer at all — most Windows installs ship at
//    least one SAPI/OneCore voice, so this tier exists for the installs that
//    don't (see PRIVACY.md). Optional and user-installed: unlike whisper.cpp
//    in `stt.ts` (which the Windows installer bundles), Piper isn't shipped
//    in the official installer.
//
// Exposes a coarse output envelope for the Speaking-state ring: tier 1 pulses
// it on word-boundary events and decays between words; tier 2 drives it from
// the actual synthesized audio via an AnalyserNode — mirroring how the design
// reference drives the ring during Speaking either way.

import { isTauri } from "../platform/platform";
import { tr, type Tr } from "../i18n/ui";

export interface TtsPlayback {
  /** Current envelope level 0..1; read every frame while Speaking. */
  readonly level: number;
  done: Promise<void>;
  cancel(): void;
}

const SILENT_PLAYBACK: TtsPlayback = { level: 0, done: Promise.resolve(), cancel: () => {} };

async function invokeCmd<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export function ttsAvailable(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

/** On-device voices only — remote/networked synthesis voices are excluded. */
export function listVoices(): SpeechSynthesisVoice[] {
  if (!ttsAvailable()) return [];
  return window.speechSynthesis.getVoices().filter((v) => v.localService);
}

/** True once at least one offline system voice is available to speak with. */
export function hasOfflineVoice(): boolean {
  return listVoices().length > 0;
}

// ---------- tier 1: platform speech synthesizer ----------

type VoiceLike = Pick<SpeechSynthesisVoice, "name" | "lang">;

/** The chosen voice when it speaks the reply's language ("de-CH" → any
 *  "de-*"), else the first voice that does, else the chosen voice, else any.
 *  So a German reply gets a German voice even if an English one is chosen. */
export function pickVoice<V extends VoiceLike>(voices: V[], chosenName: string, lang: string): V | undefined {
  const base = lang.toLowerCase().split(/[-_]/)[0];
  const speaks = (v: V) => base !== "" && v.lang.toLowerCase().split(/[-_]/)[0] === base;
  const chosen = voices.find((v) => v.name === chosenName);
  if (chosen && (base === "" || speaks(chosen))) return chosen;
  return voices.find(speaks) ?? chosen ?? voices[0];
}

function speakOs(text: string, voiceName: string, lang: string): TtsPlayback {
  const localVoices = listVoices();
  const synth = window.speechSynthesis;
  synth.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  if (lang) utter.lang = lang;
  utter.voice = pickVoice(localVoices, voiceName, lang) ?? null;

  let level = 0;
  const decay = setInterval(() => {
    level = Math.max(0, level - 0.08);
  }, 33);
  let settle: () => void;
  const done = new Promise<void>((resolve) => {
    settle = resolve;
  });

  const finish = () => {
    clearInterval(decay);
    level = 0;
    settle();
  };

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

// ---------- tier 2: local (Tauri: Piper fallback) ----------

interface TtsStatusPayload {
  available: boolean;
  engine: string;
  detail: string;
}

class LocalTtsEngine {
  private status: TtsStatusPayload = { available: false, engine: "unavailable", detail: "" };

  get available(): boolean {
    return this.status.available;
  }

  get detail(): string {
    return this.status.detail;
  }

  /** Kicks off the (fast, local) availability probe; resolves once known. */
  async refresh(): Promise<void> {
    if (!isTauri()) {
      this.status = { available: false, engine: "unavailable", detail: "" };
      return;
    }
    try {
      this.status = await invokeCmd<TtsStatusPayload>("tts_status");
    } catch {
      this.status = {
        available: false,
        engine: "unavailable",
        detail: tr("Couldn't reach the desktop shell.", "Die Desktop-App antwortet nicht."),
      };
    }
  }
}

const local = new LocalTtsEngine();

/** Resolves once the local-fallback probe completes — await for a reliable
 *  read of `ttsEngineKind()` right after startup. */
export const ttsEngineReady: Promise<void> = local.refresh();

function speakLocal(text: string): TtsPlayback {
  let level = 0;
  let cancelled = false;
  let audio: HTMLAudioElement | null = null;
  let audioCtx: AudioContext | null = null;
  let objectUrl: string | null = null;
  let raf: number | undefined;
  let settle: () => void;
  const done = new Promise<void>((resolve) => {
    settle = resolve;
  });

  const cleanup = () => {
    if (raf !== undefined) cancelAnimationFrame(raf);
    raf = undefined;
    if (audioCtx && audioCtx.state !== "closed") void audioCtx.close();
    audioCtx = null;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
    level = 0;
  };
  const finish = () => {
    cleanup();
    settle();
  };

  void (async () => {
    let bytes: number[];
    try {
      bytes = await invokeCmd<number[]>("tts_speak", { text });
    } catch {
      finish();
      return;
    }
    if (cancelled || bytes.length === 0) {
      finish();
      return;
    }
    const blob = new Blob([new Uint8Array(bytes)], { type: "audio/wav" });
    objectUrl = URL.createObjectURL(blob);
    audio = new Audio(objectUrl);
    audioCtx = new AudioContext();
    const source = audioCtx.createMediaElementSource(audio);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);
    analyser.connect(audioCtx.destination);
    const timeDomain = new Uint8Array(analyser.frequencyBinCount);
    const tick = () => {
      analyser.getByteTimeDomainData(timeDomain);
      let sumSq = 0;
      for (let i = 0; i < timeDomain.length; i++) {
        const v = (timeDomain[i] - 128) / 128;
        sumSq += v * v;
      }
      level = Math.min(1, Math.sqrt(sumSq / timeDomain.length) * 4);
      raf = requestAnimationFrame(tick);
    };
    audio.onplay = () => {
      raf = requestAnimationFrame(tick);
    };
    audio.onended = finish;
    audio.onerror = finish;
    if (cancelled) {
      finish();
      return;
    }
    try {
      await audio.play();
    } catch {
      finish();
    }
  })();

  return {
    get level() {
      return level;
    },
    done,
    cancel: () => {
      cancelled = true;
      audio?.pause();
      finish();
    },
  };
}

// ---------- composite (what the rest of the app calls) ----------

export type TtsEngineKind = "os" | "local" | "none";

export function ttsEngineKind(): TtsEngineKind {
  if (hasOfflineVoice()) return "os";
  if (local.available) return "local";
  return "none";
}

/** Human label for Settings → About / diagnostics (docs/API.md). */
export function ttsEngineLabel(t: Tr = tr): string {
  switch (ttsEngineKind()) {
    case "os":
      return t("System voice (offline)", "Systemstimme (offline)");
    case "local":
      return t("Piper (on-device fallback)", "Piper (Ersatz auf dem Gerät)");
    default:
      return t("Unavailable — spoken replies disabled", "Nicht verfügbar – keine gesprochenen Antworten");
  }
}

export function speak(text: string, voiceName: string, lang: string): TtsPlayback {
  if (!text.trim()) return SILENT_PLAYBACK;
  // A German reply read by an English voice is hard to follow: without a
  // German voice it is shown, not spoken. The bundled Piper voice is English.
  const german = lang.toLowerCase().startsWith("de");
  if (ttsAvailable() && hasOfflineVoice()) {
    if (german && !listVoices().some((v) => v.lang.toLowerCase().startsWith("de"))) return SILENT_PLAYBACK;
    return speakOs(text, voiceName, lang);
  }
  if (local.available && !german) return speakLocal(text);
  // No offline OS voice and no local fallback installed — refuse rather than
  // let the browser fall back to a default (possibly networked) voice
  // outside our control.
  return SILENT_PLAYBACK;
}
