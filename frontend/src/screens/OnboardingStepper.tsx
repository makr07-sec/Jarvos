// First-run guided flow (spec: replaces the old dismissible checklist). Exactly
// 3 steps — model, mic, starter skill — freely navigable via Next/Back; the
// Finish action is the single completion gate and only enables once all three
// step conditions are true.

export const ONBOARDING_STEP_TITLES = ["Pick a model", "Microphone access", "Add a skill"] as const;

export interface OnboardingStepperProps {
  step: number;
  onStepChange: (step: number) => void;
  models: string[];
  modelId: string;
  onSelectModel: (id: string) => void;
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
            <p>Pick a local Ollama model to power intent resolution.</p>
            <select aria-label="Onboarding model" value={modelId} onChange={(e) => onSelectModel(e.target.value)}>
              <option value="">— select a model —</option>
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            {models.length === 0 && (
              <p className="settings-note">
                No models found — run "ollama pull &lt;model&gt;", then reopen this step.
              </p>
            )}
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
