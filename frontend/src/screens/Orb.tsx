// The orb overlay — the product. Layout, palette, and timing are a
// pixel-faithful port of handoff/Design/JarvOS App.dc.html.

import { useCallback, useEffect, useRef, useState } from "react";
import OrbCanvas from "../orb/OrbCanvas";
import { useJarvos } from "../state/useJarvos";
import { useReducedMotion } from "../state/useReducedMotion";
import { setUiLang, translator, uiLang } from "../i18n/ui";
import { openSettingsWindow, setTrayLanguage } from "../platform/platform";

// The orb's own labels follow Settings → Language; what JarvOS says (the
// captions) follows the language of each command (i18n/voice.ts).
const STATE_LABEL: Record<string, [string, string]> = {
  idle: ["Idle", "Bereit"],
  wake: ["Wake", "Wach"],
  listening: ["Listening", "Hört zu"],
  thinking: ["Thinking", "Denkt nach"],
  executing: ["Executing", "Führt aus"],
  speaking: ["Speaking", "Spricht"],
  success: ["Success", "Erledigt"],
  error: ["Error", "Fehler"],
  awaiting: ["Awaiting", "Wartet"],
};

/** What a yes would set off, all of it: when it doesn't fit, it says so. */
function Detail({ text, label, more }: { text: string; label: string; more: string }) {
  const box = useRef<HTMLPreElement>(null);
  const [below, setBelow] = useState(false);
  const measure = useCallback(() => {
    const el = box.current;
    if (el) setBelow(el.scrollHeight - el.scrollTop - el.clientHeight > 4);
  }, []);
  useEffect(() => {
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [measure, text]);
  return (
    <>
      <pre ref={box} className="orb-question-detail" tabIndex={0} aria-label={label} onScroll={measure}>
        {text}
      </pre>
      {below && <p className="orb-question-more">{more}</p>}
    </>
  );
}

export default function Orb() {
  const j = useJarvos();
  const lang = uiLang(j.config.language);
  const tr = translator(lang);
  setUiLang(lang);
  const stateLabel = tr(...STATE_LABEL[j.orb]);
  const reducedMotion = useReducedMotion(j.config.reduced_motion_override);
  const [typed, setTyped] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Escape") {
        e.preventDefault();
        j.dismiss();
      } else if (e.code === "Space" && !["INPUT", "BUTTON"].includes(document.activeElement?.tagName ?? "")) {
        e.preventDefault();
        j.summon();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    if (j.awaitingTyped) inputRef.current?.focus();
  }, [j.awaitingTyped]);

  // This window runs from the start, so it keeps the tray menu in the same language.
  useEffect(() => {
    if (j.settingsRead) setTrayLanguage(lang).catch(() => undefined);
  }, [lang, j.settingsRead]);

  const dotOn = j.orb === "wake" || j.orb === "listening" || j.orb === "awaiting";
  // A missing microphone is a degraded mode, not a failure: the hotkey still
  // summons and the typed-command field still takes requests. Saying only
  // "Couldn't open the microphone." reads like the app is broken when it is not,
  // so name the way in alongside it.
  const caption =
    j.micUnavailable && j.orb === "idle"
      ? `${j.micUnavailable} ${tr("Summon and type instead.", "Ruf JarvOS und tippe stattdessen.")}`
      : j.caption;

  return (
    <div
      className={`orb-root${j.question ? " asking" : ""}`}
      onClick={(e) => {
        if ((e.target as HTMLElement).tagName === "INPUT") return;
        j.clickAt(e.clientX / window.innerWidth, e.clientY / window.innerHeight);
      }}
    >
      <div className={`orb-nebula${reducedMotion ? " static" : ""}`} />
      <OrbCanvas
        state={j.orb}
        levelSource={j.levelSource}
        reducedMotion={reducedMotion}
        label={tr(`Voice orb, currently ${stateLabel.toLowerCase()}`, `Sprach-Orb, Zustand: ${stateLabel}`)}
      />

      <div className="orb-brand">
        <span className={`orb-brand-dot${dotOn ? " on" : ""}`} />
        {/* i18n-ignore */}
        <span className="orb-brand-name">JARVOS</span>
      </div>


      {/* Top right: the state, then the Settings gear. */}
      <div className="orb-corner">
        <div className={`orb-state-label${j.orb === "idle" ? "" : " active"}`}>
          {stateLabel}
        </div>
        {/* Settings without a trip to the tray. Its click never reaches the orb (summon / dismiss). */}
        <button
          type="button"
          className="orb-settings"
          aria-label={tr("Settings", "Einstellungen")}
          title={tr("Settings", "Einstellungen")}
          onClick={(e) => {
            e.stopPropagation();
            openSettingsWindow().catch(() => undefined);
          }}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>

      <div className={`orb-caption-zone${j.question ? " asking" : ""}`}>
        <div className="orb-caption-live" aria-live="polite">
          <div className={`orb-caption${caption ? " visible" : ""}`}>{caption || " "}</div>
          <div className={`orb-echo${j.echo ? " visible" : ""}`}>{j.echo || " "}</div>
        </div>
        {j.question && (
          // Not part of the orb: a click here neither summons nor dismisses.
          <div className="orb-question" onClick={(e) => e.stopPropagation()}>
            {j.question.detail && <Detail key={j.question.id} text={j.question.detail} label={tr("What JarvOS would do", "Was JarvOS tun würde")} more={tr("There is more below: scroll down.", "Unten geht es weiter: scroll nach unten.")} />}
            <div className="orb-question-buttons">
              <button type="button" onClick={() => j.answerQuestion(true)}>
                {tr("Yes", "Ja")}
              </button>
              <button type="button" onClick={() => j.answerQuestion(false)}>
                {tr("No", "Nein")}
              </button>
            </div>
          </div>
        )}
        {j.awaitingTyped && (
          <form
            className="orb-typed-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (typed.trim()) {
                j.submitTyped(typed);
                setTyped("");
              }
            }}
          >
            <input
              ref={inputRef}
              className="orb-typed-input"
              type="text"
              value={typed}
              placeholder={tr("type your request…", "tippe deine Anfrage…")}
              aria-label={tr("Type your request", "Tippe deine Anfrage")}
              onChange={(e) => setTyped(e.target.value)}
            />
          </form>
        )}
      </div>

      <div className={`orb-hint${j.hintVisible ? " visible" : ""}`}>
        {j.typedFallback
          ? tr(
              "PRESS SPACE OR CLICK THE ORB · TYPE WHEN PROMPTED · ESC TO DISMISS",
              "LEERTASTE ODER KLICK AUF DEN ORB · TIPPEN, WENN GEFRAGT · ESC ZUM SCHLIESSEN",
            )
          : tr("PRESS SPACE OR CLICK THE ORB · ESC TO DISMISS", "LEERTASTE ODER KLICK AUF DEN ORB · ESC ZUM SCHLIESSEN")}
      </div>
      {!j.config.onboarding_completed && (
        <div className={`orb-hint orb-hint-onboard${j.hintVisible ? " visible" : ""}`}>
          {tr(
            "FIRST TIME? ⚙ TOP RIGHT → SETTINGS TO PICK A MODEL & ADD A SKILL",
            "ZUM ERSTEN MAL? ⚙ OBEN RECHTS → EINSTELLUNGEN: MODELL WÄHLEN & SKILL HINZUFÜGEN",
          )}
        </div>
      )}
    </div>
  );
}
