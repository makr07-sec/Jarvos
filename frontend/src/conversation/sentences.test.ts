import { expect, it } from "vitest";
import { Sentences } from "./sentences";

function cut(text: string, step = 3): string[] {
  const s = new Sentences();
  const out: string[] = [];
  for (let i = 0; i < text.length; i += step) out.push(...s.push(text.slice(i, i + step)));
  return [...out, ...s.flush()];
}

it("hands out a sentence as soon as the next one begins", () => {
  const s = new Sentences();
  expect(s.push("Es ist halb acht.")).toEqual([]);
  expect(s.push(" Noch")).toEqual(["Es ist halb acht."]);
  expect(s.push(" etwas?\nJa")).toEqual(["Noch etwas?"]);
  expect(s.flush()).toEqual(["Ja"]);
  expect(s.flush()).toEqual([]);
});

it.each([
  ["Am 3. Januar, z. B. um 14.30 Uhr.", ["Am 3. Januar, z. B. um 14.30 Uhr."]],
  ["Es sind ca. 3.5 Grad. Und Wind.", ["Es sind ca. 3.5 Grad.", "Und Wind."]],
  ["Wirklich?! Ja … gut.", ["Wirklich?!", "Ja …", "gut."]],
  ["  \n \n Hallo. \n", ["Hallo."]],
  ["- !", []],
])("%s", (text, sentences) => {
  for (const step of [1, 4, 100]) expect(cut(text, step)).toEqual(sentences);
});

it("starts sooner: only the first part may end at a comma", () => {
  expect(cut("Fünfzehn Sekunden für den Tee, läuft. Gut.")).toEqual(["Fünfzehn Sekunden für den Tee, läuft.", "Gut."]);
  const long = "Morgen wird es in Bern meistens sonnig, am Nachmittag ziehen dann aber Wolken auf. Übermorgen regnet es am Vormittag kräftig, danach nicht.";
  expect(cut(long)).toEqual([
    "Morgen wird es in Bern meistens sonnig,",
    "am Nachmittag ziehen dann aber Wolken auf.",
    "Übermorgen regnet es am Vormittag kräftig, danach nicht.",
  ]);
});

it("doesn't let a sentence grow without end", () => {
  const parts = cut(`Kurz. ${"viele Wörter hintereinander, ".repeat(20)}Schluss.`, 7);
  expect(Math.max(...parts.map((p) => p.length))).toBeLessThan(260);
  expect(parts.join(" ")).toContain("Schluss.");
});
