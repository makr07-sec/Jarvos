// What JarvOS itself says and shows in the voice loop, in English and German.
// The language follows each command (the speech recognizer detects it), so a
// German request gets a German reply. The windows' own texts are in i18n/ui.ts.

import type { NoteHit } from "../types";

export type VoiceLang = "en" | "de";

/** "de", "de-CH", "de_DE" → "de"; everything else → "en". */
export function voiceLang(code: string | null | undefined): VoiceLang {
  return (code ?? "").trim().toLowerCase().startsWith("de") ? "de" : "en";
}

/** Words and letters that are common in short German commands and rare in
 *  English ones. Only for text whose language no recognizer reported (a
 *  typed command, the browser's recognizer). No words English uses too
 *  ("was", "die", "den", "mit", "von"), and no bare umlauts ("Motörhead"). */
const GERMAN_HINT =
  // The sharp s is matched, never shown. i18n-ignore
  /ß|(^|\s)(ich|du|mir|mich|uns|und|oder|der|das|dem|ist|sind|nicht|bitte|öffne|offne|zeig|zeige|such|suche|starte|spiel|spiele|wie|wer|wann|warum|wieso|spät|heute|morgen|gestern|erinnere|merk|merke|nein|ja|auf|für|zum|zur|eine|einen|ein|dann|noch|mal|schon|danke)(?=\s|$)/;

