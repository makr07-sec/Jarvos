#!/usr/bin/env node
/**
 * Lists every English/German text pair as a Markdown table, so a person can
 * read the German before it goes live (docs/I18N.md, "Proofreading").
 *
 *   node scripts/i18n-review.mjs [output.md] [--app "Name"]
 *
 * Reads, from the frontend: tr("English", "Deutsch") calls (JSX too, also as
 * t(…)), objects { en, de }, objects with a `de` block or a `…De` twin, and the
 * two voice objects EN and DE; from the shell (../src-tauri/src): tr() and
 * trf!() calls and the tray menu. Without an output path it prints.
 *
 * The table's header and instructions are German: the reader is the owner.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const FRONTEND = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = join(FRONTEND, "..");
const SRC = join(FRONTEND, "src");
const SHELL = join(ROOT, "src-tauri", "src");

const args = process.argv.slice(2);
const appIndex = args.indexOf("--app");
const appName = appIndex >= 0 ? args[appIndex + 1] : (process.env.npm_package_name ?? "App").replace(/-frontend$/, "");
const output = args.find((arg, i) => !arg.startsWith("--") && (appIndex < 0 || i !== appIndex + 1));

function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.(test|spec)\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts")
      ? [path]
      : [];
  });
}

/** Readable text of a tr() argument: a string as it is, JSX without its attributes. */
function shown(node, file) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return [node.head.text, ...node.templateSpans.map((s) => `{${s.expression.getText(file)}}${s.literal.text}`)].join("");
  }
  if (ts.isParenthesizedExpression(node)) return shown(node.expression, file);
  // A text built from values, like (name) => `Opening ${name}.`: only the text.
  if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) return shown(node.body, file);
  // Several sentences to choose from: each template, without the code around them.
  if (ts.isArrowFunction(node) || ts.isConditionalExpression(node)) {
    const found = [];
    const collect = (child) => {
      if (ts.isTemplateExpression(child) || ts.isNoSubstitutionTemplateLiteral(child)) found.push(shown(child, file));
      else ts.forEachChild(child, collect);
    };
    collect(node);
    if (found.length) return found.join(" / ");
  }
  if (ts.isJsxFragment(node)) return node.children.map((child) => child.getText(file)).join("");
  return node
    .getText(file)
    .replace(/\s(className|to|href|target|rel)=(\{[^}]*\}|"[^"]*")/g, "")
    .replace(/\{" "\}/g, " ");
}

function frontendPairs() {
  const rows = [];
  for (const path of sourceFiles(SRC)) {
    const source = readFileSync(path, "utf8");
    const kind = path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);
    const where = (node) =>
      `${relative(ROOT, path).split(sep).join("/")}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`;
    const add = (node, en, de) => rows.push({ where: where(node), en: shown(en, file), de: shown(de, file) });
    const properties = (object) =>
      new Map(
        object.properties
          .filter((p) => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name))
          .map((p) => [p.name.text, p.initializer]),
      );
    const whole = new Map(); // const EN = {…} and const DE = {…}
    const visit = (node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        ["tr", "t"].includes(node.expression.text) &&
        node.arguments.length === 2
      ) {
        add(node, node.arguments[0], node.arguments[1]);
        return;
      }
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && ["EN", "DE"].includes(node.name.text)) {
        if (node.initializer && ts.isObjectLiteralExpression(node.initializer)) {
          whole.set(node.name.text, properties(node.initializer));
          return;
        }
      }
      if (ts.isObjectLiteralExpression(node)) {
        const fields = properties(node);
        const en = fields.get("en");
        const de = fields.get("de");
        if (en && de) {
          add(node, en, de);
          return;
        }
        if (de && ts.isObjectLiteralExpression(de)) {
          for (const [key, value] of properties(de)) if (fields.has(key)) add(value, fields.get(key), value);
        }
        for (const [key, value] of fields) {
          const twin = fields.get(`${key}De`);
          if (twin) add(twin, value, twin);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    for (const [key, value] of whole.get("DE") ?? []) {
      const en = whole.get("EN")?.get(key);
      // The language tag and the name the model is told are not shown to anybody.
      if (en && !["locale", "languageName"].includes(key)) add(value, en, value);
    }
  }
  return rows;
}

