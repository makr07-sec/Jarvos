// The orb overlay — the product. Layout, palette, and timing are a
// pixel-faithful port of handoff/Design/JarvOS App.dc.html.

import { useEffect, useRef, useState } from "react";
import OrbCanvas from "../orb/OrbCanvas";
import { useJarvos } from "../state/useJarvos";
import { useReducedMotion } from "../state/useReducedMotion";

const STATE_LABEL: Record<string, string> = {
  idle: "Idle",
  wake: "Wake",
  listening: "Listening",
  thinking: "Thinking",
  executing: "Executing",
  speaking: "Speaking",
  success: "Success",
  error: "Error",
  awaiting: "Awaiting",
};

export default function Orb() {
  const j = useJarvos();
  const reducedMotion = useReducedMotion(j.config.reduced_motion_override);
  const [typed, setTyped] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Escape") {
        e.preventDefault();
        j.dismiss();
      } else if (e.code === "Space" && document.activeElement?.tagName !== "INPUT") {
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

  const dotOn = j.orb === "wake" || j.orb === "listening" || j.orb === "awaiting";
  // A missing microphone is a degraded mode, not a failure: the hotkey still
  // summons and the typed-command field still takes requests. Saying only
  // "Couldn't open the microphone." reads like the app is broken when it is not,
  // so name the way in alongside it.
  const caption =
    j.micUnavailable && j.orb === "idle"
      ? `${j.micUnavailable} Summon and type instead.`
      : j.caption;

  return (
    <div
      className="orb-root"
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
        label={`Voice orb, currently ${STATE_LABEL[j.orb].toLowerCase()}`}
      />

      <div className="orb-brand">
        <span className={`orb-brand-dot${dotOn ? " on" : ""}`} />
        <span className="orb-brand-name">JARVOS</span>
      </div>

      <div className={`orb-state-label${j.orb === "idle" ? "" : " active"}`}>
        {STATE_LABEL[j.orb]}
      </div>

      <div className="orb-caption-zone">
        <div className="orb-caption-live" aria-live="polite">
          <div className={`orb-caption${caption ? " visible" : ""}`}>{caption || " "}</div>
          <div className={`orb-echo${j.echo ? " visible" : ""}`}>{j.echo || " "}</div>
        </div>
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
              placeholder="type your request…"
              aria-label="Type your request"
              onChange={(e) => setTyped(e.target.value)}
            />
          </form>
        )}
      </div>

      <div className={`orb-hint${j.hintVisible ? " visible" : ""}`}>
        {j.typedFallback
          ? "PRESS SPACE OR CLICK THE ORB · TYPE WHEN PROMPTED · ESC TO DISMISS"
          : "PRESS SPACE OR CLICK THE ORB · ESC TO DISMISS"}
      </div>
      {!j.config.onboarding_completed && (
        <div className={`orb-hint orb-hint-onboard${j.hintVisible ? " visible" : ""}`}>
          FIRST TIME? TRAY ICON → SETTINGS TO PICK A MODEL & ADD A SKILL
        </div>
      )}
    </div>
  );
}
