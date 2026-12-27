// On-device speech-to-text behind an engine interface so runtimes can be
// swapped (spec §4: capabilities are adapters). Three tiers, tried in order:
// 1. Local — a bundled whisper.cpp binary via a Tauri command (src-tauri/src/
//    stt.rs). Genuinely on-device: audio never leaves this process. Closes
//    the network-egress gap the Web Speech tier can't guarantee (PRIVACY.md).
// 2. Web Speech — the webview's platform recognizer, used only where the
//    local engine isn't installed.
// 3. Neither: the orchestrator (useJarvos) falls back to typed input (spec:
//    keyboard fallback) and Settings explains the limitation.

import { isTauri } from "../platform/platform";
import { tr, type Tr } from "../i18n/ui";
import { Endpoint } from "./endpoint";
import { openMicrophone } from "./mic";

export interface SttSession {
  /** Resolves with the final transcript ("" = nothing intelligible). */
  result: Promise<string>;
  /** The language the recognizer heard ("de", "en", ...), once `result`
   *  resolved; null when it doesn't report one. */
  language(): string | null;
  /** Force end-of-speech now (push-to-talk release). */
  stop(): void;
  /** Cancel without a result (dismiss). */
  abort(): void;
}

export type SttEngineKind = "local" | "web-speech" | "none";

export interface SttEngine {
  readonly available: boolean;
  readonly kind: SttEngineKind;
  /** `lang` is a language code, or "auto" (English or German, detected per
   *  command). The session ends by itself once the user has finished talking;
   *  while `mayEnd` says no, only stop() ends it. */
  start(lang: string, mayEnd?: () => boolean): SttSession;
}

async function invokeCmd<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

// ---------- tier 2: Web Speech (webview recognizer) ----------

function recognizerCtor(): { new (): SpeechRecognition } | undefined {
  if (typeof window === "undefined") return undefined;
  const w = window as unknown as Record<string, { new (): SpeechRecognition } | undefined>;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

export class WebSpeechSttEngine implements SttEngine {
  readonly kind: SttEngineKind = "web-speech";

  get available(): boolean {
    return recognizerCtor() !== undefined;
  }

  start(lang: string): SttSession {
    const Ctor = recognizerCtor();
    if (!Ctor) throw new Error(tr("Speech recognition is not available in this webview.", "In dieser Webview gibt es keine Spracherkennung."));
    const rec = new Ctor();
    // "auto": the browser recognizer can't detect the language, so it listens
    // in the system's; useJarvos guesses the language from the words.
    rec.lang = lang === "auto" ? navigator.language || "en" : lang || "en";
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    let finalText = "";
    let aborted = false;
    let settle: (text: string) => void;
    const result = new Promise<string>((resolve) => {
      settle = resolve;
    });

    rec.onresult = (ev) => {
      let text = "";
      for (let i = 0; i < ev.results.length; i++) {
        text += ev.results[i][0].transcript;
      }
      finalText = text.trim();
    };
    rec.onerror = () => {
      // "no-speech" and friends resolve as empty — the pipeline maps that to
      // the "Didn't catch that" Error state (§6.3).
      if (!aborted) settle(finalText);
    };
    rec.onend = () => {
      settle(aborted ? "" : finalText);
    };
    rec.start();

    return {
      result,
      language: () => null,
      stop: () => rec.stop(),
      abort: () => {
        aborted = true;
        rec.abort();
      },
    };
  }
}

// ---------- tier 1: Local (Tauri: whisper.cpp) ----------

interface SttStatusPayload {
  available: boolean;
  engine: string;
  detail: string;
}

interface SttTranscript {
  text: string;
  /** What whisper.cpp detected (or was told), e.g. "de"; null if unknown. */
  language: string | null;
}

const SAMPLE_TARGET_HZ = 16000;

/** Linear-interpolation resample to 16kHz mono Int16 PCM — the sample rate
 *  whisper.cpp's models expect. Pure function (no DOM APIs) so it's unit
 *  testable directly; exported for that reason. */
export function resampleTo16kInt16(input: Float32Array, inputRate: number): Int16Array {
  const clamp = (s: number) => Math.max(-32768, Math.min(32767, Math.round(s * 32767)));
  if (input.length === 0) return new Int16Array(0);
  if (inputRate === SAMPLE_TARGET_HZ) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) out[i] = clamp(input[i]);
    return out;
  }
  const ratio = inputRate / SAMPLE_TARGET_HZ;
  const outLength = Math.max(0, Math.floor(input.length / ratio));
  const out = new Int16Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcIdx = i * ratio;
    const i0 = Math.floor(srcIdx);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const frac = srcIdx - i0;
    out[i] = clamp(input[i0] + (input[i1] - input[i0]) * frac);
  }
  return out;
}

