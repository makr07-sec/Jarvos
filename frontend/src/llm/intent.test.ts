import { describe, expect, it } from "vitest";
import {
  builtinsIn,
  decide,
  fillTemplate,
  isoDate,
  matchSkills,
  MAX_PLAN_STEPS,
  parseConfirmation,
  parseSpokenNumber,
} from "./intent";
import type { Config, Intent, IntentStep, Skill } from "../types";
import { DEFAULT_CONFIG } from "../types";

const skill = (over: Partial<Skill>): Skill => ({
  id: "spotify",
  name: "Spotify",
  description: "Play music",
  aliases: ["music"],
  action_type: "launch_app",
  target: "spotify",
  parameters: [],
  requires_confirmation: false,
  quiet: false,
  enabled: true,
  ...over,
});

const intent = (over: Partial<Intent>): Intent => ({
  kind: "skill",
  skill_id: "spotify",
  action_type: null,
  target: null,
  params: {},
  steps: [],
  confidence: 0.9,
  speech: "Opening Spotify.",
  question: null,
  ...over,
});

const cfg = (over: Partial<Config> = {}): Config => ({ ...DEFAULT_CONFIG, ...over });

describe("decide (spec §8.2 branching)", () => {
  it("high confidence + single match + permitted → execute", () => {
    const d = decide(intent({}), [skill({})], cfg());
    expect(d.type).toBe("execute");
    if (d.type === "execute") {
      expect(d.steps).toHaveLength(1);
      expect(d.steps[0].target).toBe("spotify");
      expect(d.speech).toBe("Opening Spotify.");
    }
  });

  it("low confidence → clarify, never guess (§6.3)", () => {
    const d = decide(intent({ confidence: 0.3 }), [skill({})], cfg());
    expect(d.type).toBe("clarify");
  });

  it("kind note → note decision carrying the text to save", () => {
    const d = decide(
      intent({ kind: "note", skill_id: null, params: { text: " call Anna on Friday " }, speech: "I will remind you at 5." }),
      [],
      cfg(),
    );
    expect(d).toEqual({ type: "note", text: "call Anna on Friday", speech: "Saved to your inbox." });
  });

  it("kind note without text → asks what to remember", () => {
    const d = decide(intent({ kind: "note", skill_id: null, params: {} }), [], cfg());
    expect(d).toEqual({ type: "clarify", question: "What should I remember?" });
  });

  it("kind note with low confidence → clarify, nothing is saved", () => {
    const d = decide(intent({ kind: "note", params: { text: "x" }, confidence: 0.2 }), [], cfg());
    expect(d.type).toBe("clarify");
  });

  it("kind recall → a notes search for the topic, without asking", () => {
    const on = cfg({ notes_search: true });
    const d = decide(intent({ kind: "recall", skill_id: null, params: { text: " pricing 2027 " } }), [], on);
    expect(d).toEqual({ type: "recall", query: "pricing 2027" });
  });

  it("kind recall while the notes search is off → says where to turn it on, nothing is searched", () => {
    const d = decide(intent({ kind: "recall", skill_id: null, params: { text: "pricing" } }), [], cfg());
    expect(d).toEqual({
      type: "error",
      message: "Reading your notes aloud is off. Turn it on in Settings under SignalForge inbox.",
    });
  });

  it("kind recall without a topic → asks what to look up, in the request's language", () => {
    const on = cfg({ notes_search: true });
    const d = decide(intent({ kind: "recall", skill_id: null, params: {} }), [], on, new Date(), "de");
    expect(d).toEqual({ type: "clarify", question: "Was soll ich in deinen Notizen nachschauen?" });
  });

  it("kind recall with low confidence → clarify, nothing is searched", () => {
    const on = cfg({ notes_search: true });
    const d = decide(intent({ kind: "recall", params: { text: "x" }, confidence: 0.2 }), [], on);
    expect(d.type).toBe("clarify");
  });

  it("kind none → error 'I don't know how to do that'", () => {
    const d = decide(intent({ kind: "none" }), [skill({})], cfg());
    expect(d.type).toBe("error");
  });

  it("clarify kind carries the model's question", () => {
    const d = decide(intent({ kind: "clarify", question: "Which playlist?" }), [skill({})], cfg());
    expect(d).toEqual({ type: "clarify", question: "Which playlist?" });
  });

  it("unknown skill id → error", () => {
    const d = decide(intent({ skill_id: "nope" }), [skill({})], cfg());
    expect(d.type).toBe("error");
  });

  it("multiple alias matches → disambiguation question", () => {
    const skills = [
      skill({ id: "a", name: "Focus Playlist", aliases: ["playlist"] }),
      skill({ id: "b", name: "Evening Playlist", aliases: ["playlist"] }),
    ];
    const d = decide(intent({ skill_id: "playlist" }), skills, cfg());
    expect(d.type).toBe("clarify");
    if (d.type === "clarify") {
      expect(d.question).toContain("Focus Playlist");
      expect(d.question).toContain("Evening Playlist");
    }
  });

  it("disabled skills never match", () => {
    const d = decide(intent({}), [skill({ enabled: false })], cfg());
    expect(d.type).toBe("error");
  });

  it("requires_confirmation → confirm with the pending step", () => {
    const d = decide(intent({}), [skill({ requires_confirmation: true })], cfg());
    expect(d.type).toBe("confirm");
    if (d.type === "confirm") {
      expect(d.question).toBe("Should I go ahead — Spotify?");
      expect(d.steps[0].target).toBe("spotify");
    }
  });

  it("registered script runs under registered_only policy", () => {
    const s = skill({ action_type: "run_script", target: "backup.ps1" });
    const d = decide(intent({}), [s], cfg({ script_policy: "registered_only" }));
    expect(d.type).toBe("execute");
  });

  it("script_policy off disables even registered scripts", () => {
    const s = skill({ action_type: "run_script", target: "backup.ps1" });
    const d = decide(intent({}), [s], cfg({ script_policy: "off" }));
    expect(d.type).toBe("error");
  });

  it("missing required parameter → clarify asking for it", () => {
    const s = skill({
      target: "https://search.example/{query}",
      action_type: "open_url",
      parameters: [{ name: "query", type: "string", required: true }],
    });
    const d = decide(intent({}), [s], cfg());
    expect(d.type).toBe("clarify");
    if (d.type === "clarify") expect(d.question).toContain("query");
  });

  it("substitutes extracted params into the target", () => {
    const s = skill({
      target: "https://search.example/{query}",
      action_type: "open_url",
      parameters: [{ name: "query", type: "string", required: true }],
    });
    const d = decide(intent({ params: { query: "tauri" } }), [s], cfg());
    expect(d.type).toBe("execute");
    if (d.type === "execute") expect(d.steps[0].target).toBe("https://search.example/tauri");
  });

  it("percent-encodes spoken values into a URL, so they can't add parameters", () => {
    const s = skill({
      target: "https://search.example/?q={query}",
      action_type: "open_url",
      parameters: [{ name: "query", type: "string", required: true }],
    });
    const d = decide(intent({ params: { query: "fish & chips?x=1#y" } }), [s], cfg());
    expect(d.type).toBe("execute");
    if (d.type === "execute") {
      expect(d.steps[0].target).toBe("https://search.example/?q=fish%20%26%20chips%3Fx%3D1%23y");
    }
  });

  it("only declared parameters are filled; a model answer can't fill built-ins", () => {
    const s = skill({
      target: "https://x.example/?q={query}&c={clipboard}&u={undeclared}",
      action_type: "open_url",
      parameters: [{ name: "query", type: "string", required: true }],
    });
    const d = decide(intent({ params: { query: "a", clipboard: "stolen", undeclared: "b" } }), [s], cfg());
    expect(d.type).toBe("execute");
    if (d.type === "execute") {
      expect(d.steps[0].target).toBe("https://x.example/?q=a&c={clipboard}&u={undeclared}");
      expect(d.steps[0].values).toEqual({ query: "a" });
    }
  });

  it("a missing optional parameter becomes empty, not a literal {name}", () => {
    const s = skill({
      target: "https://x.example/{page}",
      action_type: "open_url",
      parameters: [{ name: "page", type: "string", required: false }],
    });
    const d = decide(intent({}), [s], cfg());
    if (d.type !== "execute") throw new Error(`expected execute, got ${d.type}`);
    expect(d.steps[0].target).toBe("https://x.example/");
  });

  it("a number parameter that isn't a number → asks for one", () => {
    const s = skill({
      target: "timer.ps1 {minutes}",
      action_type: "run_script",
      parameters: [{ name: "minutes", type: "number", required: true }],
    });
    expect(decide(intent({ params: { minutes: "ten-ish" } }), [s], cfg()).type).toBe("clarify");
    const ok = decide(intent({ params: { minutes: "2,5" } }), [s], cfg());
    if (ok.type !== "execute") throw new Error(`expected execute, got ${ok.type}`);
    expect(ok.steps[0].target).toBe("timer.ps1 2.5");
  });

  it("a quiet skill runs without a spoken reply", () => {
    const d = decide(intent({}), [skill({ quiet: true })], cfg());
    expect(d).toMatchObject({ type: "execute", speech: "" });
  });
});

