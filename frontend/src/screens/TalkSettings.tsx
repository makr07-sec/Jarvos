// Settings → Conversation: shown to the owner of the install only (owner code
// under Developer options). Sets up the spoken conversation with Claude and
// shows what JarvOS remembers and what is running (docs/ASSISTANT.md).

import { useCallback, useEffect, useRef, useState } from "react";
import {
  assistantCancelTimer,
  assistantForget,
  assistantOverview,
  assistantSettle,
  assistantWish,
  onAssistant,
  onSpeechDownload,
  speech,
  speechDownload,
  speechStatus,
  type Overview,
  type SpeechStatus,
} from "../conversation/bridge";
import { Player } from "../conversation/player";
import { talkWanted } from "../conversation/useTalk";
import type { Tr } from "../i18n/ui";
import type { Config } from "../types";
import TalkBriefing from "./TalkBriefing";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const mb = (bytes: number) => Math.round(bytes / 1e6);

interface Props {
  cfg: Config;
  persist: (next: Config) => Promise<void>;
  tr: Tr;
  locale: string;
}

export default function TalkSettings({ cfg, persist, tr, locale }: Props) {
  const [status, setStatus] = useState<SpeechStatus | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState("");
  const [testing, setTesting] = useState(false);
  const [overview, setOverview] = useState<Overview>({
    memory: [],
    noticed: [],
    timers: [],
    jobs: [],
    wishes: { mail: false, sound: false, news: true, place: null },
  });
  const player = useRef<Player | null>(null);

  // The download takes minutes: other settings may have changed until then.
  const latest = useRef(cfg);
  useEffect(() => {
    latest.current = cfg;
  }, [cfg]);

  const refresh = useCallback(async () => {
    try {
      setOverview(await assistantOverview());
    } catch (e) {
      setError(message(e));
    }
  }, []);

  const save = useRef(persist);
  useEffect(() => {
    save.current = persist;
  }, [persist]);
  const turn = useCallback(
    (on: boolean) => save.current({ ...latest.current, claude_mode: on ? "always" : "off", claude_via: on ? "claude_code" : "api_key" }),
    [],
  );

  /** The download ended, whether this window or an earlier one began it. */
  const ended = useCallback(
    async (failure: string | null) => {
      setProgress(null);
      try {
        const now = await speechStatus();
        setStatus(now);
        if (failure) setError(failure);
        else if (now.installed) await turn(true);
      } catch (e) {
        setError(message(e));
      }
    },
    [turn],
  );

  const setUp = () => {
    setError("");
    setStatus((s) => s && { ...s, downloading: true });
    // The end comes as an event; a refusal before it began only here.
    speechDownload().catch((e: unknown) => void ended(message(e)));
  };

  useEffect(() => {
    let off: (() => void)[] = [];
    let gone = false;
    const keep = (fn: () => void) => (gone ? fn() : void off.push(fn));
    speechStatus().then(setStatus, (e: unknown) => setError(message(e)));
    void refresh();
    void onSpeechDownload((p) => {
      if (p.over) void ended(p.error);
      else setProgress(p);
    }).then(keep);
    // Something was remembered, started or finished.
    void onAssistant((e) => {
      if (["done", "timer", "timers", "job"].includes(e.kind)) void refresh();
    }).then(keep);
    return () => {
      gone = true;
      off.forEach((fn) => fn());
      off = [];
      player.current?.close();
      player.current = null;
    };
  }, [refresh, ended]);

  const tryVoice = async () => {
    setError("");
    setTesting(true);
    try {
      player.current ??= new Player(speech.say);
      const wav = await speech.say("Hallo. So klinge ich, wenn ich mit dir rede.");
      const clip = await player.current.prepareSound(wav);
      await clip().done;
    } catch (e) {
      setError(message(e));
    }
    setTesting(false);
  };

  /** Does it, says why if it fails, and shows what is there now. */
  const act = async (what: Promise<void>) => {
    setError("");
    try {
      await what;
    } catch (e) {
      setError(message(e));
    }
    await refresh();
  };

  const loading = progress ?? (status?.downloading ? { done: status.present, total: status.total } : null);
  const when = (due: number) =>
    new Date(due * 1000).toLocaleString(locale, { weekday: "short", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });
  /** "Every day 07:00", "Mon, Thu 18:00" */
  const routine = (r: { at: string; days: number[] }) => {
    const all = r.days.join("");
    // 4 January 2027 was a Monday.
    const name = (day: number) => new Date(2027, 0, 3 + day).toLocaleDateString(locale, { weekday: "short" });
    const days =
      all === "1234567" ? tr("Every day", "Jeden Tag") : all === "12345" ? tr("On weekdays", "Werktags") : all === "67" ? tr("At the weekend", "Am Wochenende") : r.days.map(name).join(", ");
    return `${days} ${r.at}`;
  };
  const state = {
    running: tr("running", "läuft"),
    done: tr("done", "fertig"),
    failed: tr("not finished", "nicht fertig geworden"),
    stopped: tr("stopped", "gestoppt"),
  };

  return (
    <fieldset className="settings-section">
      <legend>{tr("Conversation", "Gespräch")}</legend>
      <div className="settings-note">
        {tr(
          "Talk with your own Claude: it answers aloud, you can interrupt it, and it helps on this computer. Say the wake word or press the hotkey, then just talk. “Stop” makes it quiet, “thanks” ends the conversation.",
          "Rede mit deinem eigenen Claude: Er antwortet laut, du kannst ihn unterbrechen, und er hilft dir auf diesem Computer. Sag das Weckwort oder drück das Tastenkürzel und rede einfach los. „Stopp“ macht ihn still, „danke“ beendet das Gespräch.",
        )}
      </div>
      <ul className="settings-talk-rules">
        <li>
          <strong>{tr("Without asking:", "Ohne Nachfrage:")}</strong>{" "}
          {tr("reading, searching, opening programs and web pages, setting timers.", "lesen, suchen, Programme und Webseiten öffnen, Timer stellen.")}
        </li>
        <li>
          <strong>{tr("Asks once:", "Fragt einmal:")}</strong> {tr("volume and music.", "Lautstärke und Musik.")}
        </li>
        <li>
          <strong>{tr("Only after your yes:", "Erst nach deinem Ja:")}</strong>{" "}
          {tr(
            "writing files, running commands, starting Claude jobs, remembering something, using the clipboard, doing something by itself every day.",
            "Dateien schreiben, Befehle ausführen, Claude-Aufträge starten, sich etwas merken, die Zwischenablage füllen, jeden Tag etwas von selbst tun.",
          )}
        </li>
        <li>
          <strong>{tr("Never:", "Nie:")}</strong>{" "}
          {tr("deleting, paying, sending messages, reading passwords and keys.", "löschen, bezahlen, Nachrichten senden, Passwörter und Schlüssel lesen.")}
        </li>
      </ul>
      <div className="settings-note">
        {tr(
          "The sound of your voice stays on this computer. What you said as text, and what Claude reads or looks at for it, goes to Anthropic.",
          "Dein Ton bleibt auf diesem Computer. An Anthropic gehen der erkannte Text und das, was Claude dafür liest oder ansieht.",
        )}
      </div>

      {status && !status.supported && (
        <div className="settings-warn">{tr("The conversation only works on Windows so far.", "Das Gespräch geht bisher nur unter Windows.")}</div>
      )}
      {status?.supported && !status.installed && (
        <div className="settings-row settings-talk-row">
          <button type="button" onClick={setUp} disabled={loading !== null}>
            {tr(`Set up the conversation (${mb(status.total)} MB)`, `Gespräch einrichten (${mb(status.total)} MB)`)}
          </button>
        </div>
      )}
      {loading && (
        <div className="settings-note" role="status">
          {tr(
            `Loading speech recognition and voice: ${mb(loading.done)} of ${mb(loading.total)} MB`,
            `Spracherkennung und Stimme werden geladen: ${mb(loading.done)} von ${mb(loading.total)} MB`,
          )}
          <progress className="settings-onboarding-progress" value={loading.done} max={loading.total || 1} />
        </div>
      )}
      {status?.installed && (
        <div className="settings-row settings-talk-row">
          <label htmlFor="talk-on">{tr("Talk with Claude", "Mit Claude reden")}</label>
          <input id="talk-on" type="checkbox" checked={talkWanted(cfg)} onChange={(e) => void turn(e.target.checked)} />
          <button type="button" onClick={() => void tryVoice()} disabled={testing}>
            {tr("Hear the voice", "Stimme anhören")}
          </button>
        </div>
      )}
      <div className="settings-row settings-talk-row settings-talk-check">
        <label htmlFor="talk-sound">{tr("Change volume and music", "Lautstärke und Musik ändern")}</label>
        <input
          id="talk-sound"
          type="checkbox"
          checked={overview.wishes.sound}
          onChange={(e) => void act(assistantWish({ sound: e.target.checked }).then(() => undefined))}
        />
      </div>
      {error && <div className="settings-error">{error}</div>}

      <TalkBriefing
        wishes={overview.wishes}
        changed={(wishes) => setOverview((o) => ({ ...o, wishes }))}
        failed={(e) => setError(message(e))}
        tr={tr}
        locale={locale}
      />

      <h3 className="settings-subhead">{tr("What it remembers", "Was es sich merkt")}</h3>
      {overview.memory.length === 0 ? (
        <div className="settings-note">{tr("Nothing yet. Say “remember that …”.", "Noch nichts. Sag „merk dir, dass …“.")}</div>
      ) : (
        <ul className="settings-talk-list">
          {overview.memory.map((f) => (
            <li key={f.text}>
              <span>{f.text}</span>
              <button type="button" className="danger" onClick={() => void act(assistantForget(f.text))} aria-label={tr(`Forget: ${f.text}`, `Vergessen: ${f.text}`)}>
                {tr("Forget", "Vergessen")}
              </button>
            </li>
          ))}
        </ul>
      )}
      {overview.noticed.length > 0 && (
        <>
          <h3 className="settings-subhead">{tr("Should it remember this too?", "Soll es sich das auch merken?")}</h3>
          <div className="settings-note">
            {tr("JarvOS noticed this in a conversation. It isn't used until you keep it.", "Das ist JarvOS in einem Gespräch aufgefallen. Es wird erst benutzt, wenn du es behältst.")}
          </div>
          <ul className="settings-talk-list">
            {overview.noticed.map((f) => (
              <li key={f.text}>
                <span>{f.text}</span>
                <div className="settings-talk-choice">
                  <button type="button" onClick={() => void act(assistantSettle(f.text, true))} aria-label={tr(`Keep: ${f.text}`, `Behalten: ${f.text}`)}>
                    {tr("Keep", "Behalten")}
                  </button>
                  <button type="button" className="danger" onClick={() => void act(assistantSettle(f.text, false))} aria-label={tr(`Discard: ${f.text}`, `Verwerfen: ${f.text}`)}>
                    {tr("Discard", "Verwerfen")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {overview.timers.length > 0 && (
        <>
          <h3 className="settings-subhead">{tr("Timers, reminders and routines", "Timer, Erinnerungen und Routinen")}</h3>
          <ul className="settings-talk-list">
            {overview.timers.map((t) => (
              <li key={t.id}>
                <span>
                  {`${t.repeat ? routine(t.repeat) : when(t.due)} – ${t.text || tr("Timer without a name", "Timer ohne Namen")}`}
                  {t.run && ` (${tr("JarvOS does it by itself", "macht JarvOS von selbst")})`}
                </span>
                <button
                  type="button"
                  className="danger"
                  onClick={() => void act(assistantCancelTimer(t.id))}
                  aria-label={tr(`Delete: ${t.text || when(t.due)}`, `Löschen: ${t.text || when(t.due)}`)}
                >
                  {tr("Delete", "Löschen")}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {overview.jobs.length > 0 && (
        <>
          <h3 className="settings-subhead">{tr("Claude jobs", "Claude-Aufträge")}</h3>
          <ul className="settings-talk-list">
            {overview.jobs.map((j) => (
              <li key={j.id}>
                <span>{`${j.title} (${state[j.state]})${j.result ? `: ${j.result}` : ""}`}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </fieldset>
  );
}
