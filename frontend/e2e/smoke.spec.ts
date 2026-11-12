import { test, expect, type Page } from "@playwright/test";
import type { Config, Intent, Skill } from "../src/types";

test("orb overlay loads with brand, canvas and hint", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("JARVOS")).toBeVisible();
  await expect(page.locator("canvas.orb-canvas")).toBeVisible();
  await expect(page.getByText(/ESC TO DISMISS/)).toBeVisible();
  await expect(page.getByText("Idle")).toBeVisible();
});

test("settings window exposes every spec section", async ({ page }) => {
  await gotoSettings(page);
  await expect(page.getByRole("heading", { level: 1, name: /JarvOS Settings/ })).toBeVisible();
  for (const section of [
    "Activation",
    "Audio & Voice",
    "Model",
    "Permissions & Safety",
    "Skills",
    "Accessibility",
    "Notifications",
    "Backup",
    "Reset",
    "Diagnostics",
    "About",
  ]) {
    // Sections are <fieldset>/<legend> pairs (a11y grouping), not headings —
    // fieldset's implicit ARIA role is "group", named by its legend.
    await expect(page.getByRole("group", { name: section })).toBeVisible();
  }
});

// Settings is gated by the first-run onboarding overlay (`showOnboarding =
// !cfg.onboarding_completed` in Settings.tsx). It is modal and swallows every
// pointer event, so any test that drives Settings has to seed a completed
// config first — otherwise the click silently retries until the timeout.
async function gotoSettings(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "jarvos.config",
      JSON.stringify({ model_id: "smoke-test-model", onboarding_completed: true }),
    );
  });
  await page.goto("/#/settings");
}

test("skill validation rejects a bad URL target inline", async ({ page }) => {
  await gotoSettings(page);
  await page.getByRole("button", { name: "Add skill" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Dash");
  await page.getByLabel("Action type").selectOption("open_url");
  await page.getByLabel("Target").fill("not-a-url");
  await page.getByRole("button", { name: "Save skill" }).click();
  await expect(page.getByText(/must be a full http/)).toBeVisible();
});

// ---------- voice loop scenarios ----------
//
// The web preview has no Ollama and no native speech recognizer, so these
// tests build a deterministic stand-in for both:
//  - `window.SpeechRecognition`/`webkitSpeechRecognition` are removed before
//    the app boots, which forces the orchestrator's typed-command fallback
//    (spec: keyboard fallback) instead of real mic capture, and also
//    disables the wake-word listener (same recognizer check).
//  - `POST /api/chat` to the local Ollama base URL is intercepted and
//    fulfilled with a canned structured-output response, so intent
//    resolution never touches the network.
//  - `window.open` is stubbed so the browser-preview's only real dispatch
//    path (open_url) always succeeds, independent of popup-blocker timing.

const OLLAMA_CHAT_URL = "http://127.0.0.1:11434/api/chat";

const DEFAULT_INTENT: Intent = {
  kind: "none",
  skill_id: null,
  action_type: null,
  target: null,
  params: {},
  steps: [],
  confidence: 0,
  speech: "",
  question: null,
};

const OPEN_URL_SKILL: Skill = {
  id: "example-site",
  name: "Example Site",
  description: "Open example.com",
  aliases: ["example", "the site"],
  action_type: "open_url",
  target: "https://example.com",
  parameters: [],
  requires_confirmation: false,
  quiet: false,
  enabled: true,
};

async function gotoWithVoiceLoop(
  page: Page,
  config: Partial<Config> = {},
  skills: Skill[] = [OPEN_URL_SKILL],
): Promise<void> {
  await page.addInitScript(
    ({ config, skills }: { config: Partial<Config>; skills: Skill[] }) => {
      window.localStorage.setItem("jarvos.config", JSON.stringify(config));
      window.localStorage.setItem("jarvos.skills", JSON.stringify(skills));
      const w = window as unknown as Record<string, unknown>;
      w.SpeechRecognition = undefined;
      w.webkitSpeechRecognition = undefined;
      // Records every URL the preview opens, so tests can check order and encoding.
      window.open = (url?: string | URL) => {
        const opened = ((w.__opened as string[] | undefined) ??= []);
        opened.push(String(url));
        return window;
      };
    },
    {
      config: {
        model_id: "smoke-test-model",
        tts_enabled: false,
        wake_word_enabled: false,
        onboarding_completed: true,
        ...config,
      },
      skills,
    },
  );
  await page.goto("/");
}

async function mockOllama(page: Page, intent: Partial<Intent>): Promise<void> {
  await page.route(OLLAMA_CHAT_URL, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ message: { content: JSON.stringify({ ...DEFAULT_INTENT, ...intent }) } }),
    }),
  );
}

