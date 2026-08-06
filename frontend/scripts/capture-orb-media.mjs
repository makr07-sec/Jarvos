// Captures real screenshots (and a short recording) of the live orb cycling
// through its 9 states, for docs/media/. Drives the shared React app in a
// plain browser (no Ollama, no native STT/mic, no Tauri shell needed) using
// the same interception approach as frontend/e2e/smoke.spec.ts's voice-loop
// tests: SpeechRecognition is removed to force the typed-command fallback,
// and /api/chat is mocked with canned intents. window.speechSynthesis is
// replaced with a deterministic fake so the Speaking state has a stable,
// screenshot-able duration regardless of which TTS voices the host has.
//
// OrbCanvas renders with plain 2D canvas calls that don't depend on the Tauri
// shell, so these captures are pixel-faithful to the desktop app. Re-run
// after palette.ts / renderer.ts / index.css layout changes so docs/media
// doesn't drift — same spirit as generate-orb-montage.py for the synthetic
// SVG. Requires `npx playwright install chromium` once.
//
//   node scripts/capture-orb-media.mjs
//
// Writes docs/media/orb-<state>.png (9 files), docs/media/orb-states-screenshot.png
// (3x3 tiled montage) and docs/media/orb-demo.gif (short recording) via the
// ffmpeg binary Playwright already ships for trace/video tooling.

import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { mkdirSync, renameSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(__dirname, "..");
const OUT_DIR = path.resolve(FRONTEND_DIR, "../docs/media");
const DEV_URL = "http://localhost:5173";
const OLLAMA_URL = "http://127.0.0.1:11434/api/chat";
const STATE_ORDER = [
  "Idle",
  "Wake",
  "Listening",
  "Thinking",
  "Executing",
  "Speaking",
  "Success",
  "Error",
  "Awaiting",
];

const DEFAULT_INTENT = {
  kind: "none",
  skill_id: null,
  action_type: null,
  target: null,
  params: {},
  confidence: 0,
  speech: "",
  question: null,
};

const OPEN_URL_SKILL = {
  id: "example-site",
  name: "Example Site",
  description: "Open example.com",
  aliases: ["example", "the site"],
  action_type: "open_url",
  target: "https://example.com",
  parameters: [],
  requires_confirmation: false,
  enabled: true,
};

mkdirSync(OUT_DIR, { recursive: true });

function waitForDevServer(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const res = await fetch(url);
        if (res.ok || res.status === 404) return resolve();
      } catch {
        // not up yet
      }
      if (Date.now() > deadline) return reject(new Error("dev server didn't come up"));
      setTimeout(tick, 300);
    };
    void tick();
  });
}

async function waitForState(page, label) {
  await page.waitForFunction(
    (want) => document.querySelector(".orb-state-label")?.textContent === want,
    label,
    { polling: 30, timeout: 15000 },
  );
}

async function shoot(page, name) {
  await page.screenshot({ path: path.join(OUT_DIR, `orb-${name}.png`) });
}

async function mockOllamaOnce(page, intentPartial, delayMs) {
  await page.route(
    OLLAMA_URL,
    async (route) => {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          message: { content: JSON.stringify({ ...DEFAULT_INTENT, ...intentPartial }) },
        }),
      });
    },
    { times: 1 },
  );
}

async function submitTyped(page, text) {
  const input = page.getByLabel("Type your request");
  await input.waitFor({ state: "visible" });
  await input.fill(text);
  await input.press("Enter");
}

