// On-device wake-word engine, implemented natively in src-tauri (openWakeWord
// pipeline run via `ort` + `cpal` — src-tauri/src/wakeword.rs) and driven
// from here through Tauri commands/events. Mirrors audio/stt.ts's local-tier
// shape (its own `invokeCmd` helper, `isTauri` imported from platform.ts).
//
// There's no browser-preview equivalent: the Web Speech heuristic this
// replaced never actually worked inside the Tauri webview anyway (WebView2
// has no SpeechRecognition), and Web Speech recognizers can be cloud-backed
// in some browsers — a latent violation of "voice never leaves the machine"
// (features.md §13). The global hotkey remains the activation path outside
// the desktop app.
//
// openWakeWord ships one trained acoustic model per phrase, not a
// phrase-independent recognizer, so only a fixed catalog of phrases is
// detectable — `checkWakeWordPhrase` lets Settings surface that limitation
// (spec §12's open question on custom-phrase support, resolved: no).

import { isTauri } from "../platform/platform";

export interface WakeWordListener {
  stop(): void;
}

export interface WakeWordPhraseStatus {
  supported: boolean;
  modelInstalled: boolean;
  candidates: string[];
}

async function invokeCmd<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export function wakeWordAvailable(): boolean {
  return isTauri();
}

/** Checks the configured phrase against the engine's fixed phrase catalog
 *  and whether that phrase's model files are installed — Settings uses this
 *  to surface the "arbitrary phrases aren't supported" limitation instead of
 *  the wake word silently never firing. */
export async function checkWakeWordPhrase(phrase: string): Promise<WakeWordPhraseStatus> {
  if (!isTauri()) return { supported: false, modelInstalled: false, candidates: [] };
  try {
    return await invokeCmd<WakeWordPhraseStatus>("wakeword_check_phrase", { phrase });
  } catch {
    return { supported: false, modelInstalled: false, candidates: [] };
  }
}

export function startWakeWordListener(
  phrase: string,
  _lang: string,
  onWake: () => void,
): WakeWordListener {
  if (!isTauri() || !phrase.trim()) return { stop: () => {} };

  let stopped = false;
  let unlisten: (() => void) | undefined;

  const stopEngine = () => {
    void invokeCmd("wakeword_stop").catch(() => {});
  };

  void import("@tauri-apps/api/event")
    .then(({ listen }) =>
      listen("jarvos://wake-detected", () => {
        if (stopped) return;
        // One-shot per activation, like the old recognizer's self-abort —
        // the caller (useJarvos / Settings' test button) re-arms a fresh
        // listener when it wants to listen again.
        stopped = true;
        stopEngine();
        onWake();
      }),
    )
    .then((fn) => {
      if (stopped) {
        fn();
        return;
      }
      unlisten = fn;
    });

  void invokeCmd("wakeword_start", { phrase }).catch((e: unknown) => {
    console.error("wake word engine:", e); // i18n-ignore: developer console
  });

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      unlisten?.();
      stopEngine();
    },
  };
}