describe("decide — adhoc actions vs allowlist (§8.3, §10)", () => {
  const adhoc = intent({ kind: "adhoc", skill_id: null, action_type: "open_url", target: "https://x.dev" });

  it("strict mode rejects unknown targets to Error", () => {
    const d = decide(adhoc, [], cfg({ allowlist_mode: "strict" }));
    expect(d.type).toBe("error");
  });

  it("prompt mode routes unknown targets to Awaiting-confirm", () => {
    const d = decide(adhoc, [], cfg({ allowlist_mode: "prompt" }));
    expect(d.type).toBe("confirm");
    if (d.type === "confirm") {
      expect(d.question).toBe("“https://x.dev” isn't on your allowlist. Open it anyway?");
      // Dispatched exactly as approved: nothing gets filled into it later.
      expect(d.steps[0]).toMatchObject({ template: "https://x.dev", values: {}, skill: null });
    }
  });

  it("free-form scripts never run under registered_only, even in prompt allowlist", () => {
    const script = intent({ kind: "adhoc", skill_id: null, action_type: "run_script", target: "rm -rf /" });
    const d = decide(script, [], cfg({ allowlist_mode: "prompt", script_policy: "registered_only" }));
    expect(d.type).toBe("error");
  });

  it("script_policy prompt confirms unknown scripts first", () => {
    const script = intent({ kind: "adhoc", skill_id: null, action_type: "run_script", target: "echo hi" });
    const d = decide(script, [], cfg({ script_policy: "prompt" }));
    expect(d.type).toBe("confirm");
  });
});

