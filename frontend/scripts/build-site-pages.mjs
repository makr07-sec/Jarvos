// Renders the repo's legal documents into pages of jarvos.app (site/<name>/index.html):
// /privacy, /imprint, /eula, /license and /notices. The site is a static folder
// with no build step, so the pages are committed; CI runs `--check` and fails when
// a document, or the landing page's style or footer, changed without them.
// It also copies the self-hosted fonts and their licenses from the installed
// @fontsource packages to site/fonts/.
//
//   npm run site:pages   write the pages
//   npm run site:check   fail if they are stale, or the site links a raw .md file

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Marked } from "marked";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SITE = resolve(ROOT, "site");
const REPO = "https://github.com/makr07-sec/Jarvos";
const CHECK = process.argv.includes("--check");

/** Documents that have a page on the site, by repo path. */
const ROUTES = {
  "PRIVACY.md": "/privacy",
  "docs/IMPRINT.md": "/imprint",
  "EULA.md": "/eula",
  LICENSE: "/license",
  "NOTICE.md": "/notices",
};

const read = (path) => readFileSync(resolve(ROOT, path), "utf-8").replace(/\r\n/g, "\n");

const escapeHtml = (text) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const plainText = (html) =>
  html
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

/** The anchor GitHub gives a heading, so the documents' own #links keep working. */
const slug = (text) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");

