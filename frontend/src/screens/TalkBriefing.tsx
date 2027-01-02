// Settings → Conversation: what the briefing may use, and how long answers
// take. Mail and calendar are off until they are switched on here.

import { useState } from "react";
import { assistantWish, type Wishes } from "../conversation/bridge";
import { speed, type Speed } from "../conversation/speed";
import type { Tr } from "../i18n/ui";

interface Props {
  wishes: Wishes;
  /** Saved: Settings shows the new state. */
  changed: (wishes: Wishes) => void;
  failed: (reason: unknown) => void;
  tr: Tr;
  locale: string;
}

export default function TalkBriefing({ wishes, changed, failed, tr, locale }: Props) {
  const [place, setPlace] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const saved = wishes.place?.name ?? "";

  const wish = async (change: Parameters<typeof assistantWish>[0]) => {
    setBusy(true);
    try {
      changed(await assistantWish(change));
      if (change.place !== undefined) setPlace(null);
    } catch (e) {
      failed(e);
    }
    setBusy(false);
  };

  const seconds = (ms: number) => (ms / 1000).toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const parts = (s: Speed) =>
    tr(
      `${seconds(s.total)} s (listening ${seconds(s.hear)}, thinking ${seconds(s.think)}, speaking ${seconds(s.speak)})`,
      `${seconds(s.total)} s (hören ${seconds(s.hear)}, denken ${seconds(s.think)}, sprechen ${seconds(s.speak)})`,
    );
  const [claude, own] = [speed(false), speed(true)];

  return (
    <>
      <h3 className="settings-subhead">{tr("The briefing", "Das Briefing")}</h3>
      <div className="settings-note">
        {tr(
          "Say “good morning” or “what’s on today?”. For every morning: “Give me the briefing at seven on weekdays”.",
          "Sag „guten Morgen“ oder „was steht heute an?“. Für jeden Morgen: „Gib mir werktags um sieben das Briefing“.",
        )}
      </div>
      <form
        className="settings-row settings-talk-row"
        onSubmit={(e) => {
          e.preventDefault();
          void wish({ place: place ?? saved });
        }}
      >
        <label htmlFor="talk-place">{tr("Town for the weather", "Ort für das Wetter")}</label>
        <input id="talk-place" type="text" maxLength={80} value={place ?? saved} onChange={(e) => setPlace(e.target.value)} />
        <button type="submit" disabled={busy || place === null || place.trim() === saved}>
          {tr("Save", "Speichern")}
        </button>
      </form>
      <div className="settings-row settings-talk-row settings-talk-check">
        <label htmlFor="talk-news">{tr("Headlines (BBC)", "Schlagzeilen (SRF)")}</label>
        <input id="talk-news" type="checkbox" checked={wishes.news} disabled={busy} onChange={(e) => void wish({ news: e.target.checked })} />
      </div>
      <div className="settings-row settings-talk-row settings-talk-check">
        <label htmlFor="talk-mail">{tr("Gmail and Google Calendar", "Gmail und Google-Kalender")}</label>
        <input id="talk-mail" type="checkbox" checked={wishes.mail} disabled={busy} onChange={(e) => void wish({ mail: e.target.checked })} />
      </div>
      <div className="settings-note">
        {tr(
          "Uses the connections of your own Claude account (claude.ai → Settings → Connectors). JarvOS can only read: it never sends, changes or deletes a mail or an event. What it reads goes to Anthropic, like everything Claude looks at.",
          "Nutzt die Verbindungen deines eigenen Claude-Kontos (claude.ai → Einstellungen → Konnektoren). JarvOS kann nur lesen: Es sendet, ändert und löscht nie eine Mail oder einen Termin. Was es liest, geht an Anthropic, wie alles, was Claude ansieht.",
        )}
      </div>
      {(claude || own) && (
        <>
          <h3 className="settings-subhead">{tr("How fast it answers", "Wie schnell es antwortet")}</h3>
          <div className="settings-note">{tr("From your last word to the first sound, in the middle of the last answers:", "Von deinem letzten Wort bis zum ersten Ton, in der Mitte der letzten Antworten:")}</div>
          <ul className="settings-talk-rules">
            {claude && <li>{tr(`With Claude: ${parts(claude)}`, `Mit Claude: ${parts(claude)}`)}</li>}
            {own && <li>{tr(`By itself: ${parts(own)}`, `Von selbst: ${parts(own)}`)}</li>}
          </ul>
        </>
      )}
    </>
  );
}
