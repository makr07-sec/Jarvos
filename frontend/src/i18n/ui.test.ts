import { afterEach, describe, expect, it, vi } from "vitest";
import { english, translator, uiLang } from "./ui";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("uiLang", () => {
  it("is German for Deutsch and English for every other choice", () => {
    expect(uiLang("de")).toBe("de");
    expect(uiLang("en")).toBe("en");
    expect(uiLang("fr")).toBe("en");
    expect(uiLang("it")).toBe("en");
  });

  it("follows the system language for English + Deutsch", () => {
    vi.spyOn(navigator, "language", "get").mockReturnValue("de-CH");
    expect(uiLang("auto")).toBe("de");
    vi.spyOn(navigator, "language", "get").mockReturnValue("en-GB");
    expect(uiLang("auto")).toBe("en");
  });
});

describe("translator", () => {
  it("picks the text of the language", () => {
    expect(translator("de")("Save", "Speichern")).toBe("Speichern");
    expect(translator("en")("Save", "Speichern")).toBe("Save");
    expect(english("Save", "Speichern")).toBe("Save");
  });
});
