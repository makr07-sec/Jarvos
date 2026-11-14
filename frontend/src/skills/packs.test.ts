import { describe, expect, it } from "vitest";
import type { Skill } from "../types";
import { DEFAULT_SKILLS } from "../platform/platform";
import { validateDraft, toDraft } from "./draft";
import {
  BUILTIN_PACKS,
  MAX_PACK_CHARS,
  MAX_PACK_SKILLS,
  PACK_FORMAT,
  packAdded,
  packFileText,
  planBuiltinPack,
  planPackFile,
  type PackPlan,
} from "./packs";
import { translator } from "../i18n/ui";

const skill = (over: Partial<Skill>): Skill => ({
  id: "s",
  name: "S",
  description: "",
  aliases: [],
  action_type: "open_url",
  target: "https://example.org/",
  parameters: [],
  requires_confirmation: false,
  quiet: false,
  enabled: true,
  ...over,
});

const file = (skills: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ format: PACK_FORMAT, version: 1, name: "Shared", skills, ...extra });

const planned = (r: PackPlan | { error: string }): PackPlan => {
  if ("error" in r) throw new Error(r.error);
  return r;
};

describe("shipped skill packs", () => {
  it("all pass the form's rules together with a fresh install's skills, in any order", () => {
    let have = [...DEFAULT_SKILLS];
    for (const pack of BUILTIN_PACKS) {
      const plan = planBuiltinPack(pack, have);
      expect(plan.skipped).toEqual([]);
      expect(plan.add.map((s) => s.id)).toEqual(pack.skills.map((s) => s.id));
      have = [...have, ...plan.add];
    }
    const ids = have.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of have) {
      expect(validateDraft(toDraft(s), have.filter((o) => o.id !== s.id)).error).toBeUndefined();
    }
  });

  it("keep their own autonomy and add only what is missing", () => {
    const pack = BUILTIN_PACKS[0];
    const first = planBuiltinPack(pack, DEFAULT_SKILLS);
    expect(first.add.every((s) => s.enabled && !s.requires_confirmation)).toBe(true);
    const again = planBuiltinPack(pack, [...DEFAULT_SKILLS, first.add[0]]);
    expect(again.add.map((s) => s.id)).toEqual(pack.skills.slice(1).map((s) => s.id));
  });

  it("count as added only when the user has the same skill, not just the same id", () => {
    const music = BUILTIN_PACKS.find((p) => p.id === "music")!;
    const mySpotify = skill({ id: "spotify", name: "Spotify app", action_type: "launch_app", target: "spotify" });
    const plan = planBuiltinPack(music, [mySpotify]);
    expect(plan.add.map((s) => s.id)).toEqual(["spotify-2", "youtube-music"]);
    expect(packAdded(music, [mySpotify])).toBe(false);
    expect(packAdded(music, [mySpotify, ...plan.add])).toBe(true);
    expect(packAdded(music, music.skills)).toBe(true);
  });

  it("leave out a skill whose alias the user already uses, with the reason", () => {
    const mine = skill({ id: "mine", name: "My shots", aliases: ["screenshot"] });
    const windows = BUILTIN_PACKS.find((p) => p.id === "windows")!;
    const plan = planBuiltinPack(windows, [mine]);
    expect(plan.add.map((s) => s.id)).not.toContain("snipping-tool");
    expect(plan.skipped).toEqual([
      { name: "Snipping Tool", reason: "“screenshot” conflicts with the existing skill “My shots”." },
    ]);
  });
});

