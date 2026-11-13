import { describe, expect, it } from "vitest";
import { guessLang, startLang, voiceLang, voiceText } from "./voice";
import { pickVoice } from "../audio/tts";
import { replyLanguageLine } from "../llm/prompt";

describe("voice language", () => {
  it("maps codes to English or German", () => {
    expect(voiceLang("de")).toBe("de");
    expect(voiceLang("de-CH")).toBe("de");
    expect(voiceLang("DE_de")).toBe("de");
    expect(voiceLang("en")).toBe("en");
    expect(voiceLang("fr")).toBe("en");
    expect(voiceLang(null)).toBe("en");
  });

  it("guesses German from the words of a typed command", () => {
    expect(guessLang("öffne den Editor")).toBe("de");
    expect(guessLang("wie spät ist es")).toBe("de");
    expect(guessLang("zeig mir Zürich")).toBe("de");
    expect(guessLang("Starte Spotify, bitte.")).toBe("de");
    expect(guessLang("Nein.")).toBe("de");
    expect(guessLang("Ich muss los")).toBe("de");
    expect(guessLang("open notepad")).toBe("en");
    expect(guessLang("what time is it")).toBe("en");
    expect(guessLang("what was the date yesterday")).toBe("en");
    expect(guessLang("die hard on youtube")).toBe("en");
    expect(guessLang("play Motörhead")).toBe("en");
  });

  it("starts in the fixed language, or the system's for automatic", () => {
    expect(startLang("de", "en-US")).toBe("de");
    expect(startLang("en", "de-CH")).toBe("en");
    expect(startLang("auto", "de-CH")).toBe("de");
    expect(startLang("auto", "en-GB")).toBe("en");
  });

  it("both languages have every line", () => {
    const en = voiceText("en");
    const de = voiceText("de");
    expect(Object.keys(de).sort()).toEqual(Object.keys(en).sort());
    expect(de.whatValue(["Stadt", "Datum"])).toBe("Was soll ich für Stadt und Datum nehmen?");
    expect(de.whichOne(["A", "B", "C"])).toBe("Welches – A, B oder C?");
    expect(de.stepProgress("open", "Notepad", 1, 2)).toBe("Ich öffne Notepad… (1 von 2)");
  });

  it("reads out the notes found, the best one with its excerpt", () => {
    const en = voiceText("en");
    const de = voiceText("de");
    const best = { title: "Pricing 2027", excerpt: "Pro stays at 9 francs." };
    const diary = { title: "Diary", excerpt: "" };
    const team = { title: "Team", excerpt: "" };
    expect(en.foundInNotes([best])).toBe("Your best match is “Pricing 2027”: Pro stays at 9 francs.");
    expect(en.foundInNotes([diary, best, team])).toBe(
      "Your best match is “Diary”. Also: “Pricing 2027” and “Team”.",
    );
    expect(en.foundInNotes([team])).toBe("Your best match is “Team”.");
    expect(en.foundInNotes([{ ...team, title: " " }])).toBe("Your best match is “Untitled”.");
    expect(de.foundInNotes([best, team])).toBe(
      "Am besten passt „Pricing 2027“: Pro stays at 9 francs. Ausserdem: „Team“.",
    );
    expect(de.nothingInNotes("Preise")).toBe("Zu „Preise“ habe ich in deinen Notizen nichts gefunden.");
  });

  it("tells the model which language to reply in", () => {
    expect(replyLanguageLine("de")).toMatch(/^The user spoke German\. Write speech and question in German/);
  });
});

describe("pickVoice", () => {
  const voices = [
    { name: "Zira", lang: "en-US" },
    { name: "Hedda", lang: "de-DE" },
  ];

  it("keeps the chosen voice when it speaks the reply's language", () => {
    expect(pickVoice(voices, "Zira", "en-GB")?.name).toBe("Zira");
  });

  it("switches to a German voice for a German reply", () => {
    expect(pickVoice(voices, "Zira", "de-CH")?.name).toBe("Hedda");
  });

  it("falls back to the chosen voice, then any, when no voice speaks the language", () => {
    expect(pickVoice(voices, "Zira", "it-IT")?.name).toBe("Zira");
    expect(pickVoice(voices, "", "it-IT")?.name).toBe("Zira");
    expect(pickVoice([], "Zira", "de")).toBeUndefined();
  });
});