describe("decide — multi-step plans", () => {
  const notepad = skill({ id: "notepad", name: "Notepad", aliases: [], target: "notepad" });
  const site = skill({ id: "site", name: "Site", aliases: [], action_type: "open_url", target: "https://x.dev" });
  const step = (skill_id: string | null, over: Partial<IntentStep> = {}): IntentStep => ({
    skill_id,
    action_type: null,
    target: null,
    params: {},
    ...over,
  });
  const plan = (steps: IntentStep[], over: Partial<Intent> = {}) =>
    intent({ kind: "plan", skill_id: null, speech: "", steps, ...over });

  it("runs registered steps in order with one combined line", () => {
    const d = decide(plan([step("notepad"), step("site")]), [notepad, site], cfg());
    expect(d.type).toBe("execute");
    if (d.type === "execute") {
      expect(d.steps.map((s) => s.target)).toEqual(["notepad", "https://x.dev"]);
      expect(d.speech).toBe("On it: Notepad, then Site.");
    }
  });

  it("one step that needs a yes → one question for the whole plan", () => {
    const risky = { ...site, requires_confirmation: true };
    const d = decide(plan([step("notepad"), step("site")]), [notepad, risky], cfg());
    expect(d.type).toBe("confirm");
    if (d.type === "confirm") {
      expect(d.question).toBe("Should I go ahead with all 2: Notepad, then Site?");
      expect(d.steps).toHaveLength(2);
    }
  });

  it("an unknown step stops the whole plan before anything runs and names the step", () => {
    const d = decide(plan([step("notepad"), step("nope")]), [notepad], cfg());
    expect(d).toEqual({ type: "error", message: "Step 2: I don't know how to do that." });
  });

  it("an unregistered step follows the allowlist (strict → error, prompt → confirm)", () => {
    const p = plan([step("notepad"), step(null, { action_type: "open_url", target: "https://y.dev" })]);
    expect(decide(p, [notepad], cfg({ allowlist_mode: "strict" })).type).toBe("error");
    const d = decide(p, [notepad], cfg({ allowlist_mode: "prompt" }));
    expect(d.type).toBe("confirm");
    // One question, but it still says why the unregistered step needs the yes.
    if (d.type === "confirm") {
      expect(d.question).toBe(
        "“https://y.dev” isn't on your allowlist. Should I go ahead with all 2: Notepad, then https://y.dev?",
      );
    }
  });

  it("an unregistered script in a plan (script_policy prompt) is named as unregistered", () => {
    const p = plan([step("notepad"), step(null, { action_type: "run_script", target: "cleanup.sh" })]);
    const d = decide(p, [notepad], cfg({ script_policy: "prompt" }));
    if (d.type !== "confirm") throw new Error(`expected confirm, got ${d.type}`);
    expect(d.question).toContain("“cleanup.sh” is a script you haven't registered.");
  });

  it("a free-form script step never runs under registered_only", () => {
    const p = plan([step("notepad"), step(null, { action_type: "run_script", target: "echo hi" })]);
    expect(decide(p, [notepad], cfg({ allowlist_mode: "prompt" })).type).toBe("error");
  });

  it(`more than ${MAX_PLAN_STEPS} steps is refused, nothing runs`, () => {
    const steps = Array.from({ length: MAX_PLAN_STEPS + 1 }, () => step("notepad"));
    expect(decide(plan(steps), [notepad], cfg()).type).toBe("error");
  });

  it("an empty plan is not understood", () => {
    expect(decide(plan([]), [notepad], cfg()).type).toBe("error");
  });

  it("a low-confidence plan → clarify", () => {
    expect(decide(plan([step("notepad")], { confidence: 0.2 }), [notepad], cfg()).type).toBe("clarify");
  });

  it("all steps quiet → no spoken reply", () => {
    const quiet = { ...notepad, quiet: true };
    const d = decide(plan([step("notepad"), step("notepad")]), [quiet], cfg());
    expect(d).toMatchObject({ type: "execute", speech: "" });
  });
});

