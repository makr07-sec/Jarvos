import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import OnboardingStepper, { type OllamaSetup, type OnboardingStepperProps } from "./OnboardingStepper";
import { translator } from "../i18n/ui";

afterEach(() => cleanup());

function ollamaProps(overrides: Partial<OllamaSetup> = {}): OllamaSetup {
  return {
    status: "ok",
    onGetOllama: vi.fn(),
    onCheckAgain: vi.fn(),
    modelLabel: "Llama 3.2",
    modelSize: "about 2 GB",
    pulling: false,
    pullText: "",
    pullPercent: null,
    pullError: "",
    onPull: vi.fn(),
    ...overrides,
  };
}

function baseProps(overrides: Partial<OnboardingStepperProps> = {}): OnboardingStepperProps {
  return {
    ollama: ollamaProps(),
    step: 0,
    onStepChange: vi.fn(),
    models: ["llama3"],
    modelId: "",
    onSelectModel: vi.fn(),
    micVerified: false,
    micError: "",
    onVerifyMic: vi.fn(),
    skillEnabled: false,
    onEnableStarterSkill: vi.fn(),
    onComplete: vi.fn(),
    ...overrides,
  };
}

describe("OnboardingStepper — the model step guides through Ollama", () => {
  it("without Ollama: a download link and a check-again button", () => {
    const ollama = ollamaProps({ status: "unreachable" });
    render(<OnboardingStepper {...baseProps({ models: [], ollama })} />);
    expect(screen.getByText(/Ollama isn't running yet/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Get Ollama" }));
    expect(ollama.onGetOllama).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(ollama.onCheckAgain).toHaveBeenCalledOnce();
    expect(screen.queryByLabelText("Onboarding model")).toBeNull();
  });

  it("with Ollama but no model: one click downloads one, with progress", () => {
    const ollama = ollamaProps();
    const { rerender } = render(<OnboardingStepper {...baseProps({ models: [], ollama })} />);
    fireEvent.click(screen.getByRole("button", { name: "Download Llama 3.2 (about 2 GB)" }));
    expect(ollama.onPull).toHaveBeenCalledOnce();
    const busy = ollamaProps({ pulling: true, pullText: "Downloading Llama 3.2: 37% (0.7 of 2.0 GB)", pullPercent: 37 });
    rerender(<OnboardingStepper {...baseProps({ models: [], ollama: busy })} />);
    expect(screen.getByRole("button", { name: /Download Llama 3.2/ })).toHaveProperty("disabled", true);
    expect(screen.getByRole("status").textContent).toContain("37% (0.7 of 2.0 GB)");
    expect(screen.getByRole("progressbar")).toBeDefined();
    rerender(<OnboardingStepper {...baseProps({ models: [], ollama: ollamaProps({ pullError: "Ollama couldn't download the model: x" }) })} />);
    expect(screen.getByText("Ollama couldn't download the model: x")).toBeDefined();
  });

  it("with a model: the picker", () => {
    render(<OnboardingStepper {...baseProps()} />);
    expect(screen.getByLabelText("Onboarding model")).toBeDefined();
    expect(screen.queryByRole("button", { name: /Download/ })).toBeNull();
  });
});

describe("OnboardingStepper — step transitions", () => {
  it("starts on step 1 of 3 with Back disabled", () => {
    render(<OnboardingStepper {...baseProps()} />);
    expect(screen.getByText("Get started (1 of 3)")).toBeDefined();
    expect(screen.getByRole("button", { name: "Back" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Next" })).toBeDefined();
  });

  it("Next advances the step via onStepChange", () => {
    const onStepChange = vi.fn();
    render(<OnboardingStepper {...baseProps({ onStepChange })} />);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(onStepChange).toHaveBeenCalledWith(1);
  });

  it("shows the mic step content on step 2 and Back re-enabled", () => {
    render(<OnboardingStepper {...baseProps({ step: 1 })} />);
    expect(screen.getByText("Get started (2 of 3)")).toBeDefined();
    expect(screen.getByText(/Grant microphone access/)).toBeDefined();
    expect(screen.getByRole("button", { name: "Back" })).toHaveProperty("disabled", false);
  });

  it("Back retreats a step via onStepChange", () => {
    const onStepChange = vi.fn();
    render(<OnboardingStepper {...baseProps({ step: 1, onStepChange })} />);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onStepChange).toHaveBeenCalledWith(0);
  });

  it("shows the starter-skill step content and Finish (not Next) on the last step", () => {
    render(<OnboardingStepper {...baseProps({ step: 2 })} />);
    expect(screen.getByText("Get started (3 of 3)")).toBeDefined();
    expect(screen.getByText(/Create or enable one starter skill/)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    expect(screen.getByRole("button", { name: "Finish" })).toBeDefined();
  });

  it("marks completed steps with a checkmark in the step list", () => {
    render(<OnboardingStepper {...baseProps({ step: 2, modelId: "llama3", micVerified: true, skillEnabled: true })} />);
    expect(screen.getByText(/✓ Pick a model/)).toBeDefined();
    expect(screen.getByText(/✓ Microphone access/)).toBeDefined();
    expect(screen.getByText(/✓ Add a skill/)).toBeDefined();
  });
});

describe("OnboardingStepper — completion gate", () => {
  it("disables Finish until all three steps are done", () => {
    render(<OnboardingStepper {...baseProps({ step: 2, modelId: "llama3", micVerified: true, skillEnabled: false })} />);
    expect(screen.getByRole("button", { name: "Finish" })).toHaveProperty("disabled", true);
    expect(screen.getByText(/Complete every step to finish: Add a skill\./)).toBeDefined();
  });

  it("enables Finish and fires onComplete only once model, mic, and skill are all done", () => {
    const onComplete = vi.fn();
    render(
      <OnboardingStepper
        {...baseProps({ step: 2, modelId: "llama3", micVerified: true, skillEnabled: true, onComplete })}
      />,
    );
    const finish = screen.getByRole("button", { name: "Finish" });
    expect(finish).toHaveProperty("disabled", false);
    fireEvent.click(finish);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("does not call onComplete when Finish is clicked while disabled", () => {
    const onComplete = vi.fn();
    render(<OnboardingStepper {...baseProps({ step: 2, onComplete })} />);
    fireEvent.click(screen.getByRole("button", { name: "Finish" }));
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("surfaces a mic verification error without marking the step done", () => {
    render(<OnboardingStepper {...baseProps({ step: 1, micError: "Microphone access is blocked" })} />);
    expect(screen.getByText("Microphone access is blocked")).toBeDefined();
    expect(screen.getByRole("button", { name: "Test microphone" })).toHaveProperty("disabled", false);
  });
});

describe("OnboardingStepper in German", () => {
  it("shows the steps and the Ollama guide in German", () => {
    const de = translator("de");
    render(<OnboardingStepper {...baseProps({ tr: de, ollama: ollamaProps({ status: "unreachable" }) })} />);
    expect(screen.getByText("Los geht's (1 von 3)")).toBeDefined();
    expect(screen.getByRole("button", { name: "Ollama holen" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Nochmals prüfen" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Weiter" })).toBeDefined();
    expect(screen.getByText(/Modell wählen/)).toBeDefined();
  });
});
