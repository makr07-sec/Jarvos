// First-run guided flow (spec: replaces the old dismissible checklist). Exactly
// 3 steps — model, mic, starter skill — freely navigable via Next/Back; the
// Finish action is the single completion gate and only enables once all three
// step conditions are true.

import { english, type Tr } from "../i18n/ui";

function stepTitles(tr: Tr): string[] {
  return [tr("Pick a model", "Modell wählen"), tr("Microphone access", "Mikrofon"), tr("Add a skill", "Skill hinzufügen")];
}
const STEP_COUNT = 3;

/** The model step's view of Ollama: is it running, and is a download going on. */
export interface OllamaSetup {
  status: "checking" | "ok" | "unreachable";
  onGetOllama: () => void;
  onCheckAgain: () => void;
  modelLabel: string;
  modelSize: string;
  pulling: boolean;
  pullText: string;
  pullPercent: number | null;
  pullError: string;
  onPull: () => void;
}

export interface OnboardingStepperProps {
  /** The texts' language (i18n/ui.ts); English when left out. */
  tr?: Tr;
  step: number;
  onStepChange: (step: number) => void;
  models: string[];
  modelId: string;
  onSelectModel: (id: string) => void;
  ollama: OllamaSetup;
  micVerified: boolean;
  micError: string;
  onVerifyMic: () => void;
  skillEnabled: boolean;
  onEnableStarterSkill: () => void;
  onComplete: () => void;
}

export default function OnboardingStepper(props: OnboardingStepperProps) {
  const {
    tr = english,
    step,
    onStepChange,
    models,
    modelId,
    onSelectModel,
    ollama,
    micVerified,
    micError,
    onVerifyMic,
    skillEnabled,
    onEnableStarterSkill,
    onComplete,
  } = props;

  const done = [modelId !== "", micVerified, skillEnabled];
  const allDone = done.every(Boolean);
  const titles = stepTitles(tr);

  return (
    <div className="settings-onboarding-overlay">
      <div
        className="settings-onboarding-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
      >
        <h2 id="onboarding-title">
          {tr(`Get started (${step + 1} of ${STEP_COUNT})`, `Los geht's (${step + 1} von ${STEP_COUNT})`)}
        </h2>
        <ol className="settings-onboarding-dots">
          {titles.map((title, i) => (
            <li key={title} className={i === step ? "active" : done[i] ? "done" : ""}>
              {done[i] ? "✓" : `${i + 1}.`} {title}
            </li>
          ))}
        </ol>

        {step === 0 && (
          <div className="settings-onboarding-step">
            {ollama.status === "checking" && <p>{tr("Looking for Ollama on this computer…", "JarvOS sucht Ollama auf diesem Computer…")}</p>}
            {ollama.status === "unreachable" && (
              <>
                <p>
                  {tr(
                    "JarvOS understands you with an AI model that runs on this computer, in Ollama, a free app. Ollama isn't running yet.",
                    "JarvOS versteht dich mit einem KI-Modell, das auf diesem Computer läuft, in Ollama, einer kostenlosen App. Ollama läuft noch nicht.",
                  )}
                </p>
                <ol className="settings-onboarding-list">
                  <li>
                    <button type="button" onClick={ollama.onGetOllama}>
                      {tr("Get Ollama", "Ollama holen")}
                    </button>{" "}
                    {tr("opens the download page in your browser.", "öffnet die Download-Seite in deinem Browser.")}
                  </li>
                  <li>{tr("Install Ollama and start it.", "Installiere Ollama und starte es.")}</li>
                  <li>
                    {tr("JarvOS looks again every few seconds, or", "JarvOS schaut alle paar Sekunden nach, oder")}{" "}
                    <button type="button" onClick={ollama.onCheckAgain}>
                      {tr("Check again", "Nochmals prüfen")}
                    </button>
                  </li>
                </ol>
              </>
            )}
            {ollama.status === "ok" && models.length === 0 && (
              <>
                <p>
                  {tr(
                    "Ollama is running. Download a model so JarvOS can understand you.",
                    "Ollama läuft. Lade ein Modell, damit JarvOS dich versteht.",
                  )}
                </p>
                <button type="button" onClick={ollama.onPull} disabled={ollama.pulling}>
                  {tr(
                    `Download ${ollama.modelLabel} (${ollama.modelSize})`,
                    `${ollama.modelLabel} laden (${ollama.modelSize})`,
                  )}
                </button>
              </>
            )}
            {ollama.status === "ok" && models.length > 0 && (
              <>
                <p>{tr("Pick the local Ollama model JarvOS should use.", "Wähle das lokale Ollama-Modell, das JarvOS nutzen soll.")}</p>
                <select
                  aria-label={tr("Onboarding model", "Modell für den Start")}
                  value={modelId}
                  onChange={(e) => onSelectModel(e.target.value)}
                >
                  <option value="">{tr("— select a model —", "— Modell wählen —")}</option>
                  {models.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </>
            )}
            {ollama.pulling && (
              <div role="status">
                <div>{ollama.pullText}</div>
                {ollama.pullPercent !== null && (
                  <progress className="settings-onboarding-progress" max={100} value={ollama.pullPercent} />
                )}
              </div>
            )}
            {ollama.pullError && <div className="settings-error">{ollama.pullError}</div>}
          </div>
        )}

        {step === 1 && (
          <div className="settings-onboarding-step">
            <p>{tr("Grant microphone access so JarvOS can hear you.", "Erlaube den Zugriff aufs Mikrofon, damit JarvOS dich hört.")}</p>
            <button type="button" onClick={onVerifyMic} disabled={micVerified}>
              {micVerified ? tr("Microphone verified", "Mikrofon geprüft") : tr("Test microphone", "Mikrofon testen")}
            </button>
            {micError && <div className="settings-error">{micError}</div>}
          </div>
        )}

        {step === 2 && (
          <div className="settings-onboarding-step">
            <p>
              {tr(
                "Create or enable one starter skill so JarvOS has something to do.",
                "Leg einen Start-Skill an oder schalte einen ein, damit JarvOS etwas zu tun hat.",
              )}
            </p>
            <button type="button" onClick={onEnableStarterSkill} disabled={skillEnabled}>
              {skillEnabled ? tr("Starter skill enabled", "Start-Skill eingeschaltet") : tr("Enable a starter skill", "Start-Skill einschalten")}
            </button>
          </div>
        )}

        <div className="settings-row">
          <button type="button" onClick={() => onStepChange(Math.max(0, step - 1))} disabled={step === 0}>
            {tr("Back", "Zurück")}
          </button>
          {step < STEP_COUNT - 1 ? (
            <button type="button" onClick={() => onStepChange(Math.min(STEP_COUNT - 1, step + 1))}>
              {tr("Next", "Weiter")}
            </button>
          ) : (
            <button type="button" onClick={onComplete} disabled={!allDone}>
              {tr("Finish", "Fertig")}
            </button>
          )}
        </div>
        {!allDone && step === STEP_COUNT - 1 && (
          <div className="settings-note">
            {tr("Complete every step to finish:", "Für „Fertig“ fehlen noch:")} {titles.filter((_, i) => !done[i]).join(", ")}.
          </div>
        )}
      </div>
    </div>
  );
}
