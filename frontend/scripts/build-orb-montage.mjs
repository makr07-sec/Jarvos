// Tiles the 9 real per-state screenshots from capture-orb-media.mjs into a
// single 3x3 montage PNG for the README, mirroring the layout of the
// synthetic generate-orb-montage.py grid — Playwright renders a plain HTML
// grid page and screenshots it, since the ffmpeg binary Playwright bundles
// (build-only, for trace videos) doesn't include xstack/tile/drawtext.
//
//   node scripts/build-orb-montage.mjs

import { chromium } from "playwright";
import { writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, "../../docs/media");

const ORDER = [
  "idle",
  "wake",
  "listening",
  "thinking",
  "executing",
  "speaking",
  "success",
  "error",
  "awaiting",
];

const CELL_W = 420;
const CELL_H = 262;
const GAP = 6;
const PAD = 6;

const html = `<!doctype html>
<html><head><meta charset="utf-8"><style>
  html,body{margin:0;padding:0;background:#050608;}
  .grid{
    display:grid;
    grid-template-columns:repeat(3,${CELL_W}px);
    grid-template-rows:repeat(3,${CELL_H}px);
    gap:${GAP}px;
    padding:${PAD}px;
  }
  .grid img{width:${CELL_W}px;height:${CELL_H}px;object-fit:cover;display:block;}
</style></head>
<body>
  <div class="grid">
    ${ORDER.map((s) => `<img src="orb-${s}.png">`).join("\n    ")}
  </div>
</body></html>`;

const htmlPath = path.join(OUT_DIR, "_montage.html");
writeFileSync(htmlPath, html);

const width = CELL_W * 3 + GAP * 2 + PAD * 2;
const height = CELL_H * 3 + GAP * 2 + PAD * 2;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width, height } });
await page.goto("file:///" + htmlPath.replace(/\\/g, "/"));
await page.waitForFunction(() =>
  Array.from(document.images).every((img) => img.complete && img.naturalWidth > 0),
);
await page.screenshot({ path: path.join(OUT_DIR, "orb-states-screenshot.png") });
await browser.close();

rmSync(htmlPath);
console.log("wrote", path.join(OUT_DIR, "orb-states-screenshot.png"));