/** A Rust string literal starting at `at`: its text and where it ends. */
function rustString(source, at) {
  const found = /\s*"((?:[^"\\]|\\[\s\S])*)"/y;
  found.lastIndex = at;
  const match = found.exec(source);
  if (!match) return null;
  // A backslash at the end of a line joins it with the next; \" is a quote.
  const text = match[1]
    .replace(/\\\r?\n\s*/g, "")
    .replace(/\\(["\\])/g, "$1")
    .replace(/\\n/g, " ");
  return { text, end: found.lastIndex };
}

function shellPairs() {
  const rows = [];
  for (const name of readdirSync(SHELL).filter((f) => f.endsWith(".rs") && f !== "lang.rs")) {
    // Tests are not texts a person reads.
    const source = readFileSync(join(SHELL, name), "utf8").split(/#\[cfg\(test\)\]\s*mod /)[0];
    const where = (at) => `src-tauri/src/${name}:${source.slice(0, at).split("\n").length}`;
    const pairAt = (at) => {
      const en = rustString(source, at);
      if (!en) return null;
      const comma = /\s*,/y;
      comma.lastIndex = en.end;
      const de = comma.exec(source) && rustString(source, comma.lastIndex);
      return de ? { en: en.text, de: de.text } : null;
    };
    for (const call of source.matchAll(/(?<![\w.])(?:tr|trf!)\(/g)) {
      const pair = pairAt(call.index + call[0].length);
      if (pair) rows.push({ where: where(call.index), ...pair });
    }
    const tray = source.indexOf("const TRAY_TEXTS");
    if (tray >= 0) {
      const body = source.slice(tray, source.indexOf("];", source.indexOf("= [", tray)));
      for (const entry of body.matchAll(/\(\s*"[^"]*",\s*"([^"]*)",\s*"([^"]*)"\s*\)/g)) {
        rows.push({ where: where(tray + entry.index), en: entry[1], de: entry[2] });
      }
    }
  }
  return rows;
}

/** jarvos.app: the two languages side by side in the HTML (site/lang.js). */
function sitePairs() {
  const rows = [];
  // The legal pages share the landing page's footer and have one German-only note.
  for (const name of ["index.html", "404.html"]) {
    const source = readFileSync(join(ROOT, "site", name), "utf8");
    const add = (at, en, de) => rows.push({ where: `site/${name}:${source.slice(0, at).split("\n").length}`, en, de });
    const blocks = /<span data-l="en">([\s\S]*?)<\/span><span data-l="de" lang="de-CH">([\s\S]*?)<\/span>/g;
    // Links and emphasis are read as plain words.
    const words = (html) => html.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ");
    for (const m of source.matchAll(blocks)) add(m.index, words(m[1]), words(m[2]));
    for (const m of source.matchAll(/<[^<>]*\bdata-de-(alt|aria-label)="([^"]*)"[^<>]*>/g)) {
      const en = new RegExp(`\\s${m[1]}="([^"]*)"`).exec(m[0]);
      if (en) add(m.index, en[1], m[2]);
    }
    for (const m of source.matchAll(/\bdata-de-text="([^"]*)"[^<>]*>([^<]*)</g)) add(m.index, m[2], m[1]);
    for (const m of source.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)",\s*"((?:[^"\\]|\\.)*)",?\s*\)/g)) add(m.index, m[1], m[2]);
  }
  return rows;
}

const cell = (text) => text.replace(/\s+/g, " ").trim().replace(/\|/g, "\\|");

// The same pair in several places is read once: one row, every place listed.
const byText = new Map();
for (const row of [...frontendPairs(), ...shellPairs(), ...sitePairs()].sort((a, b) =>
  a.where.localeCompare(b.where, "en", { numeric: true }),
)) {
  const key = `${cell(row.en)}\u0000${cell(row.de)}`;
  const seen = byText.get(key);
  if (seen) seen.where.push(row.where);
  else byText.set(key, { ...row, where: [row.where] });
}
const rows = [...byText.values()];

const lines = [
  `# Deutsch lesen: ${appName}`,
  "",
  "Status: **offen** (schreib hier „passt“, wenn alles stimmt)",
  "",
  "So geht's: Lies die Spalte „Deutsch“. Stimmt etwas nicht, schreib deine Fassung in die Spalte „Besser“.",
  "Leer lassen heisst: passt. Wörter in {geschweiften Klammern} setzt die App selbst ein (Namen, Zahlen).",
  "Rechtstexte und Changelog bleiben englisch und fehlen darum hier. Mails, Push und Store-Eintrag: siehe unten.",
  "",
  `${rows.length} Texte, erzeugt am ${new Date().toISOString().slice(0, 10)}.`,
  "",
  "| # | Wo | Englisch | Deutsch | Besser |",
  "| --- | --- | --- | --- | --- |",
  ...rows.map((row, i) => `| ${i + 1} | ${row.where.join("<br>")} | ${cell(row.en)} | ${cell(row.de)} |  |`),
  "",
  "## Mails, Push, Store-Eintrag",
  "",
  "(Vom Chat ergänzt: Texte, die nicht im Code stehen, z. B. Supabase-Mailvorlagen und der Store-Eintrag.)",
  "",
];

if (output) {
  writeFileSync(output, lines.join("\n"), "utf8");
  console.log(`${rows.length} texts → ${output}`);
} else {
  console.log(lines.join("\n"));
}