describe("decide — time and date come from the clock", () => {
  const now = new Date(2026, 10, 12, 14, 5);

  it("time", () => {
    const d = decide(intent({ kind: "info", params: { topic: "time" }, speech: "It's noon." }), [], cfg(), now);
    expect(d.type).toBe("answer");
    if (d.type === "answer") {
      expect(d.speech).toBe("It's 14:05.");
      expect(d.speech).not.toContain("noon");
    }
  });

  it("date", () => {
    const d = decide(intent({ kind: "info", params: { topic: "date" } }), [], cfg(), now);
    expect(d.type).toBe("answer");
    if (d.type === "answer") expect(d.speech).toContain("November");
  });

  it("any other topic is not answered", () => {
    expect(decide(intent({ kind: "info", params: { topic: "weather" } }), [], cfg(), now).type).toBe("error");
  });
});

describe("decide — answers to questions (Claude)", () => {
  it("speaks the answer and runs nothing", () => {
    const d = decide(intent({ kind: "answer", speech: "  About 384,000 km.  " }), [], cfg());
    expect(d).toEqual({ type: "answer", speech: "About 384,000 km." });
  });

  it("an empty answer is no answer", () => {
    expect(decide(intent({ kind: "answer", speech: " " }), [], cfg()).type).toBe("error");
  });

  it("an unsure answer asks back instead", () => {
    expect(decide(intent({ kind: "answer", speech: "Maybe Paris.", confidence: 0.2 }), [], cfg()).type).toBe("clarify");
  });
});

