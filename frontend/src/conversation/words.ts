// What the conversation reads out of a transcript by itself, without asking
// Claude: the wake word in front, "stop", yes and no, the language, whether a
// sentence sounds finished, and whether JarvOS only heard its own voice.

import { parseConfirmation } from "../llm/intent";
import type { VoiceLang } from "../i18n/voice";

/** Lower case, no punctuation, single spaces. */
export function plain(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The recogniser hears the wake word in many spellings. */
const WAKE = /^\s*(?:(?:hey|hei|hay|hallo|ok|okay|hi)[\s,.!]+)?(?:jarvis|jarwis|jarves|jarvos|dscharvis|tscharvis|charvis|travis)(?![\p{L}])[\s,.!?:–-]*/iu;

/** What was said without "Hey Jarvis" in front. */
export function withoutWakeWord(text: string): string {
  const rest = text.replace(WAKE, "").trim();
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

const STOP = /^(?:stop|stopp|halt|ruhe|sei still|still|pause|psst|hör auf|be quiet|quiet|enough|genug)$/;
const BYE_WORDS =
  "(?:danke(?:schön| dir| schön| vielmals)?|vielen dank|merci|thanks|thank you|das wars|das war's|das war es|das war alles|das ist alles|schluss|fertig|tschüss|ciao|bis später|bis bald|gute nacht|that's all|that's it|that is all|never mind|nevermind|vergiss es|goodbye|good night|bye)";
/** "Danke", "Okay, danke, das wars", "Super, danke und gute Nacht". */
const BYE = new RegExp(`^(?:(?:ok|okay|gut|super|perfekt|perfect|great|nein|no) )*${BYE_WORDS}(?: (?:und |and )?${BYE_WORDS})*$`);

/** "stop": be quiet, but keep listening. "bye": the conversation is over. */
export function command(text: string): "stop" | "bye" | null {
  const t = plain(text).replace(/ (?:jarvis|jarvos)$/, "");
  if (STOP.test(t)) return "stop";
  return BYE.test(t) ? "bye" : null;
}

/** Only noises, no words: not worth a request. */
export function isNoise(text: string): boolean {
  return /^(?:(?:äh|ähm|öh|öhm|hm|hmm|mhm|mm|uh|um|ah|oh|eh)(?: |$))*$/.test(plain(text));
}

const BUT = /(?:^| )(?:aber|sondern|moment|warte|wart|erst|zuerst|statt|stattdessen|lieber|anders|but|wait|instead|rather|first)(?: |$)/;

/** The answer to a yes/no question. Anything that is more than a plain yes or
 *  no ("ja, aber in den anderen Ordner") is null: it goes to Claude as a new
 *  request, and the question counts as a no. */
export function yesOrNo(text: string): "yes" | "no" | null {
  const t = plain(text);
  const answer = parseConfirmation(t);
  if (answer === null || BUT.test(` ${t.replace("lieber nicht", "nicht")} `)) return null;
  const words = t.split(" ").length;
  return words <= (answer === "yes" ? 6 : 4) ? answer : null;
}

const GERMAN =
  /(?:^| )(?:ich|du|mir|mich|dir|dich|uns|und|oder|der|das|dem|des|ist|sind|war|nicht|kein|keine|bitte|öffne|zeig|zeige|such|suche|starte|spiel|stell|stelle|mach|mache|wie|wer|wo|wann|warum|wieso|welche|welcher|welches|spät|heute|morgen|gestern|auf|für|zum|zur|eine|einen|einem|einer|ein|dann|noch|mal|schon|danke|wird|kannst|hast|gibt|es|im|vom|bei|nach|uhr|minuten|sekunden|stunden|wetter)(?= |$)|[äöü]/;
const ENGLISH =
  /(?:^| )(?:the|what|what's|is|are|you|your|my|me|please|open|show|how|who|where|when|why|which|tomorrow|today|and|or|for|with|of|to|it|it's|this|that|minutes|seconds|hours|weather|do|does|can|could|would|i|i'm|thanks)(?= |$)/;

/** The language of a text; what was spoken before when it is unclear. */
export function langOf(text: string, before: VoiceLang): VoiceLang {
  const t = plain(text);
  const german = GERMAN.test(t);
  const english = ENGLISH.test(t);
  if (german === english) {
    if (!german) return before;
    const count = (words: RegExp) => t.split(" ").filter((w) => words.test(w)).length;
    const [de, en] = [count(GERMAN), count(ENGLISH)];
    return de === en ? before : de > en ? "de" : "en";
  }
  return german ? "de" : "en";
}

const OPEN_END =
  /(?:^| )(?:und|oder|aber|dass|weil|wenn|ob|als|mit|ohne|für|der|die|das|den|dem|ein|eine|einen|einem|einer|mein|meine|meinen|zu|zum|zur|im|in|am|an|auf|von|vom|bei|nach|also|and|or|but|because|if|with|without|for|the|a|an|my|to|of|on|at|from|so|äh|ähm|öhm|uh|um)$/;

/** The sentence breaks off ("stell einen Timer auf ..."): wait longer. */
export function soundsUnfinished(text: string): boolean {
  return /[,–-]\s*$/.test(text) || OPEN_END.test(plain(text));
}

/** The microphone picked up JarvOS's own voice: nearly every word was just
 *  spoken by it. */
export function isEcho(text: string, spoken: string): boolean {
  const heard = plain(text).split(" ").filter(Boolean);
  if (heard.length === 0) return true;
  const own = new Set(plain(spoken).split(" "));
  const known = heard.filter((w) => own.has(w)).length;
  return known / heard.length >= 0.75;
}
