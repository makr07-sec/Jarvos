// Session orchestrator: drives the 9-state orb engine through the full loop
// wake → listen → transcribe → resolve (local LLM) → dispatch/confirm → speak.
// Timing constants mirror the design reference (handoff/Design/JarvOS App.dc.html).

import { useCallback, useEffect, useRef, useState } from "react";
import type { Config, ConnectorCall, DispatchResult, IntentDecision, OrbState, PendingAction, Skill } from "../types";
import { DEFAULT_CONFIG } from "../types";
import { OrbMachine } from "./orbMachine";
import { decide, parseConfirmation } from "../llm/intent";
import type { ClarifyContext } from "../llm/ollama";
import { resolveCommand } from "../llm/brain";
import { executeStep } from "../dispatch/dispatch";
import { startMicMonitor, MicUnavailableError, type MicMonitor } from "../audio/mic";
import { sttEngine, sttEngineReady, type SttSession } from "../audio/stt";
import { speak, type TtsPlayback } from "../audio/tts";
import { startWakeWordListener, wakeWordAvailable, type WakeWordListener } from "../audio/wakeword";
import { useTalk } from "../conversation/useTalk";
import type { Question } from "../conversation/talk";
import { guessLang, startLang, voiceLang, voiceText, type VoiceLang } from "../i18n/voice";
import {
  hideOverlay,
  isTauri,
  loadConfig,
  loadSkills,
  logToFile,
  notifyFailure,
  onSettingsChanged,
  onShellEvent,
  saveInboxNote,
  searchNotes,
  connectorCall,
} from "../platform/platform";

const WAKE_SETTLE_MS = 620;
const SUCCESS_HOLD_MS = 1100;
const ERROR_HOLD_MS = 2600;
const LISTEN_TIMEOUT_MS = 9000;
const AWAITING_TIMEOUT_MS = 14000;
const THINKING_HINT_MS = 4000;
const HIDE_AFTER_IDLE_MS = 900;
/** A spoken answer (time, date) stays readable this long after it is said. */
const ANSWER_HOLD_MS = 4000;
/** A longer answer (from Claude) stays up long enough to read. */
const ANSWER_MS_PER_CHAR = 60;
const ANSWER_HOLD_MAX_MS = 15_000;

function navigatorLanguage(): string {
  return typeof navigator !== "undefined" ? navigator.language : "en";
}

export function answerHoldMs(speech: string): number {
  return Math.min(ANSWER_HOLD_MAX_MS, Math.max(ANSWER_HOLD_MS, speech.length * ANSWER_MS_PER_CHAR));
}

interface AwaitingContext {
  mode: "confirm" | "clarify";
  question: string;
  original: string;
  /** What runs after a spoken "yes" (mode = "confirm"). */
  steps?: PendingAction[];
  speech?: string;
  /** Or a request to the custom connection. */
  connector?: ConnectorCall;
}

export interface JarvosView {
  orb: OrbState;
  caption: string;
  echo: string;
  hintVisible: boolean;
  micUnavailable: string | null;
  /** True when no speech recognizer exists — typed fallback input is shown. */
  typedFallback: boolean;
  awaitingTyped: boolean;
  /** A yes/no question of the conversation, with what exactly would be done. */
  question: Question | null;
  config: Config;
  /** False while `config` still holds the defaults. */
  settingsRead: boolean;
  skills: Skill[];
}

export interface JarvosActions {
  summon: () => void;
  dismiss: () => void;
  submitTyped: (text: string) => void;
  /** The buttons below `question`. */
  answerQuestion: (yes: boolean) => void;
  /** Click within the orb activates; click-away dismisses (§8.5 + design). */
  clickAt: (xFrac: number, yFrac: number) => void;
  levelSource: () => number;
  reloadSettings: () => Promise<void>;
}