export function guessLang(text: string): VoiceLang {
  const words = text.toLowerCase().replace(/[.,!?;:…—–"„“”()]/g, " ");
  return GERMAN_HINT.test(words) ? "de" : "en";
}

/** The language of the first reply, before any command was heard. */
export function startLang(configLanguage: string, browserLanguage: string): VoiceLang {
  return configLanguage === "auto" ? voiceLang(browserLanguage) : voiceLang(configLanguage);
}

export interface VoiceText {
  /** BCP 47 tag for dates, times and the speech voice. */
  locale: string;
  /** Spoken name of the language, for the model prompt. */
  languageName: string;
  notKnown: string;
  opening(name: string): string;
  running(name: string): string;
  whatNumber(param: string): string;
  whatValue(params: string[]): string;
  whichOne(names: string[]): string;
  scriptsOff: string;
  onlyRegisteredScripts: string;
  unregisteredScriptConfirm: string;
  unregisteredScriptWarning(target: string): string;
  notOnAllowlist: string;
  notOnAllowlistConfirm(target: string): string;
  notOnAllowlistWarning(target: string): string;
  confirmSkill(name: string): string;
  time(time: string): string;
  date(date: string): string;
  step(index: number, message: string): string;
  onIt(labels: string[]): string;
  goAheadAll(count: number, labels: string[]): string;
  sayAnotherWay: string;
  notSure: string;
  whatRemember: string;
  savedToInbox: string;
  whatLookUp: string;
  notesSearchOff: string;
  tooManySteps(max: number): string;
  // Captions of the voice loop (state/useJarvos.ts)
  listening: string;
  yes: string;
  thinking: string;
  stillThinking: string;
  askingClaude: string;
  done: string;
  cancelled: string;
  didntCatch: string;
  didntWork: string;
  yesOrNo(question: string): string;
  inProgress(verb: "open" | "run", label: string): string;
  stepProgress(verb: "open" | "run", label: string, index: number, total: number): string;
  stepFailed(index: number, label: string, reason: string): string;
  savingNote: string;
  noteNotSaved: string;
  searchingNotes: string;
  nothingInNotes(topic: string): string;
  onlyLockedNotes: string;
  foundInNotes(hits: NoteHit[]): string;
  ollamaDown: string;
  micUnavailable: string;
  // Built-in placeholders (dispatch/dispatch.ts)
  clipboardOnlyUrl: string;
  clipboardUnreadable: string;
  clipboardEmpty: string;
  clipboardTooLong: string;
  timedOut: string;
  // Custom connection (developer options)
  askingConnector(name: string): string;
  passOnConfirm(name: string, text: string): string;
  whatPassOn: string;
  whichNumber: string;
  approveOrReject: string;
  noSuchItem(n: number): string;
  cantDecideItem(n: number): string;
  confirmDecision(decision: "approve" | "reject", title: string): string;
}

const and = (items: string[], word: string): string =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} ${word} ${items[items.length - 1]}`;

const EN: VoiceText = {
  locale: "en-GB",
  languageName: "English",
  notKnown: "I don't know how to do that.",
  opening: (name) => `Opening ${name}.`,
  running: (name) => `Running ${name}.`,
  whatNumber: (p) => `What number should I use for ${p}?`,
  whatValue: (ps) => `What should I use for ${ps.join(" and ")}?`,
  whichOne: (names) => `Which one — ${names.join(" or ")}?`,
  scriptsOff: "Scripts are turned off in Settings.",
  onlyRegisteredScripts: "I only run scripts you've registered in Settings.",
  unregisteredScriptConfirm: "That script isn't registered. Run it anyway?",
  unregisteredScriptWarning: (t) => `“${t}” is a script you haven't registered.`,
  notOnAllowlist: "That's not on your allowlist.",
  notOnAllowlistConfirm: (t) => `“${t}” isn't on your allowlist. Open it anyway?`,
  notOnAllowlistWarning: (t) => `“${t}” isn't on your allowlist.`,
  confirmSkill: (name) => `Should I go ahead — ${name}?`,
  time: (t) => `It's ${t}.`,
  date: (d) => `Today is ${d}.`,
  step: (i, m) => `Step ${i}: ${m}`,
  onIt: (labels) => `On it: ${labels.join(", then ")}.`,
  goAheadAll: (n, labels) => `Should I go ahead with all ${n}: ${labels.join(", then ")}?`,
  sayAnotherWay: "Could you say that another way?",
  notSure: "I'm not sure I understood — could you rephrase?",
  whatRemember: "What should I remember?",
  savedToInbox: "Saved to your inbox.",
  whatLookUp: "What should I look up in your notes?",
  notesSearchOff: "Reading your notes aloud is off. Turn it on in Settings under SignalForge inbox.",
  tooManySteps: (max) => `That's more than ${max} steps at once. Ask for fewer.`,
  listening: "Listening…",
  yes: "Yes?",
  thinking: "Thinking…",
  stillThinking: "Still thinking…",
  askingClaude: "Asking Claude…",
  done: "Done.",
  cancelled: "Cancelled.",
  didntCatch: "Didn't catch that.",
  didntWork: "That didn't work.",
  yesOrNo: (q) => `${q} — yes or no?`,
  inProgress: (verb, label) => `${verb === "run" ? "Running" : "Opening"} ${label}…`,
  stepProgress: (verb, label, i, n) => `${verb === "run" ? "Running" : "Opening"} ${label}… (${i} of ${n})`,
  stepFailed: (i, label, reason) => `Step ${i} (${label}): ${reason}`,
  savingNote: "Saving to your SignalForge inbox…",
  noteNotSaved: "The note wasn't saved.",
  searchingNotes: "Looking through your notes…",
  nothingInNotes: (topic) => `I found nothing about “${topic}” in your notes.`,
  onlyLockedNotes: "Only notes locked with a PIN match. Open SignalForge to read them.",
  foundInNotes: ([best, ...rest]) => {
    const name = (h: NoteHit) => `“${h.title.trim() || "Untitled"}”`;
    const head = best.excerpt
      ? `Your best match is ${name(best)}: ${best.excerpt}`
      : `Your best match is ${name(best)}.`;
    const more = rest.map(name);
    return more.length ? `${head} Also: ${and(more, "and")}.` : head;
  },
  ollamaDown: "I can't reach the local model — is Ollama running?",
  micUnavailable: "Couldn't open the microphone.",
  clipboardOnlyUrl: "The clipboard can only go into a web address.",
  clipboardUnreadable: "I couldn't read the clipboard.",
  clipboardEmpty: "The clipboard is empty.",
  clipboardTooLong: "The text on the clipboard is too long.",
  timedOut: "The action timed out.",
  askingConnector: (name) => `Asking ${name}…`,
  passOnConfirm: (name, text) => `Pass this on to ${name}: “${text}”?`,
  whatPassOn: "What should I pass on?",
  whichNumber: "Which number?",
  approveOrReject: "Approve or reject?",
  noSuchItem: (n) => `There's no number ${n} waiting.`,
  cantDecideItem: (n) => `Number ${n} can't be decided by voice. Please decide it there.`,
  confirmDecision: (d, title) => (d === "approve" ? `Approve “${title}”?` : `Reject “${title}”?`),
};

