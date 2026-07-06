// Wake-word listener: a continuous on-device recognition pass scanning for
// the configured phrase (spec §3 MVP). Runs only while the orb is Idle and
// re-arms itself; where the webview has no recognizer, the global hotkey is
// the activation path and Settings says so.

export interface WakeWordListener {
  stop(): void;
}

function recognizerCtor(): { new (): SpeechRecognition } | undefined {
  if (typeof window === "undefined") return undefined;
  const w = window as unknown as Record<string, { new (): SpeechRecognition } | undefined>;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

export function wakeWordAvailable(): boolean {
  return recognizerCtor() !== undefined;
}

export function startWakeWordListener(
  phrase: string,
  lang: string,
  onWake: () => void,
): WakeWordListener {
  const Ctor = recognizerCtor();
  if (!Ctor) return { stop: () => {} };

  let stopped = false;
  let rec: SpeechRecognition | null = null;
  const needle = phrase.trim().toLowerCase();

  const arm = () => {
    if (stopped || !needle) return;
    rec = new Ctor();
    rec.lang = lang || "en";
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (ev) => {
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        if (ev.results[i][0].transcript.toLowerCase().includes(needle)) {
          rec?.abort();
          onWake();
          return;
        }
      }
    };
    rec.onerror = () => {
      /* onend re-arms */
    };
    rec.onend = () => {
      if (!stopped) setTimeout(arm, 400);
    };
    try {
      rec.start();
    } catch {
      // Recognizer already active — retry shortly.
      setTimeout(arm, 1000);
    }
  };
  arm();

  return {
    stop() {
      stopped = true;
      rec?.abort();
    },
  };
}
