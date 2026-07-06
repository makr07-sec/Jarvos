// On-device speech-to-text behind an engine interface so runtimes can be
// swapped (spec §4: capabilities are adapters). The Web Speech engine uses the
// platform recognizer where the webview provides one; when no recognizer
// exists the orchestrator falls back to typed input (spec: keyboard fallback)
// and Settings explains the limitation.

export interface SttSession {
  /** Resolves with the final transcript ("" = nothing intelligible). */
  result: Promise<string>;
  /** Force end-of-speech now (push-to-talk release). */
  stop(): void;
  /** Cancel without a result (dismiss). */
  abort(): void;
}

export interface SttEngine {
  readonly available: boolean;
  start(lang: string): SttSession;
}

function recognizerCtor(): { new (): SpeechRecognition } | undefined {
  if (typeof window === "undefined") return undefined;
  const w = window as unknown as Record<string, { new (): SpeechRecognition } | undefined>;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

export class WebSpeechSttEngine implements SttEngine {
  get available(): boolean {
    return recognizerCtor() !== undefined;
  }

  start(lang: string): SttSession {
    const Ctor = recognizerCtor();
    if (!Ctor) throw new Error("Speech recognition is not available in this webview.");
    const rec = new Ctor();
    rec.lang = lang || "en";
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
      stop: () => rec.stop(),
      abort: () => {
        aborted = true;
        rec.abort();
      },
    };
  }
}

export const sttEngine: SttEngine = new WebSpeechSttEngine();