/** A link as written in the document at `from`, turned into one that works on the site. */
function siteHref(href, from) {
  if (/^([a-z][a-z0-9+.-]*:|#|\/)/i.test(href)) return href;
  const url = new URL(href, `https://repo.invalid/${from}`);
  const path = decodeURIComponent(url.pathname.slice(1));
  if (ROUTES[path]) return `${ROUTES[path]}${url.hash}`;
  // Developer documents without a page: their folder on GitHub, never the raw file.
  if (/\.md$/i.test(path)) return `${REPO}/tree/main/${path.slice(0, path.lastIndexOf("/") + 1)}`;
  return `${REPO}/blob/main/${path}${url.hash}`;
}

function renderMarkdown(source, from) {
  const seen = new Map();
  const marked = new Marked({ gfm: true });
  marked.use({
    renderer: {
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        const base = slug(plainText(inner));
        const n = seen.get(base) ?? 0;
        seen.set(base, n + 1);
        return `<h${depth} id="${n ? `${base}-${n}` : base}">${inner}</h${depth}>\n`;
      },
      link({ href, title, tokens }) {
        const tip = title ? ` title="${escapeHtml(title)}"` : "";
        return `<a href="${escapeHtml(siteHref(href, from))}" rel="noopener"${tip}>${this.parser.parseInline(tokens)}</a>`;
      },
      // On a phone the rows stack, so every cell carries its column's name.
      table({ header, rows }) {
        const labels = header.map((cell) => plainText(this.parser.parseInline(cell.tokens)));
        const head = header.map((cell) => `<th>${this.parser.parseInline(cell.tokens)}</th>`).join("");
        const body = rows
          .map(
            (row) =>
              `<tr>${row
                .map((cell, i) => `<td data-label="${escapeHtml(labels[i] ?? "")}"><span>${this.parser.parseInline(cell.tokens)}</span></td>`)
                .join("")}</tr>`,
          )
          .join("\n");
        // A table written without column names gets no empty header bar.
        const thead = labels.some(Boolean) ? `<thead><tr>${head}</tr></thead>` : "";
        return `<div class="doc-tablewrap"><table>${thead}<tbody>\n${body}\n</tbody></table></div>\n`;
      },
    },
  });
  return marked.parse(source, { async: false });
}

/** The document's own "# Title" is dropped: the page has the heading. */
const withoutTitle = (markdown) => markdown.replace(/^#\s.*\n/, "");

function imprint() {
  const match = read("docs/IMPRINT.md").match(/<!-- publish:start -->\n([\s\S]*?)<!-- publish:end -->/);
  if (!match) throw new Error("docs/IMPRINT.md: publish markers are missing");
  // The rest of that file is the reasoning behind the imprint, not part of it.
  return match[1];
}

const license = () => `
JarvOS, the app and its source, is free for personal use, study, research, hobby projects and
noncommercial organisations (charities, schools, public bodies) under the PolyForm Noncommercial
License 1.0.0. The source is public: [source code on GitHub](${REPO}) and the
[LICENSE file](${REPO}/blob/main/LICENSE). The compiled app is also covered by the
[EULA](EULA.md); bundled third-party parts keep [their own licenses](NOTICE.md).

## Commercial license

Using JarvOS **for a business**, at work in a company or for paid client work, needs a commercial
license. Write to [contact@helveticlabs.org](mailto:contact@helveticlabs.org).

JarvOS 1.14.0 and earlier were distributed under the previous terms (MIT for the source, an EULA
that allowed commercial use); copies of those versions keep them.

## License text

${read("LICENSE").replace(/^(#+)\s/gm, "##$1 ")}`;

const PAGES = [
  {
    route: "/privacy",
    name: "Privacy",
    description: "What data JarvOS touches, where it goes and what never leaves your computer.",
    body: () => renderMarkdown(withoutTitle(read("PRIVACY.md")), "PRIVACY.md"),
  },
  {
    route: "/imprint",
    name: "Imprint",
    description: "Who operates jarvos.app: imprint and contact.",
    body: () => renderMarkdown(imprint(), "docs/IMPRINT.md"),
  },
  {
    route: "/eula",
    name: "EULA",
    description: "End user license agreement of the compiled JarvOS desktop app.",
    body: () => renderMarkdown(withoutTitle(read("EULA.md")), "EULA.md"),
  },
  {
    route: "/license",
    name: "License",
    description: "JarvOS is source available under PolyForm Noncommercial 1.0.0, with a commercial license for business use.",
    body: () => renderMarkdown(license(), "LICENSE"),
  },
  {
    route: "/notices",
    name: "Third-party licenses",
    description: "Licenses of the third-party components JarvOS bundles.",
    body: () => renderMarkdown(withoutTitle(read("NOTICE.md")), "NOTICE.md"),
  },
];

const DOC_STYLE = `
      /* ---- rendered documents ---- */
      main.doc { position: relative; z-index: 1; padding-top: 44px; padding-bottom: 72px; overflow-wrap: anywhere; font-size: 14px; }
      .brand:hover { text-decoration: none; }
      main.doc h1 { font-family: var(--font-display); font-weight: 600; font-size: clamp(30px, 7vw, 46px); line-height: 1.15; color: var(--text-hi); margin-bottom: 8px; }
      main.doc h2, main.doc h3, main.doc h4 { color: var(--text-hi); line-height: 1.25; scroll-margin-top: 74px; }
      main.doc h2 { font-size: clamp(21px, 3.6vw, 26px); margin-top: 44px; padding-top: 26px; border-top: 1px solid var(--panel-brd); }
      main.doc h3 { font-family: var(--font-display); font-size: 18px; margin-top: 30px; }
      main.doc h4 { font-size: 15px; margin-top: 24px; }
      main.doc p, main.doc ul, main.doc ol, main.doc blockquote, main.doc pre, main.doc .doc-tablewrap { margin-top: 16px; }
      main.doc ul, main.doc ol { padding-left: 22px; }
      main.doc li { margin-top: 7px; }
      main.doc strong { color: var(--text-hi); }
      main.doc a { text-decoration: underline; text-underline-offset: 3px; }
      main.doc blockquote { padding-left: 16px; border-left: 2px solid var(--panel-brd-hi); }
      main.doc code { font-family: var(--font-mono); font-size: 0.93em; color: var(--text-hi); background: var(--panel); border: 1px solid var(--panel-brd); border-radius: 4px; padding: 0 4px; }
      main.doc pre { white-space: pre-wrap; background: var(--panel); border: 1px solid var(--panel-brd); border-radius: 8px; padding: 14px 16px; }
      main.doc pre code { background: none; border: 0; padding: 0; }
      .doc-tablewrap { border: 1px solid var(--panel-brd); border-radius: 8px; }
      main.doc table { width: 100%; border-collapse: collapse; font-size: 13px; }
      main.doc th, main.doc td { text-align: left; vertical-align: top; padding: 10px 12px; border-bottom: 1px solid var(--panel-brd); overflow-wrap: break-word; }
      main.doc th { color: var(--text-hi); background: var(--panel); }
      main.doc tr:last-child td { border-bottom: 0; }
      main.doc td code { overflow-wrap: anywhere; }
      @media (max-width: 720px) {
        main.doc thead { display: none; }
        main.doc table, main.doc tbody, main.doc tr, main.doc td { display: block; }
        main.doc tr { padding: 6px 0; border-bottom: 1px solid var(--panel-brd); }
        main.doc tr:last-child { border-bottom: 0; }
        main.doc td { border-bottom: 0; padding: 5px 12px; overflow-wrap: anywhere; }
        main.doc td:not([data-label=""])::before { content: attr(data-label); display: block; font-size: 11px; letter-spacing: 0.1em; text-transform: uppercase; color: var(--text-dim); }
        main.doc td:empty { display: none; }
      }
`;

const THEME_SCRIPT = `      "use strict";
      (function () {
        var root = document.documentElement;
        var label = document.getElementById("theme-label");
        function apply(t) {
          root.setAttribute("data-theme", t);
          label.textContent = t === "light" ? window.jarvosLang.t("☀ Light", "☀ Hell") : window.jarvosLang.t("☾ Dark", "☾ Dunkel");
        }
        var stored = null;
        try {
          stored = localStorage.getItem("jarvos-theme");
        } catch (e) {}
        var light = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches;
        apply(stored || (light ? "light" : "dark"));
        document.getElementById("theme-toggle").addEventListener("click", function () {
          var next = root.getAttribute("data-theme") === "light" ? "dark" : "light";
          apply(next);
          try {
            localStorage.setItem("jarvos-theme", next);
          } catch (e) {}
        });
      })();`;

/** The font files the site serves: copies from the @fontsource packages. */
const FONTS = {
  "space-grotesk": [600, 700],
  "ibm-plex-mono": [400, 500, 700],
};

const lf = (data) => data.toString("utf-8").replace(/\r\n/g, "\n");

function fontFiles() {
  const files = new Map();
  for (const [name, weights] of Object.entries(FONTS)) {
    const from = resolve(ROOT, "frontend/node_modules/@fontsource", name);
    for (const weight of weights) {
      const file = `${name}-latin-${weight}-normal.woff2`;
      files.set(file, readFileSync(resolve(from, "files", file)));
    }
    // The Open Font License travels with the files.
    files.set(`${name}-OFL.txt`, Buffer.from(lf(readFileSync(resolve(from, "LICENSE"))), "utf-8"));
  }
  return files;
}

/** A checkout on Windows may turn the license texts' line ends into CRLF. */
function sameFile(path, name, data) {
  if (!existsSync(path)) return false;
  const current = readFileSync(path);
  return name.endsWith(".txt") ? lf(current) === lf(data) : current.equals(data);
}

/** The landing page may only name font files that are served. */
function verifyFonts(landing, files) {
  return [...landing.matchAll(/["'(]\/fonts\/([^"')]+)/g)]
    .filter(([, file]) => !files.has(file))
    .map(([, file]) => `site/index.html: /fonts/${file} is not in FONTS`);
}

/** Style, favicon, font preloads, theme init and footer come from the landing page, so they cannot drift. */
function shell(landing) {
  const part = (pattern, what) => {
    const match = landing.match(pattern);
    if (!match) throw new Error(`site/index.html: ${what} not found`);
    return match[0];
  };
  const preload = /<link rel="preload"[^>]*as="font"[^>]*\/>/g;
  part(preload, "font preload");
  return {
    preloads: landing.match(preload).join("\n    "),
    icon: part(/<link\s+rel="icon"[\s\S]*?\/>/, "favicon"),
    themeInit: part(/<script>\s*try \{\s*var saved = [\s\S]*?<\/script>/, "saved-theme script"),
    style: part(/<style>[\s\S]*?<\/style>/, "<style>").replace(/\n\s*<\/style>$/, `\n${DOC_STYLE}    </style>`),
    footer: part(/<footer>[\s\S]*?<\/footer>/, "<footer>"),
  };
}

function render(page, parts) {
  const url = `https://www.jarvos.app${page.route}`;
  return `<!doctype html>
<!-- Generated by frontend/scripts/build-site-pages.mjs. Do not edit: run npm run site:pages. -->
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>JarvOS · ${page.name}</title>
    <script src="/lang.js"></script>
    <meta name="description" content="${escapeHtml(page.description)}" />
    <meta name="color-scheme" content="dark light" />
    <link rel="canonical" href="${url}" />
    <meta property="og:title" content="JarvOS · ${page.name}" />
    <meta property="og:url" content="${url}" />
    <meta property="og:site_name" content="JarvOS" />
    <meta property="og:description" content="${escapeHtml(page.description)}" />
    <meta property="og:image" content="https://www.jarvos.app/og-image-v2.png" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="JarvOS: one orb, nine states. A local-first desktop voice assistant. Download for Windows, macOS and Linux." />
    <meta name="twitter:card" content="summary_large_image" />
    ${parts.icon}
    ${parts.preloads}
    ${parts.themeInit}
    ${parts.style}
  </head>
  <body>
    <div class="nebula" aria-hidden="true"></div>

    <header class="top">
      <div class="wrap top-inner">
        <a class="brand" href="/">
          <span class="brand-dot" aria-hidden="true"></span>
          <span class="brand-name">JARVOS</span>
        </a>
        <nav class="top-links">
          <a href="/#download">Download</a>
          <a href="${REPO}" rel="noopener" class="hide-xs"><span data-l="en">Source</span><span data-l="de" lang="de-CH">Quellcode</span></a>
          <button class="theme-toggle" id="theme-toggle" type="button" aria-label="Toggle color theme" data-de-aria-label="Hell oder Dunkel">
            <span id="theme-label">☾ Dark</span>
          </button>
        </nav>
      </div>
    </header>

    <main class="wrap doc" lang="en">
      <h1>${page.name}</h1>
      <p data-l="de" lang="de-CH">Rechtstexte gibt es nur auf Englisch.</p>
${page.body().trimEnd()}
    </main>

    ${parts.footer}

    <script>
${THEME_SCRIPT}
    </script>
  </body>
</html>
`;
}

/** No page may link a file a browser shows as source, or a #section that is not there. */
function verify(files) {
  const problems = [];
  for (const [name, html] of files) {
    // Every English block has its German twin (the note on legal pages is German only).
    const count = (lang) => html.split(`<span data-l="${lang}"`).length - 1;
    if (count("en") !== count("de")) problems.push(`${name}: ${count("en")} English texts, ${count("de")} German`);
    for (const [, url] of html.matchAll(/<a\s[^>]*?href="([^"]+)"/g)) {
      if (/\.(md|txt)([?#]|$)/i.test(url)) problems.push(`${name}: link to a raw file: ${url}`);
      const [path, anchor] = url.split("#");
      if (/^[a-z]+:/i.test(path)) continue;
      const route = path.replace(/^\//, "").replace(/\/$/, "");
      const target = path === "" ? name : route ? `${route}/index.html` : "index.html";
      const content = files.get(target);
      if (!content) problems.push(`${name}: no page for ${url}`);
      else if (anchor && !content.includes(`id="${anchor}"`)) problems.push(`${name}: no element for ${url}`);
    }
  }
  return problems;
}

const landing = read("site/index.html");
const parts = shell(landing);
const files = new Map([["index.html", landing]]);
for (const page of PAGES) files.set(`${page.route.slice(1)}/index.html`, render(page, parts));

const problems = verify(files);
for (const [name, html] of files) {
  if (name === "index.html") continue;
  const target = resolve(SITE, name);
  if (CHECK) {
    const current = existsSync(target) ? read(`site/${name}`) : "";
    if (current !== html) problems.push(`site/${name} is stale: run "npm run site:pages" in frontend/`);
  } else {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, html, "utf-8");
  }
}

const fonts = fontFiles();
problems.push(...verifyFonts(landing, fonts));
for (const [name, data] of fonts) {
  const target = resolve(SITE, "fonts", name);
  if (CHECK) {
    if (!sameFile(target, name, data)) problems.push(`site/fonts/${name} is stale: run "npm run site:pages" in frontend/`);
  } else {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
  }
}
// site/fonts/ is generated: anything else in it would still be served.
const fontDir = resolve(SITE, "fonts");
for (const name of existsSync(fontDir) ? readdirSync(fontDir) : []) {
  if (fonts.has(name)) continue;
  if (CHECK) problems.push(`site/fonts/${name} is left over: run "npm run site:pages" in frontend/`);
  else rmSync(resolve(fontDir, name));
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`site pages ${CHECK ? "are current" : "written"}: ${PAGES.map((p) => p.route).join(" ")}`);