describe("helpers", () => {
  it("matchSkills prefers id, then name, then alias — case-insensitive", () => {
    const skills = [skill({ id: "spotify", name: "Spotify", aliases: ["music"] })];
    expect(matchSkills("SPOTIFY", skills)).toHaveLength(1);
    expect(matchSkills("Music", skills)).toHaveLength(1);
    expect(matchSkills("", skills)).toHaveLength(0);
  });

  it("fillTemplate leaves unknown placeholders intact", () => {
    expect(fillTemplate("run {a} {b}", { a: "1" }, "run_script")).toBe("run 1 {b}");
  });

  it("fillTemplate is a single pass: an inserted value is never filled again", () => {
    expect(fillTemplate("open {a} {b}", { a: "{b}", b: "x" }, "launch_app")).toBe("open {b} x");
  });

  it("builtinsIn lists each built-in placeholder once", () => {
    expect(builtinsIn("https://x/?q={clipboard}&d={date}&e={clipboard}&f={query}")).toEqual(["clipboard", "date"]);
  });

  it("parseSpokenNumber reads thousands separators and decimal commas", () => {
    expect(parseSpokenNumber("1,000")).toBe(1000);
    expect(parseSpokenNumber("1,000,000")).toBe(1000000);
    expect(parseSpokenNumber("1'000")).toBe(1000);
    expect(parseSpokenNumber("1 000.5")).toBe(1000.5);
    expect(parseSpokenNumber("2,5")).toBe(2.5);
    expect(parseSpokenNumber("-3")).toBe(-3);
    expect(parseSpokenNumber("ten")).toBeNull();
    expect(parseSpokenNumber("1,2,3")).toBeNull();
    expect(parseSpokenNumber("1e9")).toBeNull();
  });

  it("isoDate pads month and day", () => {
    expect(isoDate(new Date(2026, 0, 5))).toBe("2026-01-05");
  });

  it("parseConfirmation understands voice yes/no", () => {
    expect(parseConfirmation("Yes, go ahead.")).toBe("yes");
    expect(parseConfirmation("nope")).toBe("no");
    expect(parseConfirmation("never mind")).toBe("no");
    expect(parseConfirmation("what about tuesday")).toBeNull();
  });

  it("parseConfirmation understands German too, and a negation means no", () => {
    expect(parseConfirmation("Ja, bitte.")).toBe("yes");
    expect(parseConfirmation("klar")).toBe("yes");
    expect(parseConfirmation("Mach das!")).toBe("yes");
    expect(parseConfirmation("Nein")).toBe("no");
    expect(parseConfirmation("nö")).toBe("no");
    expect(parseConfirmation("lieber nicht")).toBe("no");
    expect(parseConfirmation("mach das nicht")).toBe("no");
    expect(parseConfirmation("ja nicht")).toBe("no");
    expect(parseConfirmation("Januar")).toBeNull();
    expect(parseConfirmation("mach")).toBeNull();
    expect(parseConfirmation("okay, don't")).toBe("no");
    for (const taken of ["Ja… nein, stopp!", "Ja, stopp", "Okay, nein", "OK, cancel", "yes no", "ja, vergiss es"]) expect(parseConfirmation(taken)).toBe("no");
    expect(parseConfirmation("yes, actually not now")).toBe("no");
    expect(parseConfirmation("Ja…")).toBe("yes");
    expect(parseConfirmation("ok; go")).toBe("yes");
  });
});

