// Puts the conversation together for the orb window: microphone, ear, Claude
// and voice. It replaces the one-command loop of state/useJarvos.ts while it
// can be used: with Claude Code as the brain for everything (developer
// options, owner code) and the voice downloaded (docs/ASSISTANT.md).

import { useCallback, useEffect, useRef, useState } from "react";
import type { Config } from "../types";
import { voiceLang, type VoiceLang } from "../i18n/voice";
import { claudeStatus, hideOverlay, isTauri, logToFile, notifyFailure, showOverlay } from "../platform/platform";
import { assistant, onAssistant, speech, speechStatus } from "./bridge";
import { startCapture, type Capture } from "./capture";
import { Ear } from "./ear";
import { Player } from "./player";
import { Speaker } from "./speaker";
import { remember } from "./speed";
import { Talk, type TalkView } from "./talk";

const LANG_KEY = "jarvos.talk.lang";
const MIC_RETRY_MS = 4_000;

/** Is the conversation switched on? Whether it can run is asked in Rust. */
export function talkWanted(config: Config): boolean {
  return config.dev_options && config.claude_via === "claude_code" && config.claude_mode === "always";
}

/** It starts in the language of the last one; its own voice is German. */
function savedLang(): VoiceLang {
  return voiceLang(window.localStorage.getItem(LANG_KEY) ?? "de");
}

const RESTING: TalkView = { open: false, orb: "idle", caption: "", echo: "", question: null, lang: "de" };

interface Parts {
  talk: Talk;
  level: () => number;
  stop: () => void;
}

function assemble(config: () => Config, onView: (view: TalkView) => void, onMic: (problem: string | null) => void): Parts {
  let stopped = false;
  let capture: Capture | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let view = RESTING;

  const ear = new Ear(speech, {
    voice: () => talk.voice(),
    heard: (text, ms, silent) => talk.heard(text, ms, silent),
    failed: (reason) => talk.earFailed(reason),
  });
  const player = new Player(speech.say);
  const speaker = new Speaker(
    (text) => player.prepare(text, view.lang, { on: config().tts_enabled, english: config().tts_voice }),
    { sentence: (text) => talk.sentence(text), idle: () => talk.idle() },
  );
  const talk = new Talk(
    {
      ear: {
        start: (withPast) => ear.start(withPast ? capture?.past() : capture?.past().slice(-8)),
        stop: () => ear.stop(),
        finish: () => ear.finish(),
        get hearing() {
          return ear.hearing;
        },
        get deaf() {
          return capture === null;
        },
      },
      speaker,
      assistant: {
        ...assistant,
        open: async () => {
          // The voice loads while they talk; a failure shows when it is used.
          speech.warm().catch((e: unknown) => void logToFile(String(e)));
          await assistant.open();
        },
        close: () => {
          assistant.close();
          speech.rest().catch(() => undefined);
        },
      },
      chime: () => player.chime(),
      show: () => void showOverlay().catch(() => undefined),
      hide: () => void hideOverlay().catch(() => undefined),
      report: (message) => {
        void notifyFailure(message).catch(() => undefined);
        void logToFile(message).catch(() => undefined);
      },
      changed: (next) => {
        if (next.lang !== view.lang) window.localStorage.setItem(LANG_KEY, next.lang);
        view = next;
        onView(next);
      },
      measured: remember,
      now: () => performance.now(),
    },
    savedLang(),
  );

  const listen = async () => {
    try {
      const mic = await startCapture(config().mic_device_id, {
        step: (sound) => ear.push(sound),
        lost: () => {
          capture = null;
          again();
        },
      });
      if (stopped) {
        mic.stop();
        return;
      }
      capture = mic;
      onMic(null);
    } catch (e) {
      if (stopped) return;
      onMic(e instanceof Error ? e.message : String(e));
      again();
    }
  };
  const again = () => {
    if (stopped) return;
    clearTimeout(retry);
    retry = setTimeout(() => void listen(), MIC_RETRY_MS);
  };
  void listen();

  let unlisten: (() => void) | undefined;
  void onAssistant((e) => talk.event(e)).then((off) => {
    if (stopped) {
      off();
      return;
    }
    unlisten = off;
    assistant.listening(true);
  });

  return {
    talk,
    level: () => (speaker.level > 0 ? speaker.level : (capture?.level ?? 0)),
    stop: () => {
      stopped = true;
      clearTimeout(retry);
      unlisten?.();
      assistant.listening(false);
      // First nothing more may begin, then the orb goes.
      talk.dispose();
      talk.dismiss();
      ear.stop();
      speaker.cut();
      capture?.stop();
      player.close();
      assistant.close();
    },
  };
}

export interface TalkHandle {
  /** The conversation takes over; the one-command loop rests. */
  ready: boolean;
  view: TalkView;
  /** Why there is no microphone, or null. */
  micProblem: string | null;
  summon: (byVoice: boolean, held?: boolean) => void;
  finish: () => void;
  dismiss: () => void;
  typed: (text: string) => void;
  answer: (yes: boolean) => void;
  level: () => number;
}

export function useTalk(config: Config): TalkHandle {
  const [ready, setReady] = useState(false);
  const [view, setView] = useState<TalkView>(RESTING);
  const [micProblem, setMicProblem] = useState<string | null>(null);
  const configRef = useRef(config);
  const parts = useRef<Parts | null>(null);

  useEffect(() => {
    configRef.current = config;
    let current = true;
    const check = async () => {
      if (!isTauri() || !talkWanted(config)) return false;
      const [claude, voice] = await Promise.all([claudeStatus(), speechStatus()]);
      return claude.owner && voice.installed;
    };
    check()
      .catch(() => false)
      .then((yes) => {
        if (current) setReady(yes);
      });
    return () => {
      current = false;
    };
  }, [config]);

  const device = config.mic_device_id;
  useEffect(() => {
    if (!ready) return;
    const made = assemble(() => configRef.current, setView, setMicProblem);
    parts.current = made;
    return () => {
      parts.current = null;
      made.stop();
      setView(RESTING);
      setMicProblem(null);
    };
  }, [ready, device]);

  return {
    ready,
    view,
    micProblem,
    summon: useCallback((byVoice: boolean, held?: boolean) => parts.current?.talk.summon(byVoice, held), []),
    finish: useCallback(() => parts.current?.talk.finish(), []),
    dismiss: useCallback(() => parts.current?.talk.dismiss(), []),
    typed: useCallback((text: string) => parts.current?.talk.typed(text), []),
    answer: useCallback((yes: boolean) => parts.current?.talk.answer(yes), []),
    level: useCallback(() => parts.current?.level() ?? 0, []),
  };
}
