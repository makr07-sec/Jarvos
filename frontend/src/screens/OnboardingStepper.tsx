// First-run guided flow (spec: replaces the old dismissible checklist). Exactly
// 3 steps — model, mic, starter skill — freely navigable via Next/Back; the
// Finish action is the single completion gate and only enables once all three
// step conditions are true.

export const ONBOARDING_STEP_TITLES = ["Pick a model", "Microphone access", "Add a skill"] as const;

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

  return (
    <div className="settings-onboarding-overlay">
      <div
        className="settings-onboarding-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
      >
        <h2 id="onboarding-title">Get started ({step + 1} of {ONBOARDING_STEP_TITLES.length})</h2>
        <ol className="settings-onboarding-dots">
          {ONBOARDING_STEP_TITLES.map((title, i) => (
            <li key={title} className={i === step ? "active" : done[i] ? "done" : ""}>
              {done[i] ? "✓" : `${i + 1}.`} {title}
            </li>
          ))}
        </ol>

        {step === 0 && (
          <div className="settings-onboarding-step">
            {ollama.status === "checking" && <p>Looking for Ollama on this computer…</p>}
            {ollama.status === "unreachable" && (
              <>
                <p>
                  JarvOS understands you with an AI model that runs on this computer, in Ollama, a
                  free app. Ollama isn&apos;t running yet.
                </p>
                <ol className="settings-onboarding-list">
                  <li>
                    <button type="button" onClick={ollama.onGetOllama}>
                      Get Ollama
                    </button>{" "}
                    opens the download page in your browser.
                  </li>
                  <li>Install Ollama and start it.</li>
                  <li>
                    JarvOS looks again every few seconds, or{" "}
                    <button type="button" onClick={ollama.onCheckAgain}>
                      Check again
                    </button>
                  </li>
                </ol>
              </>
            )}
            {ollama.status === "ok" && models.length === 0 && (
              <>
                <p>Ollama is running. Download a model so JarvOS can understand you.</p>
                <button type="button" onClick={ollama.onPull} disabled={ollama.pulling}>
                  Download {ollama.modelLabel} ({ollama.modelSize})
                </button>
              </>
            )}
            {ollama.status === "ok" && models.length > 0 && (
              <>
                <p>Pick the local Ollama model JarvOS should use.</p>
                <select aria-label="Onboarding model" value={modelId} onChange={(e) => onSelectModel(e.target.value)}>
                  <option value="">— select a model —</option>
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
            <p>Grant microphone access so JarvOS can hear you.</p>
            <button type="button" onClick={onVerifyMic} disabled={micVerified}>
              {micVerified ? "Microphone verified" : "Test microphone"}
            </button>
            {micError && <div className="settings-error">{micError}</div>}
          </div>
        )}

        {step === 2 && (
          <div className="settings-onboarding-step">
            <p>Create or enable one starter skill so JarvOS has something to do.</p>
            <button type="button" onClick={onEnableStarterSkill} disabled={skillEnabled}>
              {skillEnabled ? "Starter skill enabled" : "Enable a starter skill"}
            </button>
          </div>
        )}

        <div className="settings-row">
          <button type="button" onClick={() => onStepChange(Math.max(0, step - 1))} disabled={step === 0}>
            Back
          </button>
          {step < ONBOARDING_STEP_TITLES.length - 1 ? (
            <button
              type="button"
              onClick={() => onStepChange(Math.min(ONBOARDING_STEP_TITLES.length - 1, step + 1))}
            >
              Next
            </button>
          ) : (
            <button type="button" onClick={onComplete} disabled={!allDone}>
              Finish
            </button>
          )}
        </div>
        {!allDone && step === ONBOARDING_STEP_TITLES.length - 1 && (
          <div className="settings-note">
            Complete every step to finish: {ONBOARDING_STEP_TITLES.filter((_, i) => !done[i]).join(", ")}.
          </div>
        )}
      </div>
    </div>
  );
}
