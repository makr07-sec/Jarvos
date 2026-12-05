// Renders og.html into the site's link preview card.
// Usage (after `npm ci` in frontend/): node handoff/Design/og/render.mjs
// A changed card needs a new file name: chat apps cache previews by URL.
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, "../../../frontend/package.json"));
const { chromium } = require("@playwright/test");

const out = path.join(here, "../../../site/og-image-v2.png");
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.goto(pathToFileURL(path.join(here, "og.html")).href);
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: out });
await browser.close();
console.log("wrote", out);