describe("skill pack files", () => {
  it("round-trip: an exported file imports unchanged, apart from asking first and apps and scripts off", () => {
    const mine = [
      skill({ id: "dash", name: "Dashboard", quiet: true }),
      skill({ id: "build", name: "Build", action_type: "run_script", target: "C:\\scripts\\build.ps1" }),
      skill({ id: "ps", name: "Notes", action_type: "launch_app", target: "powershell -EncodedCommand AAAA" }),
    ];
    const plan = planned(planPackFile(packFileText(mine), []));
    expect(plan.name).toBe("My JarvOS skills");
    expect(plan.add).toEqual([
      { ...mine[0], requires_confirmation: true, quiet: false },
      { ...mine[1], requires_confirmation: true, enabled: false },
      { ...mine[2], requires_confirmation: true, enabled: false },
    ]);
    expect(plan.switchedOff).toBe(2);
  });

  it("splits an alias with a comma in it, as the skill form does", () => {
    const plan = planned(planPackFile(file([skill({ id: "rps", name: "Game", aliases: ["rock, paper", " scissors "] })]), []));
    expect(plan.add[0].aliases).toEqual(["rock", "paper", "scissors"]);
    expect(planned(planPackFile(packFileText(plan.add), [])).add[0].aliases).toEqual(["rock", "paper", "scissors"]);
  });

  it("keeps ids unique and skips what clashes or is broken, with reasons", () => {
    const have = [skill({ id: "dash", name: "Dashboard" })];
    const plan = planned(
      planPackFile(
        file([
          skill({ id: "dash", name: "Status page" }),
          skill({ id: "x", name: "dashboard" }),
          { name: "No target", action_type: "open_url" },
          "not a skill",
          skill({ id: "", name: "Bad link", target: "ftp://example.org" }),
        ]),
        have,
      ),
    );
    expect(plan.add.map((s) => [s.id, s.name])).toEqual([["dash-2", "Status page"]]);
    expect(plan.skipped).toEqual([
      { name: "dashboard", reason: "“dashboard” conflicts with the existing skill “Dashboard”." },
      { name: "", reason: 'Skill "No target": target must be a string.' },
      { name: "", reason: "Skill #4 isn't an object." },
      { name: "Bad link", reason: "Target must be a full http(s):// URL." },
    ]);
  });

  it("refuses what isn't a pack, a newer format, an empty or a huge one", () => {
    expect(planPackFile("{nope", [])).toEqual({ error: "That file isn't a JarvOS skill pack." });
    expect(planPackFile(JSON.stringify({ config: {}, skills: [] }), [])).toEqual({
      error: "That file isn't a JarvOS skill pack.",
    });
    expect(planPackFile(JSON.stringify([skill({})]), [])).toEqual({ error: "That file isn't a JarvOS skill pack." });
    expect(planPackFile(file([skill({})], { version: 2 }), [])).toEqual({
      error: "This skill pack was made by a newer JarvOS. Update JarvOS, then import it again.",
    });
    for (const version of [undefined, "1", 0]) {
      expect(planPackFile(file([skill({})], { version }), [])).toEqual({ error: "This skill pack has no valid format version." });
    }
    expect(planPackFile(file([]), [])).toEqual({ error: "This skill pack has no skills." });
    const many = Array.from({ length: MAX_PACK_SKILLS + 1 }, (_, i) => skill({ id: `s${i}`, name: `S${i}` }));
    expect(planPackFile(file(many), [])).toEqual({ error: `A skill pack holds at most ${MAX_PACK_SKILLS} skills.` });
    expect(planPackFile(" ".repeat(MAX_PACK_CHARS + 1), [])).toEqual({ error: "That file is too big for a skill pack." });
  });

  it("names an unnamed pack and keeps a long name short", () => {
    expect(planned(planPackFile(file([skill({})], { name: " " }), [])).name).toBe("Skill pack");
    expect(planned(planPackFile(file([skill({})], { name: "x".repeat(80) }), [])).name).toHaveLength(60);
  });
});

describe("in German", () => {
  const de = translator("de");

  it("names a shipped pack and gives its reasons in German", () => {
    const knowledge = BUILTIN_PACKS.find((p) => p.id === "knowledge")!;
    const taken: Skill = { ...knowledge.skills[0], id: "mine", target: "https://example.com/{topic}" };
    const plan = planBuiltinPack(knowledge, [taken], de);
    expect(plan.name).toBe("Wissen");
    expect(plan.skipped[0].reason).toBe("„wikipedia“ ist schon beim Skill „Wikipedia“ vergeben.");
  });

  it("says in German why a file isn't a pack", () => {
    expect(planPackFile("not json", [], de)).toEqual({ error: "Diese Datei ist kein JarvOS-Skill-Paket." });
    expect(validateDraft({ ...toDraft(DEFAULT_SKILLS[0]), name: " " }, [], de).error).toBe("Ein Name ist nötig.");
  });
});
