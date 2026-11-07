import { useEffect, useRef } from "react";
import { DOCS, type DocId } from "./docs";
import { renderMarkdown, type OpenLink } from "./markdown";

/** One of the bundled docs, over the settings, until Close or Escape. */
export default function DocViewer({ doc, onClose, openLink }: { doc: DocId; onClose: () => void; openLink: OpenLink }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const { title, source } = DOCS[doc];

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus();
    };
  }, [onClose]);

  return (
    <div className="doc-overlay" role="presentation" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="doc-panel" role="dialog" aria-modal="true" aria-labelledby="doc-title">
        <div className="doc-header">
          <h1 id="doc-title">{title}</h1>
          <button ref={closeRef} type="button" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="doc-body">{renderMarkdown(source, openLink)}</div>
      </div>
    </div>
  );
}
