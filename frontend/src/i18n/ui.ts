// The language of JarvOS's own windows (Settings, the first-start guide, the
// orb's labels and hints). It follows Settings → Audio & Voice → Language:
// German for "Deutsch", and for "English + Deutsch" on a German system;
// English otherwise, as French and Italian replies are English too.
//
// Texts sit where they are used, as tr("English", "Deutsch"), so a text can
// never be missing in one language. German is Swiss Standard German (ss, no
// sharp s), addressing the user as "du", like the spoken replies
// (i18n/voice.ts).

import type { ReactNode } from "react";
import { startLang, type VoiceLang } from "./voice";

/** Picks the English or the German text (or the English or German JSX). */
export interface Tr {
  (en: string, de: string): string;
  (en: ReactNode, de: ReactNode): ReactNode;
}

export function uiLang(configLanguage: string): VoiceLang {
  return startLang(configLanguage, typeof navigator === "undefined" ? "" : navigator.language);
}

const pickEnglish = ((en: ReactNode) => en) as Tr;
const pickGerman = ((_en: ReactNode, de: ReactNode) => de) as Tr;

/** English texts: the default for code that runs before a language is known. */
export const english: Tr = pickEnglish;

export function translator(lang: VoiceLang): Tr {
  return lang === "de" ? pickGerman : pickEnglish;
}

let windowLang: VoiceLang = "en";

/** Each window says which language it shows, for the code below the screens. */
export function setUiLang(lang: VoiceLang): void {
  windowLang = lang;
}

/** tr() for code that has no translator handed to it (errors thrown by the
 *  microphone, the model, the platform layer): this window's language. */
export const tr = ((en: ReactNode, de: ReactNode) => (windowLang === "de" ? de : en)) as Tr;