export function useJarvos(): JarvosView & JarvosActions {
  const machineRef = useRef<OrbMachine | null>(null);
  if (machineRef.current === null) machineRef.current = new OrbMachine();
  const machine = machineRef.current;

  const [orb, setOrb] = useState<OrbState>("idle");
  const [caption, setCaption] = useState("");
  const [echo, setEcho] = useState("");
  const [hintVisible, setHintVisible] = useState(true);
  const [micUnavailable, setMicUnavailable] = useState<string | null>(null);
  const [awaitingTyped, setAwaitingTyped] = useState(false);
  const [config, setConfig] = useState<Config>(DEFAULT_CONFIG);
  /** Until the stored settings are read, `config` holds the defaults: nothing
   *  that shows outside this window (a question, the tray) may go by them. */
  const [settingsRead, setSettingsRead] = useState(false);
  const [skills, setSkills] = useState<Skill[]>([]);
  // Bumped once the local-engine availability probe resolves, purely to
  // force a re-render — `typedFallback` below reads `sttEngine.available`
  // fresh each render rather than being derived state itself.
  const [, setSttReadyTick] = useState(0);

  const configRef = useRef(config);
  const skillsRef = useRef(skills);
  const micRef = useRef<MicMonitor | null>(null);
  const sttRef = useRef<SttSession | null>(null);
  const ttsRef = useRef<TtsPlayback | null>(null);
  const wakeRef = useRef<WakeWordListener | null>(null);
  const awaitingRef = useRef<AwaitingContext | null>(null);
  /** The language of the current command: JarvOS answers in it. */
  const langRef = useRef<VoiceLang>(startLang(DEFAULT_CONFIG.language, navigatorLanguage()));
  /** Set once a command was heard; until then "auto" starts in the system's language. */
  const heardRef = useRef(false);
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const sessionRef = useRef(0);
  /** True while Thinking shows who is being asked ("Asking Claude…"), so the
   *  "Still thinking…" hint doesn't replace it. Reset by every think(). */
  const askingRef = useRef(false);
  // armReply is defined further down: it needs startListening, which needs the
  // handlers below that call it. They reach it through this ref instead.
  const armReplyRef = useRef<() => void>(() => {});

  /** The spoken conversation with Claude (owner only). While it is ready, the
   *  one-command loop below rests: only the wake word and the hotkey are shared. */
  const talk = useTalk(config);
  const talkRef = useRef(talk);
  useEffect(() => {
    talkRef.current = talk;
  });

  const typedFallback = talk.ready ? talk.micProblem !== null : !sttEngine.available;

  useEffect(() => {
    machine.subscribe(setOrb);
  }, [machine]);

  useEffect(() => {
    void sttEngineReady.then(() => setSttReadyTick((n) => n + 1));
  }, []);

  const after = useCallback((ms: number, fn: () => void) => {
    const session = sessionRef.current;
    const id = setTimeout(() => {
      if (sessionRef.current === session) fn();
    }, ms);
    timersRef.current.push(id);
  }, []);

  const clearTimers = useCallback(() => {
    timersRef.current.forEach(clearTimeout);
    timersRef.current = [];
  }, []);

  const reloadSettings = useCallback(async () => {
    const [cfg, sk] = await Promise.all([loadConfig(), loadSkills()]);
    configRef.current = cfg;
    skillsRef.current = sk;
    // A fixed language wins; "auto" keeps whatever the last command was in.
    if (cfg.language !== "auto" || !heardRef.current) langRef.current = startLang(cfg.language, navigatorLanguage());
    setConfig(cfg);
    setSkills(sk);
  }, []);

  useEffect(() => {
    void reloadSettings().finally(() => setSettingsRead(true));
    let cleanup: (() => void) | undefined;
    void onSettingsChanged(() => void reloadSettings()).then((fn) => {
      cleanup = fn;
    });
    return () => cleanup?.();
  }, [reloadSettings]);

  const levelSource = useCallback((): number => {
    if (talkRef.current.ready) return talkRef.current.level();
    const state = machineRef.current?.state;
    if (state === "speaking") return ttsRef.current?.level ?? 0;
    if (state === "listening" || state === "awaiting") return micRef.current?.level ?? 0;
    return 0;
  }, []);

  // ---------- session teardown ----------

  const stopAudio = useCallback(() => {
    sttRef.current?.abort();
    sttRef.current = null;
    ttsRef.current?.cancel();
    ttsRef.current = null;
  }, []);

  const returnToIdle = useCallback(
    (hide: boolean) => {
      clearTimers();
      sessionRef.current++;
      stopAudio();
      awaitingRef.current = null;
      setAwaitingTyped(false);
      setCaption("");
      setEcho("");
      setHintVisible(true);
      machine.dismiss();
      if (hide && isTauri()) {
        after(HIDE_AFTER_IDLE_MS, () => void hideOverlay());
      }
    },
    [after, clearTimers, machine, stopAudio],
  );

  const dismiss = useCallback(() => {
    if (talkRef.current.ready) {
      talkRef.current.dismiss();
      return;
    }
    if (machine.state === "idle") {
      if (isTauri()) void hideOverlay();
      return;
    }
    returnToIdle(true);
  }, [machine, returnToIdle]);

  // ---------- error / success settles ----------

  const toError = useCallback(
    (message: string, thenAwait?: AwaitingContext) => {
      machine.transition("error");
      setCaption(message);
      setEcho("");
      if (isTauri()) void notifyFailure(message);
      if (isTauri()) void logToFile(message);
      if (configRef.current.tts_enabled) {
        // Spoken so a hands-free failure is never silent; the orb stays in the
        // red Error state (Speaking is reserved for successful replies).
        ttsRef.current = speak(message, configRef.current.tts_voice, voiceText(langRef.current).locale);
      }
      if (thenAwait) {
        after(ERROR_HOLD_MS, () => {
          awaitingRef.current = thenAwait;
          machine.transition("awaiting");
          setCaption(thenAwait.question);
          armReplyRef.current();
        });
      } else {
        after(ERROR_HOLD_MS, () => returnToIdle(true));
      }
    },
    [after, machine, returnToIdle],
  );

  const toSuccess = useCallback(
    (doneCaption: string, holdMs: number = SUCCESS_HOLD_MS) => {
      machine.transition("success");
      setCaption(doneCaption);
      after(holdMs, () => returnToIdle(true));
    },
    [after, machine, returnToIdle],
  );

  // ---------- execution ----------

  /** Shared tail of every action: error, or speak the line and succeed.
   *  An answer passes itself as `doneCaption` so it stays on screen. */
  const finishAction = useCallback(
    (
      session: number,
      result: DispatchResult,
      speech: string,
      done?: { caption: string; holdMs?: number },
    ) => {
      if (sessionRef.current !== session) return;
      const t = voiceText(langRef.current);
      if (!result.ok) {
        toError(result.error ?? t.didntWork);
        return;
      }
      const settle = done ?? { caption: t.done };
      if (configRef.current.tts_enabled && speech) {
        machine.transition("speaking");
        setCaption(speech);
        const playback = speak(speech, configRef.current.tts_voice, t.locale);
        ttsRef.current = playback;
        void playback.done.then(() => {
          if (sessionRef.current !== session) return;
          if (machine.state === "speaking") toSuccess(settle.caption, settle.holdMs);
        });
      } else {
        toSuccess(settle.caption, settle.holdMs);
      }
    },
    [machine, toError, toSuccess],
  );

  /** Runs the steps in order; the first failure stops the rest and names
   *  the step. Dismissing the orb mid-way (new session) stops it too. */
  const runSteps = useCallback(
    (steps: PendingAction[], speech: string) => {
      machine.transition("executing");
      setEcho("");
      const session = sessionRef.current;
      const t = voiceText(langRef.current);
      void (async () => {
        for (let i = 0; i < steps.length; i++) {
          if (sessionRef.current !== session) return;
          const step = steps[i];
          const label = step.skill ? step.skill.name : step.target;
          const verb = step.action_type === "run_script" ? "run" : "open";
          setCaption(
            steps.length > 1
              ? t.stepProgress(verb, label, i + 1, steps.length)
              : t.inProgress(verb, label),
          );
          let result: DispatchResult;
          try {
            result = await executeStep(step, undefined, langRef.current);
          } catch (e) {
            // A throw must not leave the orb stuck in Executing.
            result = { ok: false, error: e instanceof Error ? e.message : t.didntWork };
          }
          if (!result.ok) {
            const reason = result.error ?? t.didntWork;
            const error = steps.length > 1 ? t.stepFailed(i + 1, label, reason) : reason;
            finishAction(session, { ok: false, error }, speech);
            return;
          }
        }
        finishAction(session, { ok: true }, speech);
      })();
    },
    [finishAction, machine],
  );

  /** A spoken answer (time, date): nothing to dispatch, the line stays up. */
  const runAnswer = useCallback(
    (speech: string) => {
      machine.transition("executing");
      setEcho("");
      finishAction(sessionRef.current, { ok: true }, speech, { caption: speech, holdMs: answerHoldMs(speech) });
    },
    [finishAction, machine],
  );

  const runNote = useCallback(
    (note: Extract<IntentDecision, { type: "note" }>) => {
      machine.transition("executing");
      const t = voiceText(langRef.current);
      setCaption(t.savingNote);
      setEcho("");
      const session = sessionRef.current;
      void saveInboxNote(note.text).then((result) => {
        if (sessionRef.current !== session) {
          // The orb moved on, but the request already went out: don't hide a rejection,
          // even if a newer session has the overlay open.
          if (!result.ok) void notifyFailure(result.error ?? t.noteNotSaved, true);
          return;
        }
        finishAction(session, result, note.speech);
      });
    },
    [finishAction, machine],
  );

  /** "What do my notes say about ...": read-only, so a late answer is dropped. */
  const runRecall = useCallback(
    (query: string) => {
      machine.transition("executing");
      setEcho("");
      const t = voiceText(langRef.current);
      setCaption(t.searchingNotes);
      const session = sessionRef.current;
      void searchNotes(query)
        .then(({ hits, locked }) => {
          if (sessionRef.current !== session) return;
          const speech = hits.length
            ? t.foundInNotes(hits)
            : locked
              ? t.onlyLockedNotes
              : t.nothingInNotes(query);
          finishAction(session, { ok: true }, speech, { caption: speech, holdMs: answerHoldMs(speech) });
        })
        .catch((e: unknown) => {
          if (sessionRef.current !== session) return;
          toError(e instanceof Error ? e.message : String(e));
        });
    },
    [finishAction, machine, toError],
  );

  /** Ask a yes/no question and wait for the spoken answer. */
  const askConfirm = useCallback(
    (ctx: AwaitingContext) => {
      awaitingRef.current = ctx;
      machine.transition("awaiting");
      setCaption(ctx.question);
      if (configRef.current.tts_enabled) {
        ttsRef.current = speak(ctx.question, configRef.current.tts_voice, voiceText(langRef.current).locale);
      }
      armReplyRef.current();
    },
    [machine],
  );

  /** A request to the custom connection; its answer is spoken and stays up. */
  const runConnector = useCallback(
    (call: ConnectorCall) => {
      machine.transition("executing");
      setEcho("");
      const lang = langRef.current;
      const t = voiceText(lang);
      setCaption(t.askingConnector(configRef.current.connector_name.trim()));
      const session = sessionRef.current;
      void connectorCall({ action: call.action, lang, text: call.text, id: call.id, decision: call.decision })
        .then((reply) => {
          finishAction(session, { ok: true }, reply.speech, { caption: reply.speech, holdMs: answerHoldMs(reply.speech) });
        })
        .catch((e: unknown) => {
          const message = e instanceof Error ? e.message : String(e);
          if (sessionRef.current !== session) {
            // The orb moved on, but a change was already asked for: don't hide that it failed.
            if (call.action === "task" || call.action === "decide") void notifyFailure(message, true);
            return;
          }
          toError(message);
        });
    },
    [finishAction, machine, toError],
  );

  /** "Approve number two": look the item up now, so the question names it,
   *  and decide only after a spoken yes. The orb stays in Thinking. */
  const lookUpDecision = useCallback(
    (call: ConnectorCall, transcript: string) => {
      const lang = langRef.current;
      const t = voiceText(lang);
      askingRef.current = true;
      setCaption(t.askingConnector(configRef.current.connector_name.trim()));
      const session = sessionRef.current;
      void connectorCall({ action: "approvals", lang })
        .then((list) => {
          if (sessionRef.current !== session || machine.state !== "thinking") return;
          const n = call.item ?? 0;
          const item = list.items[n - 1];
          if (!item) {
            toError(t.noSuchItem(n));
            return;
          }
          if (!item.id) {
            toError(t.cantDecideItem(n));
            return;
          }
          askConfirm({
            mode: "confirm",
            question: t.confirmDecision(call.decision ?? "approve", item.title),
            original: transcript,
            connector: { ...call, id: item.id },
          });
        })
        .catch((e: unknown) => {
          if (sessionRef.current !== session || machine.state !== "thinking") return;
          toError(e instanceof Error ? e.message : String(e));
        });
    },
    [askConfirm, machine, toError],
  );

  // ---------- intent resolution ----------

  const applyDecision = useCallback(
    (decision: IntentDecision, transcript: string) => {
      switch (decision.type) {
        case "execute":
          awaitingRef.current = null;
          runSteps(decision.steps, decision.speech);
          break;
        case "answer":
          awaitingRef.current = null;
          runAnswer(decision.speech);
          break;
        case "note":
          awaitingRef.current = null;
          runNote(decision);
          break;
        case "recall":
          awaitingRef.current = null;
          runRecall(decision.query);
          break;
        case "clarify":
          awaitingRef.current = {
            mode: "clarify",
            question: decision.question,
            original: awaitingRef.current?.original ?? transcript,
          };
          machine.transition("awaiting");
          setCaption(decision.question);
          if (configRef.current.tts_enabled) {
            ttsRef.current = speak(decision.question, configRef.current.tts_voice, voiceText(langRef.current).locale);
          }
          armReplyRef.current();
          break;
        case "confirm":
          askConfirm({
            mode: "confirm",
            question: decision.question,
            original: transcript,
            steps: decision.steps,
            speech: decision.speech,
          });
          break;
        case "connector":
          if (decision.call.action === "decide" && !decision.call.id) {
            lookUpDecision(decision.call, transcript);
          } else if (decision.confirm) {
            askConfirm({ mode: "confirm", question: decision.confirm, original: transcript, connector: decision.call });
          } else {
            awaitingRef.current = null;
            runConnector(decision.call);
          }
          break;
        case "error":
          awaitingRef.current = null;
          toError(decision.message);
          break;
      }
    },
    [askConfirm, lookUpDecision, machine, runAnswer, runConnector, runNote, runRecall, runSteps, toError],
  );

  const think = useCallback(
    (transcript: string, context?: ClarifyContext) => {
      machine.transition("thinking");
      const lang = langRef.current;
      const t = voiceText(lang);
      setCaption(t.thinking);
      const session = sessionRef.current;
      askingRef.current = false;
      after(THINKING_HINT_MS, () => {
        if (machine.state === "thinking" && !askingRef.current) setCaption(t.stillThinking);
      });
      resolveCommand(
        transcript,
        skillsRef.current,
        configRef.current,
        context,
        {
          onClaude: () => {
            askingRef.current = true;
            if (sessionRef.current === session && machine.state === "thinking") setCaption(t.askingClaude);
          },
        },
        lang,
      )
        .then((intent) => {
          if (sessionRef.current !== session || machine.state !== "thinking") return;
          applyDecision(decide(intent, skillsRef.current, configRef.current, new Date(), lang), transcript);
        })
        .catch((e: unknown) => {
          if (sessionRef.current !== session || machine.state !== "thinking") return;
          const msg = e instanceof Error ? e.message : String(e);
          toError(msg.includes("fetch") || msg.includes("Ollama") ? t.ollamaDown : msg);
        });
    },
    [after, applyDecision, machine, toError],
  );

  // ---------- transcript handling (fresh command or awaiting reply) ----------

  const handleTranscript = useCallback(
    (text: string, heardLang?: string | null) => {
      const trimmed = text.trim();
      const ctx = awaitingRef.current;
      // The recognizer's language when it reported one, else a guess from the
      // words. A reply to JarvOS's question stays in the question's language.
      if (configRef.current.language === "auto" && trimmed && !ctx) {
        langRef.current = heardLang ? voiceLang(heardLang) : guessLang(trimmed);
        heardRef.current = true;
      }
      const t = voiceText(langRef.current);
      if (!trimmed) {
        toError(t.didntCatch);
        return;
      }
      setEcho(`“${trimmed}”`);
      if (ctx?.mode === "confirm" && (ctx.steps || ctx.connector)) {
        const answer = parseConfirmation(trimmed);
        machine.transition("thinking");
        setCaption("");
        if (answer === "yes") {
          awaitingRef.current = null;
          if (ctx.connector) runConnector(ctx.connector);
          else runSteps(ctx.steps ?? [], ctx.speech ?? "");
        } else if (answer === "no") {
          awaitingRef.current = null;
          machine.dismiss();
          setCaption(t.cancelled);
          setEcho("");
          after(SUCCESS_HOLD_MS, () => returnToIdle(true));
        } else {
          machine.transition("awaiting");
          setCaption(t.yesOrNo(ctx.question));
          armReplyRef.current();
        }
        return;
      }
      if (ctx?.mode === "clarify") {
        const context: ClarifyContext = { question: ctx.question, original: ctx.original };
        awaitingRef.current = null;
        think(trimmed, context);
        return;
      }
      think(trimmed);
    },
    [after, machine, returnToIdle, runConnector, runSteps, think, toError],
  );

  // ---------- listening ----------

  const ensureMic = useCallback(async (): Promise<boolean> => {
    if (micRef.current) return true;
    try {
      micRef.current = await startMicMonitor(configRef.current.mic_device_id || undefined);
      setMicUnavailable(null);
      return true;
    } catch (e) {
      const msg =
        e instanceof MicUnavailableError ? e.message : voiceText(langRef.current).micUnavailable;
      setMicUnavailable(msg);
      return false;
    }
  }, []);

  const startListening = useCallback(
    (asReply: boolean) => {
      if (!asReply) {
        machine.transition("listening");
        setCaption(voiceText(langRef.current).listening);
        setEcho("");
      }
      void ensureMic();
      if (!sttEngine.available) {
        // Keyboard fallback: overlay shows a typed command field.
        setAwaitingTyped(true);
        after(AWAITING_TIMEOUT_MS * 2, () => {
          if (machine.state === "listening" || machine.state === "awaiting") returnToIdle(true);
        });
        return;
      }
      const session = sessionRef.current;
      // JarvOS's own question isn't the user's answer, and with push-to-talk
      // letting go of the key ends the command.
      let mayEnd = asReply ? ttsRef.current === null : !configRef.current.push_to_talk;
      if (asReply) void ttsRef.current?.done.then(() => (mayEnd = true));
      const stt = sttEngine.start(configRef.current.language, () => mayEnd);
      sttRef.current = stt;
      after(asReply ? AWAITING_TIMEOUT_MS : LISTEN_TIMEOUT_MS, () => {
        if (sttRef.current === stt) stt.stop();
      });
      void stt.result.then((text) => {
        if (sessionRef.current !== session || sttRef.current !== stt) return;
        sttRef.current = null;
        if (machine.state !== "listening" && machine.state !== "awaiting") return;
        if (!text && machine.state === "listening" && !awaitingRef.current) {
          // Pure silence timeout at first listen → back to rest (§8.5).
          returnToIdle(true);
          return;
        }
        handleTranscript(text, stt.language());
      });
    },
    [after, ensureMic, handleTranscript, machine, returnToIdle],
  );

  /** Re-arm the mic for an Awaiting reply (§6.2 state 09). */
  const armReply = useCallback(() => {
    startListening(true);
  }, [startListening]);
  useEffect(() => {
    armReplyRef.current = armReply;
  }, [armReply]);

  // ---------- summon ----------

  /** `held`: push to talk, the key is down while they speak. */
  const summon = useCallback((byVoice = false, held = false) => {
    if (talkRef.current.ready) {
      setHintVisible(false);
      talkRef.current.summon(byVoice, held);
      return;
    }
    if (machine.state === "listening") {
      // Second activation while listening = end-of-speech (push-to-talk feel).
      sttRef.current?.stop();
      return;
    }
    if (machine.state !== "idle") return;
    sessionRef.current++;
    clearTimers();
    setHintVisible(false);
    machine.transition("wake");
    setCaption(voiceText(langRef.current).yes);
    setEcho("");
    after(WAKE_SETTLE_MS, () => {
      if (machine.state === "wake") startListening(false);
    });
  }, [after, clearTimers, machine, startListening]);

  const submitTyped = useCallback(
    (text: string) => {
      if (talkRef.current.ready) {
        talkRef.current.typed(text);
        return;
      }
      if (machine.state !== "listening" && machine.state !== "awaiting") return;
      setAwaitingTyped(false);
      handleTranscript(text);
    },
    [handleTranscript, machine],
  );

  const clickAt = useCallback(
    (xFrac: number, yFrac: number) => {
      // Orb sits at (0.5, 0.42); clicks within its glow activate, clicks in
      // the empty field dismiss (§8.5 click-away).
      const dx = xFrac - 0.5;
      const dy = yFrac - 0.42;
      const withinOrb = Math.sqrt(dx * dx + dy * dy) < 0.22;
      if (withinOrb) summon();
      else dismiss();
    },
    [dismiss, summon],
  );

  // ---------- interruption (§8.5: speaking during Thinking/Speaking) ----------

  useEffect(() => {
    if (orb !== "speaking") return;
    const id = setInterval(() => {
      const lvl = micRef.current?.level ?? 0;
      if (lvl > 0.6) {
        ttsRef.current?.cancel();
        ttsRef.current = null;
        if (machine.transition("listening")) {
          setCaption(voiceText(langRef.current).listening);
          setEcho("");
          startListening(true);
        }
      }
    }, 150);
    return () => clearInterval(id);
  }, [orb, machine, startListening]);

  // ---------- wake word (idle only) ----------

  const resting = talk.ready ? !talk.view.open : orb === "idle";
  const noMic = talk.ready ? talk.micProblem : micUnavailable;
  useEffect(() => {
    if (!resting || !config.wake_word_enabled || !wakeWordAvailable()) return;
    if (noMic) return;
    const listener = startWakeWordListener(config.wake_word, config.language, () => {
      summon(true);
    });
    wakeRef.current = listener;
    return () => {
      listener.stop();
      wakeRef.current = null;
    };
  }, [resting, config.wake_word, config.wake_word_enabled, config.language, noMic, summon]);

  // ---------- shell events (global hotkey, tray summon) ----------

  useEffect(() => {
    let cleanup: (() => void) | undefined;
    void onShellEvent({
      onHotkey: (phase) => {
        if (phase === "pressed") {
          summon(false, configRef.current.push_to_talk);
        } else if (phase === "released" && configRef.current.push_to_talk) {
          if (talkRef.current.ready) talkRef.current.finish();
          else sttRef.current?.stop();
        }
      },
      onSummon: () => summon(),
    }).then((fn) => {
      cleanup = fn;
    });
    return () => cleanup?.();
  }, [summon]);

  // ---------- mic probe at startup (mic-unavailable is a first-class state) ----------

  useEffect(() => {
    // The conversation has its own microphone, with echo cancellation.
    if (!settingsRead || talk.ready) return;
    void ensureMic();
    return () => {
      micRef.current?.stop();
      micRef.current = null;
    };
  }, [ensureMic, settingsRead, talk.ready]);

  return {
    orb: talk.ready ? talk.view.orb : orb,
    caption: talk.ready ? talk.view.caption : caption,
    echo: talk.ready ? talk.view.echo : echo,
    hintVisible: talk.ready ? !talk.view.open : hintVisible,
    micUnavailable: noMic,
    typedFallback,
    awaitingTyped: talk.ready ? talk.view.open && talk.micProblem !== null : awaitingTyped,
    question: talk.ready ? talk.view.question : null,
    answerQuestion: talk.answer,
    config,
    settingsRead,
    skills,
    summon,
    dismiss,
    submitTyped,
    clickAt,
    levelSource,
    reloadSettings,
  };
}