class LocalSttEngine implements SttEngine {
  readonly kind: SttEngineKind = "local";
  private status: SttStatusPayload = { available: false, engine: "unavailable", detail: "" };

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
      this.status = await invokeCmd<SttStatusPayload>("stt_status");
    } catch {
      this.status = {
        available: false,
        engine: "unavailable",
        detail: tr("Couldn't reach the desktop shell.", "Die Desktop-App antwortet nicht."),
      };
    }
  }

  start(lang: string, mayEnd: () => boolean = () => true): SttSession {
    if (!this.available) throw new Error(tr("The local speech recognizer is not installed.", "Die lokale Spracherkennung ist nicht installiert."));

    let settle: (text: string) => void = () => {};
    const result = new Promise<string>((resolve) => {
      settle = resolve;
    });
    let heard: string | null = null;

    let stopped = false;
    let cancelled = false;
    let ctxSampleRate = SAMPLE_TARGET_HZ;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let processor: ScriptProcessorNode | null = null;
    const chunks: Float32Array[] = [];
    const endpoint = new Endpoint();

    const cleanupAudio = () => {
      processor?.disconnect();
      processor = null;
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      if (ctx && ctx.state !== "closed") void ctx.close();
      ctx = null;
    };

    const finish = async () => {
      cleanupAudio();
      if (cancelled) {
        settle("");
        return;
      }
      const totalLen = chunks.reduce((n, c) => n + c.length, 0);
      if (totalLen === 0) {
        settle("");
        return;
      }
      const merged = new Float32Array(totalLen);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.length;
      }
      const pcm16 = resampleTo16kInt16(merged, ctxSampleRate);
      const bytes = Array.from(new Uint8Array(pcm16.buffer));
      try {
        const out = await invokeCmd<SttTranscript>("stt_transcribe", {
          pcm: bytes,
          sampleRate: SAMPLE_TARGET_HZ,
          lang,
        });
        heard = out.language;
        settle(out.text.trim());
      } catch {
        // Local engine failed mid-session (binary/model went missing, the
        // process errored, …) — "" maps to the same "Didn't catch that"
        // path as any other empty result (spec §6.3), not a distinct error
        // surface SttSession has no channel for.
        settle("");
      }
    };

    const stop = () => {
      if (stopped || cancelled) return;
      stopped = true;
      void finish();
    };

    void (async () => {
      try {
        stream = await openMicrophone(true);
      } catch {
        settle("");
        return;
      }
      if (stopped || cancelled) {
        cleanupAudio();
        return;
      }
      ctx = new AudioContext();
      ctxSampleRate = ctx.sampleRate;
      const source = ctx.createMediaStreamSource(stream);
      // ScriptProcessorNode must reach a live destination to fire
      // onaudioprocess in some webviews; route through a silent gain so the
      // mic never plays back out loud (no feedback/echo).
      const silent = ctx.createGain();
      silent.gain.value = 0;
      processor = ctx.createScriptProcessor(4096, 1, 1);
      processor.onaudioprocess = (e) => {
        const sound = new Float32Array(e.inputBuffer.getChannelData(0));
        chunks.push(sound);
        if (mayEnd() && endpoint.feed(sound, ctxSampleRate)) stop();
      };
      source.connect(processor);
      processor.connect(silent);
      silent.connect(ctx.destination);
    })();

    return {
      result,
      language: () => heard,
      stop,
      abort: () => {
        if (stopped || cancelled) return;
        cancelled = true;
        void finish();
      },
    };
  }
}

// ---------- composite engine (what the rest of the app imports) ----------

const webSpeech = new WebSpeechSttEngine();
const local = new LocalSttEngine();

/** Resolves once the local-engine probe completes — await for a reliable
 *  read of `sttEngine.available`/`kind` right after startup. */
export const sttEngineReady: Promise<void> = local.refresh();

export const sttEngine: SttEngine = {
  get kind(): SttEngineKind {
    if (local.available) return "local";
    if (webSpeech.available) return "web-speech";
    return "none";
  },
  get available(): boolean {
    return local.available || webSpeech.available;
  },
  start(lang: string, mayEnd?: () => boolean): SttSession {
    return local.available ? local.start(lang, mayEnd) : webSpeech.start(lang);
  },
};

/** Human label for Settings → About / diagnostics (docs/API.md). */
export function sttEngineLabel(t: Tr = tr): string {
  switch (sttEngine.kind) {
    case "local":
      return t("On-device (whisper.cpp)", "Auf dem Gerät (whisper.cpp)");
    case "web-speech":
      return t("Browser speech recognizer", "Spracherkennung des Browsers");
    default:
      return t("Unavailable — typed input only", "Nicht verfügbar – nur Tippen");
  }
}
