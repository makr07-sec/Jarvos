import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import OnboardingStepper, { type OnboardingStepperProps } from "./OnboardingStepper";

afterEach(() => cleanup());

function baseProps(overrides: Partial<OnboardingStepperProps> = {}): OnboardingStepperProps {
  return {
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