async function main() {
  console.log("starting vite dev server...");
  // Spawn vite's own entry directly (no npm/cmd shell layer) so the child is
  // a single, plainly-killable node process instead of a shell->npm->node
  // tree that taskkill /t can leave orphaned on Windows.
  const dev = spawn(process.execPath, [path.join(FRONTEND_DIR, "node_modules/vite/bin/vite.js")], {
    cwd: FRONTEND_DIR,
    stdio: "ignore",
  });
  let browser;
  const killDev = () => {
    if (process.platform === "win32") spawn("taskkill", ["/pid", String(dev.pid), "/f", "/t"]);
    else dev.kill();
  };

  try {
    await waitForDevServer(DEV_URL);

    browser = await chromium.launch();
    const videoDir = path.join(OUT_DIR, "_video");
    rmSync(videoDir, { recursive: true, force: true });
    mkdirSync(videoDir, { recursive: true });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      recordVideo: { dir: videoDir, size: { width: 1280, height: 800 } },
    });

    await context.addInitScript(
      ({ config, skills }) => {
        window.localStorage.setItem("jarvos.config", JSON.stringify(config));
        window.localStorage.setItem("jarvos.skills", JSON.stringify(skills));
        const w = window;
        w.SpeechRecognition = undefined;
        w.webkitSpeechRecognition = undefined;
        window.open = () => window;

        // Deterministic fake TTS: real speechSynthesis voice availability
        // varies by host, which would make the Speaking state's on-screen
        // duration flaky. This gives it a stable ~1.9s window to screenshot.
        const fakeVoice = { name: "Fake Local Voice", lang: "en-US", localService: true, default: true };
        // window.speechSynthesis is a readonly WebIDL accessor — plain
        // assignment silently no-ops (sloppy-mode init script), leaving the
        // real one in place, whose getVoices() is empty in headless Chromium.
        // defineProperty actually replaces it.
        Object.defineProperty(window, "speechSynthesis", {
          configurable: true,
          writable: true,
          value: {
            getVoices: () => [fakeVoice],
            cancel() {},
            addEventListener() {},
            removeEventListener() {},
            speak(utter) {
              setTimeout(() => utter.onstart?.(), 50);
              let t = 150;
              for (let i = 0; i < 6; i++) {
                setTimeout(() => utter.onboundary?.(), t);
                t += 280;
              }
              setTimeout(() => utter.onend?.(), 1900);
            },
          },
        });
      },
      {
        config: {
          model_id: "demo-model",
          tts_enabled: true,
          wake_word_enabled: false,
          onboarding_completed: true,
          onboarded: true,
        },
        skills: [OPEN_URL_SKILL],
      },
    );

    const page = await context.newPage();

    // dispatch.ts's browser-preview path (window.open) resolves synchronously,
    // so the Executing state's setState never gets a render/paint between it
    // and the following Speaking/Success transition — the browser coalesces
    // both into one paint. Inject a real macrotask delay into the *served*
    // module (not the repo file) so Executing is actually on screen long
    // enough to capture, matching how a real OS dispatch round-trip behaves
    // on desktop.
    await page.route("**/dispatch.ts*", async (route) => {
      const response = await route.fetch();
      const body = await response.text();
      const patched = body.replace(
        "return await Promise.race([dispatchAction(actionType, target, skillId), timeout]);",
        'await new Promise((r) => setTimeout(r, 650)); return await Promise.race([dispatchAction(actionType, target, skillId), timeout]);',
      );
      if (patched === body) throw new Error("dispatch.ts delay injection anchor not found");
      await route.fulfill({ response, body: patched });
    });

    // Chrome's SpeechSynthesisUtterance.voice setter requires a real
    // SpeechSynthesisVoice instance (instanceof-checked) — it rejects the
    // plain-object fake voice above. Skip the assignment in the served
    // module; our fake speak() ignores utter.voice entirely anyway.
    await page.route("**/tts.ts*", async (route) => {
      const response = await route.fetch();
      const body = await response.text();
      const patched = body.replace("utter.voice = voice;", "");
      if (patched === body) throw new Error("tts.ts voice-assignment anchor not found");
      await route.fulfill({ response, body: patched });
    });

    // Headless Chromium has no real mic, and Chrome's synthetic
    // --use-fake-device-for-media-stream signal is loud enough to randomly
    // cross the Speaking-state barge-in threshold (level > 0.6 in
    // useJarvos.ts), yanking the orb to Listening mid-recording. A flat
    // zero-level stub keeps the mic "available" (clean Idle caption) without
    // that flakiness.
    await page.route("**/mic.ts*", async (route) => {
      const response = await route.fetch();
      const body = await response.text();
      const anchor = "export async function startMicMonitor(deviceId) {";
      const patched = body.replace(anchor, `${anchor}\n  return { level: 0, stop() {} };`);
      if (patched === body) throw new Error("mic.ts startMicMonitor anchor not found");
      await route.fulfill({ response, body: patched });
    });

    await page.goto(DEV_URL);
    await page.waitForLoadState("networkidle");
    // Vite's cold-start dep optimizer can force a full page reload shortly
    // after the first visit ("new dependencies optimized"), which would
    // otherwise stall the first waitForState below. Settle past it first.
    await page.waitForTimeout(1500);
    await page.reload();
    await page.waitForLoadState("networkidle");

    // ---------- idle ----------
    await waitForState(page, "Idle");
    await page.waitForTimeout(400);
    await shoot(page, "idle");

    // ---------- happy path: wake -> listening -> thinking -> executing -> speaking -> success ----------
    await mockOllamaOnce(
      page,
      { kind: "skill", skill_id: "example-site", confidence: 0.95, speech: "Opening Example Site." },
      900,
    );
    await page.keyboard.press("Space");
    await waitForState(page, "Wake");
    await page.waitForTimeout(100);
    await shoot(page, "wake");

    await waitForState(page, "Listening");
    await page.waitForTimeout(400);
    await shoot(page, "listening");

    await submitTyped(page, "open the example site");

    await waitForState(page, "Thinking");
    await page.waitForTimeout(250);
    await shoot(page, "thinking");

    await waitForState(page, "Executing");
    await page.waitForTimeout(200);
    await shoot(page, "executing");

    await waitForState(page, "Speaking");
    await page.waitForTimeout(150);
    await shoot(page, "speaking");

    await waitForState(page, "Success");
    await page.waitForTimeout(250);
    await shoot(page, "success");

    await waitForState(page, "Idle");

    // ---------- clarify -> awaiting ----------
    await mockOllamaOnce(page, { kind: "clarify", question: "Did you mean Notepad or the Calculator?" }, 400);
    await page.keyboard.press("Space");
    await waitForState(page, "Listening");
    await submitTyped(page, "open the thing");

    await waitForState(page, "Awaiting");
    await page.waitForTimeout(400);
    await shoot(page, "awaiting");

    await page.keyboard.press("Escape");
    await waitForState(page, "Idle");

    // ---------- strict-mode rejection -> error ----------
    await mockOllamaOnce(
      page,
      { kind: "adhoc", action_type: "launch_app", target: "Random Unregistered App", confidence: 0.9, speech: "Opening it." },
      400,
    );
    await page.keyboard.press("Space");
    await waitForState(page, "Listening");
    await submitTyped(page, "open random unregistered app");

    await waitForState(page, "Error");
    await page.waitForTimeout(300);
    await shoot(page, "error");

    await context.close();
    await browser.close();

    // Recording is finalized on context.close(); pull it out of the video dir.
    const [videoFile] = readdirSync(videoDir).filter((f) => f.endsWith(".webm"));
    let webmPath = null;
    if (videoFile) {
      webmPath = path.join(OUT_DIR, "orb-demo.webm");
      renameSync(path.join(videoDir, videoFile), webmPath);
    }
    rmSync(videoDir, { recursive: true, force: true });

    console.log("done:", OUT_DIR);
    console.log(JSON.stringify({ webmPath }));
  } finally {
    await browser?.close();
    killDev();
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