// Swiss Standard German spelling (ss, no sharp s), understood everywhere.
const DE: VoiceText = {
  locale: "de-CH",
  languageName: "German",
  notKnown: "Das kann ich nicht.",
  opening: (name) => `Ich öffne ${name}.`,
  running: (name) => `Ich starte ${name}.`,
  whatNumber: (p) => `Welche Zahl soll ich für ${p} nehmen?`,
  whatValue: (ps) => `Was soll ich für ${and(ps, "und")} nehmen?`,
  whichOne: (names) => `Welches – ${and(names, "oder")}?`,
  scriptsOff: "Skripte sind in den Einstellungen ausgeschaltet.",
  onlyRegisteredScripts: "Ich führe nur Skripte aus, die du in den Einstellungen eingetragen hast.",
  unregisteredScriptConfirm: "Dieses Skript ist nicht eingetragen. Trotzdem ausführen?",
  unregisteredScriptWarning: (t) => `„${t}“ ist kein eingetragenes Skript.`,
  notOnAllowlist: "Das steht nicht auf deiner Liste erlaubter Apps und Seiten.",
  notOnAllowlistConfirm: (t) => `„${t}“ steht nicht auf deiner Liste. Trotzdem öffnen?`,
  notOnAllowlistWarning: (t) => `„${t}“ steht nicht auf deiner Liste.`,
  confirmSkill: (name) => `Soll ich loslegen – ${name}?`,
  time: (t) => `Es ist ${t} Uhr.`,
  date: (d) => `Heute ist ${d}.`,
  step: (i, m) => `Schritt ${i}: ${m}`,
  onIt: (labels) => `Mache ich: ${labels.join(", dann ")}.`,
  goAheadAll: (n, labels) => `Soll ich alle ${n} ausführen: ${labels.join(", dann ")}?`,
  sayAnotherWay: "Kannst du das anders sagen?",
  notSure: "Ich bin nicht sicher, ob ich dich verstanden habe – sag es bitte anders.",
  whatRemember: "Was soll ich mir merken?",
  savedToInbox: "In deiner Inbox gespeichert.",
  whatLookUp: "Was soll ich in deinen Notizen nachschauen?",
  notesSearchOff: "Notizen vorlesen ist aus. Schalte es in den Einstellungen unter SignalForge-Inbox ein.",
  tooManySteps: (max) => `Das sind mehr als ${max} Schritte auf einmal. Bitte weniger.`,
  listening: "Ich höre…",
  yes: "Ja?",
  thinking: "Ich denke nach…",
  stillThinking: "Einen Moment noch…",
  askingClaude: "Ich frage Claude…",
  done: "Erledigt.",
  cancelled: "Abgebrochen.",
  didntCatch: "Das habe ich nicht verstanden.",
  didntWork: "Das hat nicht geklappt.",
  yesOrNo: (q) => `${q} – ja oder nein?`,
  inProgress: (verb, label) => `${verb === "run" ? "Ich starte" : "Ich öffne"} ${label}…`,
  stepProgress: (verb, label, i, n) => `${verb === "run" ? "Ich starte" : "Ich öffne"} ${label}… (${i} von ${n})`,
  stepFailed: (i, label, reason) => `Schritt ${i} (${label}): ${reason}`,
  savingNote: "Ich speichere in deine SignalForge-Inbox…",
  noteNotSaved: "Die Notiz wurde nicht gespeichert.",
  searchingNotes: "Ich schaue in deinen Notizen nach…",
  nothingInNotes: (topic) => `Zu „${topic}“ habe ich in deinen Notizen nichts gefunden.`,
  onlyLockedNotes: "Nur Notizen mit PIN passen dazu. Öffne SignalForge, um sie zu lesen.",
  foundInNotes: ([best, ...rest]) => {
    const name = (h: NoteHit) => `„${h.title.trim() || "Ohne Titel"}“`;
    const head = best.excerpt
      ? `Am besten passt ${name(best)}: ${best.excerpt}`
      : `Am besten passt ${name(best)}.`;
    const more = rest.map(name);
    return more.length ? `${head} Ausserdem: ${and(more, "und")}.` : head;
  },
  ollamaDown: "Ich erreiche das lokale Modell nicht – läuft Ollama?",
  micUnavailable: "Ich konnte das Mikrofon nicht öffnen.",
  clipboardOnlyUrl: "Die Zwischenablage kann nur in eine Webadresse.",
  clipboardUnreadable: "Ich konnte die Zwischenablage nicht lesen.",
  clipboardEmpty: "Die Zwischenablage ist leer.",
  clipboardTooLong: "Der Text in der Zwischenablage ist zu lang.",
  timedOut: "Die Aktion hat zu lange gedauert.",
  askingConnector: (name) => `Ich frage ${name}…`,
  passOnConfirm: (name, text) => `An ${name} weitergeben: „${text}“?`,
  whatPassOn: "Was soll ich weitergeben?",
  whichNumber: "Welche Nummer?",
  approveOrReject: "Freigeben oder ablehnen?",
  noSuchItem: (n) => `Nummer ${n} gibt es nicht.`,
  cantDecideItem: (n) => `Nummer ${n} kann ich nicht per Sprache entscheiden. Bitte direkt dort.`,
  confirmDecision: (d, title) => (d === "approve" ? `„${title}“ freigeben?` : `„${title}“ ablehnen?`),
};

export function voiceText(lang: VoiceLang): VoiceText {
  return lang === "de" ? DE : EN;
}