describe("decide — in German", () => {
  const now = new Date(2026, 10, 12, 14, 5);

  it("answers the time and date in German", () => {
    const time = decide(intent({ kind: "info", params: { topic: "time" } }), [], cfg(), now, "de");
    expect(time).toEqual({ type: "answer", speech: "Es ist 14:05 Uhr." });
    const date = decide(intent({ kind: "info", params: { topic: "date" } }), [], cfg(), now, "de");
    expect(date.type === "answer" && date.speech).toMatch(/^Heute ist Donnerstag, 12\. November 2026\.$/);
  });

  it("refuses, asks and confirms in German", () => {
    const adhoc = intent({ kind: "adhoc", skill_id: null, action_type: "launch_app", target: "calc" });
    expect(decide(adhoc, [], cfg({ allowlist_mode: "strict" }), now, "de")).toEqual({
      type: "error",
      message: "Das steht nicht auf deiner Liste erlaubter Apps und Seiten.",
    });
    const asked = decide(adhoc, [], cfg({ allowlist_mode: "prompt" }), now, "de");
    expect(asked.type === "confirm" && asked.question).toBe("„calc“ steht nicht auf deiner Liste. Trotzdem öffnen?");
    const two = [skill({ id: "a", name: "Editor A" }), skill({ id: "b", name: "Editor B", aliases: [] })];
    const which = decide(intent({ skill_id: "music" }), [two[0], { ...two[1], aliases: ["music"] }], cfg(), now, "de");
    expect(which).toEqual({ type: "clarify", question: "Welches – Editor A oder Editor B?" });
    expect(decide(intent({ kind: "none" }), [], cfg(), now, "de")).toEqual({ type: "error", message: "Das kann ich nicht." });
  });

  it("the default speech for a skill is German too", () => {
    const d = decide(intent({ speech: "" }), [skill({})], cfg(), now, "de");
    expect(d.type === "execute" && d.speech).toBe("Ich öffne Spotify.");
  });
});

describe("decide — custom connection", () => {
  const on = cfg({ connector_name: "the company", dev_options: true });
  const ask = (params: Record<string, string>, config = on, lang: "en" | "de" = "en") =>
    decide(intent({ kind: "connector", skill_id: null, params }), [], config, new Date(), lang);

  it("does nothing without a connection", () => {
    expect(ask({ action: "briefing" }, cfg()).type).toBe("error");
  });

  it("is off while the developer options are hidden", () => {
    expect(ask({ action: "briefing" }, cfg({ connector_name: "the company", dev_options: false })).type).toBe("error");
  });

  it("reads without asking", () => {
    expect(ask({ action: "briefing" })).toEqual({ type: "connector", call: { action: "briefing" }, confirm: null });
    expect(ask({ action: "Approvals" })).toEqual({ type: "connector", call: { action: "approvals" }, confirm: null });
  });

  it("asks before passing a task on, in the request's language", () => {
    expect(ask({ action: "task" })).toEqual({ type: "clarify", question: "What should I pass on?" });
    expect(ask({ action: "task", text: "Check the load test." })).toEqual({
      type: "connector",
      call: { action: "task", text: "Check the load test." },
      confirm: "Pass this on to the company: “Check the load test.”?",
    });
    const de = ask({ action: "task", text: "Prüf den Lasttest." }, on, "de");
    expect(de.type === "connector" && de.confirm).toBe("An the company weitergeben: „Prüf den Lasttest.“?");
  });

  it("a decision needs a number and approve or reject; the yes comes after the lookup", () => {
    expect(ask({ action: "decide", item: "2", decision: "approve" })).toEqual({
      type: "connector",
      call: { action: "decide", item: 2, decision: "approve" },
      confirm: null,
    });
    expect(ask({ action: "decide", item: "second", decision: "approve" })).toEqual({
      type: "clarify",
      question: "Which number?",
    });
    expect(ask({ action: "decide", item: "0", decision: "reject" }).type).toBe("clarify");
    expect(ask({ action: "decide", item: "1", decision: "maybe" })).toEqual({
      type: "clarify",
      question: "Approve or reject?",
    });
    expect(ask({ action: "delete everything" }).type).toBe("error");
  });
});