async function summon(page: Page): Promise<void> {
  // Wait for the app to reach rest before summoning. A Space pressed against a
  // not-yet-hydrated page is swallowed, which is what made this suite flaky:
  // the tests that happened to assert "Idle" first passed, the rest did not.
  await expect(page.getByText("Idle", { exact: true })).toBeVisible();
  await page.keyboard.press("Space");
}

async function submitTypedCommand(page: Page, text: string): Promise<void> {
  const input = page.getByLabel("Type your request");
  await expect(input).toBeVisible();
  await input.fill(text);
  await input.press("Enter");
}

test.describe("voice loop", () => {
  test("summon → typed command → executing → success", async ({ page }) => {
    await gotoWithVoiceLoop(page);
    await mockOllama(page, {
      kind: "skill",
      skill_id: "example-site",
      confidence: 0.95,
      speech: "Opening Example Site.",
    });

    await expect(page.getByText("Idle", { exact: true })).toBeVisible();
    await summon(page);
    // The typed-command field is the listening state's durable affordance - it
    // stays for AWAITING_TIMEOUT_MS * 2. The "Listening" label is not safe to
    // assert: with the model mocked the machine can be through it and into
    // thinking before the first poll lands.
    await expect(page.getByLabel("Type your request")).toBeVisible();

    await submitTypedCommand(page, "open the example site");

    // Assert the terminal state, not the frames on the way. `executing` is
    // transient - with the model mocked and window.open stubbed the dispatch
    // returns immediately, so no poll is guaranteed to catch it. orbMachine
    // only allows success from executing, so reaching Success proves the
    // machine passed through it.
    await expect(page.getByText("Success", { exact: true })).toBeVisible();
  });

  test("two-step plan opens both, in the order spoken", async ({ page }) => {
    const second: Skill = { ...OPEN_URL_SKILL, id: "docs", name: "Docs", aliases: [], target: "https://example.org/docs" };
    await gotoWithVoiceLoop(page, {}, [OPEN_URL_SKILL, second]);
    await mockOllama(page, {
      kind: "plan",
      steps: [
        { skill_id: "example-site", action_type: null, target: null, params: {} },
        { skill_id: "docs", action_type: null, target: null, params: {} },
      ],
      confidence: 0.9,
    });

    await summon(page);
    await submitTypedCommand(page, "open the site and then the docs");

    await expect(page.getByText("Success", { exact: true })).toBeVisible();
    const opened = await page.evaluate(() => (window as unknown as { __opened?: string[] }).__opened);
    expect(opened).toEqual(["https://example.com", "https://example.org/docs"]);
  });

  test("spoken search words are percent-encoded into the URL", async ({ page }) => {
    const search: Skill = {
      ...OPEN_URL_SKILL,
      id: "web-search",
      name: "Web search",
      aliases: [],
      target: "https://duckduckgo.com/?q={query}",
      parameters: [{ name: "query", type: "string", required: true }],
    };
    await gotoWithVoiceLoop(page, {}, [search]);
    await mockOllama(page, { kind: "skill", skill_id: "web-search", params: { query: "fish & chips" }, confidence: 0.9 });

    await summon(page);
    await submitTypedCommand(page, "search for fish and chips");

    await expect(page.getByText("Success", { exact: true })).toBeVisible();
    const opened = await page.evaluate(() => (window as unknown as { __opened?: string[] }).__opened);
    expect(opened).toEqual(["https://duckduckgo.com/?q=fish%20%26%20chips"]);
  });

  test("a time question is answered from the clock and stays readable", async ({ page }) => {
    await gotoWithVoiceLoop(page);
    await mockOllama(page, { kind: "info", params: { topic: "time" }, confidence: 0.9, speech: "It's noon." });

    await summon(page);
    await submitTypedCommand(page, "what time is it");

    await expect(page.getByText("Success", { exact: true })).toBeVisible();
    // The clock's answer, never the model's ("It's noon.").
    await expect(page.getByText(/^It's \d{1,2}:\d{2}/)).toBeVisible();
  });

  test("ambiguous command → Awaiting → clarify", async ({ page }) => {
    await gotoWithVoiceLoop(page);
    await mockOllama(page, {
      kind: "clarify",
      question: "Did you mean Notepad or the Calculator?",
    });

    await summon(page);
    await submitTypedCommand(page, "open the thing");

    await expect(page.getByText("Awaiting", { exact: true })).toBeVisible();
    await expect(page.getByText("Did you mean Notepad or the Calculator?")).toBeVisible();
    // Re-armed for the clarifying reply — typed fallback shows the input again.
    await expect(page.getByLabel("Type your request")).toBeVisible();
  });

  test("English + Deutsch: a German command gets a German reply", async ({ page }) => {
    await gotoWithVoiceLoop(page, { language: "auto" });
    let prompt = "";
    await page.route(OLLAMA_CHAT_URL, (route) => {
      const body = route.request().postDataJSON() as { messages: { role: string; content: string }[] };
      prompt = body.messages[0].content;
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          message: { content: JSON.stringify({ ...DEFAULT_INTENT, kind: "info", params: { topic: "time" }, confidence: 0.9 }) },
        }),
      });
    });

    await summon(page);
    await submitTypedCommand(page, "wie spät ist es");

    await expect(page.getByText(/^Es ist \d{1,2}:\d{2} Uhr\.$/)).toBeVisible();
    expect(prompt).toContain("The user spoke German.");
  });

  test("a long reply wraps inside a 320 px window", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await gotoWithVoiceLoop(page);
    const question =
      "Did you mean the Notepad skill you added last week, the calculator that comes with the system, or the text editor in your projects folder?";
    await mockOllama(page, { kind: "clarify", question });

    await summon(page);
    await submitTypedCommand(page, "open the thing");

    const caption = page.getByText(question);
    await expect(caption).toBeVisible();
    const box = await caption.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(320);
  });

  test("Claude switched on in the browser preview says it needs the desktop app", async ({ page }) => {
    await gotoWithVoiceLoop(page, { claude_mode: "always" });

    await summon(page);
    await submitTypedCommand(page, "how far away is the moon");

    await expect(page.getByText("Error", { exact: true })).toBeVisible();
    await expect(page.getByText("Claude needs the JarvOS desktop app.")).toBeVisible();
  });

  test("strict-mode rejection → Error", async ({ page }) => {
    // allowlist_mode defaults to "strict" — an adhoc target outside the
    // registry is rejected outright instead of prompting to confirm.
    await gotoWithVoiceLoop(page);
    await mockOllama(page, {
      kind: "adhoc",
      action_type: "launch_app",
      target: "Random Unregistered App",
      confidence: 0.9,
      speech: "Opening it.",
    });

    await summon(page);
    await submitTypedCommand(page, "open random unregistered app");

    await expect(page.getByText("Error", { exact: true })).toBeVisible();
    await expect(page.getByText("That's not on your allowlist.")).toBeVisible();
  });

  test("Escape dismisses an active session back to Idle", async ({ page }) => {
    await gotoWithVoiceLoop(page);

    await summon(page);
    await expect(page.getByLabel("Type your request")).toBeVisible();

    await page.keyboard.press("Escape");

    await expect(page.getByText("Idle", { exact: true })).toBeVisible();
    await expect(page.getByText(/ESC TO DISMISS/)).toBeVisible();
  });

  test("clicking away from the orb dismisses an active session", async ({ page }) => {
    await gotoWithVoiceLoop(page);
    const viewport = page.viewportSize();
    if (!viewport) throw new Error("Expected a configured viewport for the click-away test.");

    // Click the orb (center of its glow at 50%/42% of the viewport, per the
    // design reference) to summon, then click far into an empty corner.
    await expect(page.getByText("Idle", { exact: true })).toBeVisible();
    await page.mouse.click(viewport.width * 0.5, viewport.height * 0.42);
    await expect(page.getByLabel("Type your request")).toBeVisible();

    await page.mouse.click(10, 10);

    await expect(page.getByText("Idle", { exact: true })).toBeVisible();
  });
});
