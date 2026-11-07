import type { ReactNode } from "react";

/**
 * A small Markdown renderer for the docs that ship inside the app: headings, paragraphs, lists,
 * tables, block quotes, fenced code, inline code, bold, italics, links and backslash escapes. It
 * builds React elements, never HTML, so nothing in a document can inject markup.
 */

export type OpenLink = (url: string) => void;

export type RenderOptions = {
  /** Leave out a leading `# Title`: the viewer already shows the document's title. */
  dropTitle?: boolean;
};

const isExternal = (url: string) => /^https?:\/\//i.test(url);

/** GitHub's heading anchor: lower case, punctuation dropped, spaces to hyphens. */
export const anchorId = (heading: string) =>
  "doc-" +
  heading
    .replace(/[`*_]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s/g, "-");

const scrollToAnchor = (anchor: string) => {
  document.getElementById(`doc-${decodeURIComponent(anchor)}`)?.scrollIntoView?.({ block: "start" });
};

const INLINE = new RegExp(
  [
    String.raw`(?<escape>\\[\\\x60*_{}\[\]()#+\-.!|>])`,
    String.raw`(?<code>\x60[^\x60]+\x60)`,
    String.raw`(?<bold>\*\*(?:[^*]|\*(?!\*))+?\*\*)`,
    String.raw`(?<link>\[(?<label>[^\]]+)\]\((?<url>(?:[^()\s]|\([^()\s]*\))+)\))`,
    String.raw`(?<em>\*(?![\s*])(?:\x60[^\x60]*\x60|[^*\x60])+?\*|(?<!\w)_(?![\s_])(?:\x60[^\x60]*\x60|[^_\x60])+?_(?!\w))`,
  ].join("|"),
  "g",
);

export function renderInline(text: string, openLink: OpenLink, keyPrefix = "i"): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = new RegExp(INLINE.source, INLINE.flags);
  let last = 0;
  let match: RegExpExecArray | null;
  let n = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const token = match[0];
    const groups = match.groups ?? {};
    const key = `${keyPrefix}-${n++}`;
    if (groups.escape) {
      out.push(token.slice(1));
    } else if (groups.code) {
      out.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else if (groups.bold) {
      out.push(<strong key={key}>{renderInline(token.slice(2, -2), openLink, key)}</strong>);
    } else if (groups.link) {
      const label = renderInline(groups.label, openLink, key);
      const url = groups.url;
      if (isExternal(url)) {
        out.push(
          <button key={key} type="button" className="doc-link" onClick={() => openLink(url)}>
            {label}
          </button>,
        );
      } else if (url.startsWith("#")) {
        out.push(
          <button key={key} type="button" className="doc-link" onClick={() => scrollToAnchor(url.slice(1))}>
            {label}
          </button>,
        );
      } else {
        // A link to another file in the repository: there is nothing to open in the app.
        out.push(<span key={key}>{label}</span>);
      }
    } else {
      out.push(<em key={key}>{renderInline(token.slice(1, -1), openLink, key)}</em>);
    }
    last = match.index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** The cells of a table row. An escaped pipe (`\|`) belongs to the cell, as in GitHub's tables. */
const cells = (row: string) =>
  row
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, "|"));

const isTableSeparator = (line: string) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line);
const listItem = /^\s*(?:[-*+]|\d+\.)\s+(.*)$/;

export function renderMarkdown(source: string, openLink: OpenLink, options: RenderOptions = {}): ReactNode[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;
  const next = () => `b-${key++}`;

  if (options.dropTitle) {
    while (i < lines.length && /^\s*$/.test(lines[i])) i++;
    if (/^#\s/.test(lines[i] ?? "")) i++;
  }

  while (i < lines.length) {
    const line = lines[i];

    if (/^\s*$/.test(line)) {
      i++;
      continue;
    }

    const fence = line.match(/^\s*```/);
    if (fence) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i++]);
      i++;
      blocks.push(
        <pre key={next()}>
          <code>{code.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = Math.min(heading[1].length + 1, 6);
      const k = next();
      const id = anchorId(heading[2]);
      const content = renderInline(heading[2], openLink, k);
      blocks.push(
        level === 2 ? (
          <h2 key={k} id={id}>
            {content}
          </h2>
        ) : level === 3 ? (
          <h3 key={k} id={id}>
            {content}
          </h3>
        ) : (
          <h4 key={k} id={id}>
            {content}
          </h4>
        ),
      );
      i++;
      continue;
    }

    if (line.trim().startsWith("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith("|")) rows.push(cells(lines[i++]));
      const k = next();
      blocks.push(
        <div key={k} className="doc-table">
          <table>
            <thead>
              <tr>
                {head.map((cell, c) => (
                  <th key={c}>{renderInline(cell, openLink, `${k}-h${c}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c}>{renderInline(cell, openLink, `${k}-${r}-${c}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    if (line.startsWith(">")) {
      const quote: string[] = [];
      while (i < lines.length && lines[i].startsWith(">")) quote.push(lines[i++].replace(/^>\s?/, ""));
      const k = next();
      blocks.push(<blockquote key={k}>{renderInline(quote.join(" "), openLink, k)}</blockquote>);
      continue;
    }

    if (listItem.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: string[] = [];
      while (i < lines.length && (listItem.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        const item = lines[i].match(listItem);
        if (item) items.push(item[1]);
        else items[items.length - 1] += " " + lines[i].trim();
        i++;
      }
      const k = next();
      const children = items.map((item, n) => <li key={n}>{renderInline(item, openLink, `${k}-${n}`)}</li>);
      blocks.push(ordered ? <ol key={k}>{children}</ol> : <ul key={k}>{children}</ul>);
      continue;
    }

    const paragraph: string[] = [];
    while (
      i < lines.length &&
      !/^\s*$/.test(lines[i]) &&
      !/^(#{1,6})\s/.test(lines[i]) &&
      !/^\s*```/.test(lines[i]) &&
      !listItem.test(lines[i]) &&
      !lines[i].startsWith(">") &&
      !lines[i].trim().startsWith("|")
    ) {
      paragraph.push(lines[i++].trim());
    }
    if (!paragraph.length) {
      // A line no rule takes, such as a lone table row: show it as text.
      paragraph.push(lines[i++].trim());
    }
    const k = next();
    blocks.push(<p key={k}>{renderInline(paragraph.join(" "), openLink, k)}</p>);
  }
  return blocks;
}
