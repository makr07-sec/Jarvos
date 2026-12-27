import { describe, expect, it } from "vitest";
import { command, isEcho, isNoise, langOf, soundsUnfinished, withoutWakeWord, yesOrNo } from "./words";

describe("withoutWakeWord", () => {
  it.each([
    ["Hey Jarvis, wie spät ist es?", "Wie spät ist es?"],
    ["Hey, Jarvis. Stell einen Timer.", "Stell einen Timer."],
    ["Jarvis öffne Spotify", "Öffne Spotify"],
    ["Hey Jarvis.", ""],
    ["Wer ist Jarvis?", "Wer ist Jarvis?"],
    ["Hallo zusammen", "Hallo zusammen"],
  ])("%s", (said, rest) => expect(withoutWakeWord(said)).toBe(rest));
});

describe("command", () => {
  it.each(["Stopp!", "Halt.", "Stop", "Sei still.", "Stopp, Jarvis"])("%s is a stop", (t) => expect(command(t)).toBe("stop"));
  it.each(["Danke.", "Okay, danke!", "Das war's.", "Das wars", "Nein, danke.", "That's all", "Perfekt, danke dir", "Danke, das wars.", "Okay, danke, tschüss", "Super, danke und gute Nacht!"])("%s ends it", (t) =>
    expect(command(t)).toBe("bye"),
  );
  it.each(["Danke, und wie wird das Wetter?", "Fertig und dann?", "Danke, schreib das auf", "Stopp den Timer", "Das war das Wetter, und morgen?", "Halt mir den Platz frei"])(
    "%s is a request",
    (t) => expect(command(t)).toBeNull(),
  );
});

describe("yesOrNo", () => {
  it.each(["Ja.", "Ja, mach das.", "Ja bitte", "Okay", "Yes, go ahead."])("%s is a yes", (t) => expect(yesOrNo(t)).toBe("yes"));
  it.each(["Nein.", "Nein, lieber nicht.", "Ja nicht!", "No"])("%s is a no", (t) => expect(yesOrNo(t)).toBe("no"));
  it.each([
    "Ja, aber in den anderen Ordner.",
    "Ja, warte kurz",
    "Moment",
    "Was steht da drin?",
    "Ja, also schreib statt Milch lieber Hafermilch hinein",
    "Nein, leg sie auf den Desktop statt in die Dokumente",
    "",
  ])("%s is neither", (t) => expect(yesOrNo(t)).toBeNull());
});

it("knows noises from words", () => {
  for (const t of ["", "Ähm.", "Hm, hm", "Uh"]) expect(isNoise(t)).toBe(true);
  for (const t of ["Ja", "Ähm, wie spät ist es?", "Hmmingbird"]) expect(isNoise(t)).toBe(false);
});

it("follows the language of what was said", () => {
  expect(langOf("Wie wird das Wetter morgen?", "en")).toBe("de");
  expect(langOf("What's the weather tomorrow?", "de")).toBe("en");
  expect(langOf("Öffne Spotify", "en")).toBe("de");
  expect(langOf("Spotify", "de")).toBe("de");
  expect(langOf("Spotify", "en")).toBe("en");
  expect(langOf("Open the Datei von gestern", "en")).toBe("en");
});

it("waits when a sentence breaks off", () => {
  for (const t of ["Stell einen Timer auf", "Such mir die Datei mit dem.", "Und dann,", "Ich möchte ähm"]) expect(soundsUnfinished(t)).toBe(true);
  for (const t of ["Wie spät ist es?", "Stell einen Timer auf fünf Minuten.", ""]) expect(soundsUnfinished(t)).toBe(false);
});

it("recognises its own voice", () => {
  const spoken = "Morgen wird es sonnig bei acht Grad. Am Abend regnet es.";
  expect(isEcho("wird es sonnig bei acht", spoken)).toBe(true);
  expect(isEcho("", spoken)).toBe(true);
  expect(isEcho("Und wie wird es am Sonntag?", spoken)).toBe(false);
});
