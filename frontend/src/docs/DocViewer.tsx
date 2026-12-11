import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DOCS, type DocId } from "./docs";
import { renderMarkdown } from "./markdown";
import { tr } from "../i18n/ui";

type OpenResult = { ok: boolean; error?: string };

const FOCUSABLE = "button, [href], [tabindex]:not([tabindex='-1'])";

/** One of the bundled docs, over the settings, until Close or Escape. */
export default function DocViewer({
  doc,
  onClose,
  openLink,
}: {
  doc: DocId;
  onClose: () => void;
  openLink: (url: string) => Promise<OpenResult>;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [linkError, setLinkError] = useState("");
  const { title, source } = DOCS[doc];

  const open = useCallback(
    (url: string) => {
      setLinkError("");
      void openLink(url).then((res) => {
        if (!res.ok) setLinkError(res.error ?? tr("Couldn't open the link.", "Der Link liess sich nicht öffnen."));
      });
    },
    [openLink],
  );
  const body = useMemo(() => renderMarkdown(source, open, { dropTitle: true }), [source, open]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      // Keep Tab inside the panel: the settings behind it are hidden.
      const panel = panelRef.current;
      if (e.key !== "Tab" || !panel) return;
      const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      const inside = active instanceof Node && panel.contains(active);
      if (e.shiftKey && (active === first || !inside)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !inside)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus();
    };
  }, [onClose]);

  return (
    <div className="doc-overlay" role="presentation" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={panelRef} className="doc-panel" role="dialog" aria-modal="true" aria-labelledby="doc-title">
        <div className="doc-header">
          <h1 id="doc-title">{tr(title.en, title.de)}</h1>
          <button ref={closeRef} type="button" onClick={onClose}>
            {tr("Close", "Schliessen")}
          </button>
        </div>
        {linkError && (
          <div className="doc-error settings-error" role="alert">
            {linkError}
          </div>
        )}
        {/* Focusable so the keyboard can scroll it. */}
        <div className="doc-body" tabIndex={0}>
          {body}
        </div>
      </div>
    </div>
  );
}
