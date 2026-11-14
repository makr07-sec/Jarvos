// The language of JarvOS's own windows (Settings, the first-start guide, the
// orb's labels and hints). It follows Settings → Audio & Voice → Language:
// German for "Deutsch", and for "English + Deutsch" on a German system;
// English otherwise, as French and Italian replies are English too.
//
// Texts sit where they are used, as tr("English", "Deutsch"), so a text can
// never be missing in one language. German is Swiss Standard German (ss, no
// ß), addressing the user as "du", like the spoken replies (i18n/voice.ts).

import { startLang, type VoiceLang } from "./voice";

/** Picks the English or the German text. */
export type Tr = (en: string, de: string) => string;

export function uiLang(configLanguage: string): VoiceLang {
  return startLang(configLanguage, typeof navigator === "undefined" ? "" : navigator.language);
}

const pickEnglish: Tr = (en) => en;
const pickGerman: Tr = (_en, de) => de;

/** English texts: the default for code that runs before a language is known. */
export const english: Tr = pickEnglish;

export function translator(lang: VoiceLang): Tr {
  return lang === "de" ? pickGerman : pickEnglish;
}
