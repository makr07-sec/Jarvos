import { describe, expect, it } from "vitest";
import { pullProgressText } from "./platform";
import { translator } from "../i18n/ui";

describe("pullProgressText", () => {
  it("says how far the model download is, in plain words", () => {
    expect(pullProgressText("Llama 3.2", null)).toBe("Starting the download of Llama 3.2…");
    expect(pullProgressText("Llama 3.2", { status: "pulling manifest", completed: 0, total: 0 })).toBe(
      "Downloading Llama 3.2…",
    );
    expect(pullProgressText("Llama 3.2", { status: "pulling 6a07", completed: 7.4e8, total: 2.019e9 })).toBe(
      "Downloading Llama 3.2: 36% (0.7 of 2.0 GB)",
    );
    expect(pullProgressText("Llama 3.2", { status: "verifying sha256 digest", completed: 0, total: 0 })).toBe(
      "Checking Llama 3.2…",
    );
    expect(pullProgressText("Llama 3.2", { status: "writing manifest", completed: 0, total: 0 })).toBe(
      "Finishing Llama 3.2…",
    );
  });
});

describe("in German", () => {
  const de = translator("de");

  it("says how far the download is", () => {
    expect(pullProgressText("Llama 3.2", null, de)).toBe("Der Download von Llama 3.2 startet…");
    expect(pullProgressText("Llama 3.2", { status: "pulling 6a07", completed: 7.4e8, total: 2.019e9 }, de)).toBe(
      "Llama 3.2 wird geladen: 36 % (0.7 von 2.0 GB)",
    );
    expect(pullProgressText("Llama 3.2", { status: "verifying sha256 digest", completed: 0, total: 0 }, de)).toBe(
      "Llama 3.2 wird geprüft…",
    );
  });
});
