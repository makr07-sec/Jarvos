// Settings → HelveticLabs: connects the owner's JarvOS with their HelveticLabs
// account, so Claude can use the apps they sign in to with it
// (docs/ASSISTANT.md). Signing in and allowing it happens in the browser.

import { useCallback, useEffect, useState } from "react";
import { hub, type HubStatus } from "../conversation/bridge";
import type { Tr } from "../i18n/ui";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export default function HubSettings({ tr }: { tr: Tr }) {
  const [status, setStatus] = useState<HubStatus | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const look = useCallback(() => hub.status().then(setStatus, (e: unknown) => setError(message(e))), []);
  useEffect(() => void look(), [look]);

  /** Whatever comes of it, the list shows how things are afterwards. */
  const change = async (work: () => Promise<HubStatus>) => {
    setError("");
    try {
      setStatus(await work());
    } catch (e) {
      setError(message(e));
      await look();
    }
  };

  const connect = async () => {
    setConnecting(true);
    await change(hub.connect);
    setConnecting(false);
  };

  const disconnect = async () => {
    setBusy(true);
    await change(hub.disconnect);
    setBusy(false);
  };

  return (
    <fieldset className="settings-section">
      <legend>HelveticLabs</legend> {/* i18n-ignore: a name */}
      <div className="settings-note">
        {tr(
          "Connect JarvOS with your HelveticLabs account. In a conversation Claude can then use the apps you sign in to with it, for example your notes.",
          "Verbinde JarvOS mit deinem HelveticLabs-Konto. Im Gespräch kann Claude dann die Apps benutzen, bei denen du dich damit anmeldest, zum Beispiel deine Notizen.",
        )}
      </div>
      <ul className="settings-talk-rules">
        <li>
          <strong>{tr("Without asking:", "Ohne Nachfrage:")}</strong> {tr("reading.", "lesen.")}
        </li>
        <li>
          <strong>{tr("Only after your yes:", "Erst nach deinem Ja:")}</strong> {tr("creating something or ticking it off.", "etwas erstellen oder abhaken.")}
        </li>
        <li>
          <strong>{tr("Never:", "Nie:")}</strong>{" "}
          {tr("deleting, buying, sending messages, changing your account or settings.", "löschen, kaufen, Nachrichten senden, Konto oder Einstellungen ändern.")}
        </li>
      </ul>
      <div className="settings-note">{tr("What Claude reads there goes to Anthropic.", "Was Claude dort liest, geht an Anthropic.")}</div>

      {status && !status.connected && !connecting && (
        <div className="settings-row settings-talk-row">
          <button type="button" onClick={() => void connect()}>
            {tr("Connect with HelveticLabs", "Mit HelveticLabs verbinden")}
          </button>
        </div>
      )}
      {connecting && (
        <div className="settings-row settings-talk-row" role="status">
          <span>{tr("Your browser is open: sign in there and press “Allow”.", "Dein Browser ist offen: Melde dich dort an und drück „Erlauben“.")}</span>
          <button type="button" onClick={() => void hub.cancel()}>
            {tr("Cancel", "Abbrechen")}
          </button>
        </div>
      )}
      {status?.connected && !connecting && (
        <>
          <h3 className="settings-subhead">{tr("Connected apps", "Verbundene Apps")}</h3>
          {status.apps.length > 0 && (
            <ul className="settings-talk-list">
              {status.apps.map((app) => (
                <li key={app.name}>
                  <span>
                    {app.problem ? (
                      <span className="settings-warn">{app.problem.includes(app.name) ? app.problem : `${app.name}: ${app.problem}`}</span>
                    ) : (
                      `${app.name}: ${app.writes ? tr("reads, and changes things only after your yes", "liest, und ändert nur nach deinem Ja etwas") : tr("reads", "liest")}`
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {status.apps.length === 0 && !status.problem && (
            <div className="settings-note">{tr("No app offers anything to JarvOS yet.", "Noch bietet keine App etwas für JarvOS an.")}</div>
          )}
          <div className="settings-row settings-talk-row">
            <button type="button" className="danger" onClick={() => void disconnect()} disabled={busy}>
              {tr("Disconnect", "Trennen")}
            </button>
          </div>
        </>
      )}
      {(error || status?.problem) && (
        <div className="settings-error" role="alert">
          {error || status?.problem}
        </div>
      )}
    </fieldset>
  );
}
