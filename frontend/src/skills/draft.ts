// One skill as the Settings form edits it, and the rules every skill passes
// before it is saved: typed in by hand, restored from a backup, added from a
// ready-made pack or imported from a skill pack file (skills/packs.ts).

import type { ActionType, Skill, SkillParameter } from "../types";
import { BUILTIN_PLACEHOLDERS } from "../types";

export interface SkillDraft {
  id: string;
  name: string;
  description: string;
  aliases: string;
  action_type: ActionType;
  target: string;
  parameters: string;
  autonomy: Autonomy;
  enabled: boolean;
}

/** The three autonomy levels of a skill, stored as requires_confirmation +
 *  quiet so older skill files and backups keep working. */
export type Autonomy = "ask" | "tell" | "quiet";

export function autonomyOf(requiresConfirmation: boolean, quiet: boolean): Autonomy {
  if (requiresConfirmation) return "ask";
  return quiet ? "quiet" : "tell";
}

export function toDraft(s: Skill): SkillDraft {
  return {
    id: s.id,
    name: s.name,
    description: s.description,
    aliases: s.aliases.join(", "),
    action_type: s.action_type,
    target: s.target,
    parameters: s.parameters.map((p) => `${p.name},${p.type},${p.required ? "required" : "optional"}`).join("\n"),
    autonomy: autonomyOf(s.requires_confirmation, s.quiet),
    enabled: s.enabled,
  };
}

export function emptyDraft(): SkillDraft {
  return {
    id: "",
    name: "",
    description: "",
    aliases: "",
    action_type: "launch_app",
    target: "",
    parameters: "",
    autonomy: "tell",
    enabled: true,
  };
}

export function parseParameters(text: string): SkillParameter[] | string {
  const out: SkillParameter[] = [];
  for (const line of text.split("\n").map((l) => l.trim()).filter(Boolean)) {
    const [name, type = "string", req = "optional"] = line.split(",").map((p) => p.trim());
    if (!name) return `Parameter line "${line}" needs a name.`;
    if ((BUILTIN_PLACEHOLDERS as readonly string[]).includes(name)) {
      return `"${name}" is filled in by JarvOS itself — pick another parameter name.`;
    }
    if (!["string", "number", "boolean"].includes(type)) {
      return `Parameter "${name}": type must be string, number or boolean.`;
    }
    out.push({ name, type: type as SkillParameter["type"], required: req === "required" });
  }
  return out;
}

export function validateDraft(draft: SkillDraft, others: Skill[]): { skill?: Skill; error?: string } {
  const name = draft.name.trim();
  if (!name) return { error: "Name is required." };
  const aliases = draft.aliases.split(",").map((a) => a.trim()).filter(Boolean);
  const mine = new Set([name.toLowerCase(), ...aliases.map((a) => a.toLowerCase())]);
  for (const other of others) {
    const theirs = [other.name.toLowerCase(), ...other.aliases.map((a) => a.toLowerCase())];
    const clash = theirs.find((t) => mine.has(t));
    if (clash) return { error: `“${clash}” conflicts with the existing skill “${other.name}”.` };
  }
  const target = draft.target.trim();
  if (!target) return { error: "Target is required." };
  if (draft.action_type === "open_url" && !/^https?:\/\/\S+$/i.test(target)) {
    return { error: "Target must be a full http(s):// URL." };
  }
  const params = parseParameters(draft.parameters);
  if (typeof params === "string") return { error: params };
  // {clipboard} is percent-encoded into a web address; in an app path or a
  // script it would hand clipboard text to a program or shell.
  if (target.includes("{clipboard}") && draft.action_type !== "open_url") {
    return { error: "{clipboard} only works in an open_url target." };
  }
  // Required params must appear as {placeholders} in the target so dispatch
  // can substitute them (declared-params rule, spec §6.5).
  for (const p of params.filter((p) => p.required)) {
    if (!target.includes(`{${p.name}}`)) {
      return { error: `Required parameter "${p.name}" must appear in the target as {${p.name}}.` };
    }
  }
  return {
    skill: {
      id: draft.id || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, ""),
      name,
      description: draft.description.trim(),
      aliases,
      action_type: draft.action_type,
      target,
      parameters: params,
      requires_confirmation: draft.autonomy === "ask",
      quiet: draft.autonomy === "quiet",
      enabled: draft.enabled,
    },
  };
}

/** Maps a raw (untrusted) skill entry from a backup or a skill pack onto the same SkillDraft shape
 *  the manual "Add skill" form produces, so imported skills run through
 *  exactly the same validateDraft rules (name/target required, alias
 *  collisions, open_url format, declared-params-in-target). */
export function skillToDraft(raw: unknown, index: number): SkillDraft | { error: string } {
  if (typeof raw !== "object" || raw === null) {
    return { error: `Skill #${index + 1} isn't an object.` };
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== "string" || !r.name.trim()) {
    return { error: `Skill #${index + 1} is missing a name.` };
  }
  if (typeof r.target !== "string") {
    return { error: `Skill "${r.name}": target must be a string.` };
  }
  const ACTION_TYPES: ActionType[] = ["launch_app", "open_url", "run_script"];
  if (!ACTION_TYPES.includes(r.action_type as ActionType)) {
    return { error: `Skill "${r.name}": action_type must be one of ${ACTION_TYPES.join(", ")}.` };
  }
  const aliases = Array.isArray(r.aliases) ? r.aliases.filter((a): a is string => typeof a === "string") : [];
  const parameters = Array.isArray(r.parameters)
    ? r.parameters
        .map((p) => {
          const param = p as Partial<SkillParameter> | null;
          if (typeof param !== "object" || param === null || typeof param.name !== "string") return "";
          return `${param.name},${param.type ?? "string"},${param.required ? "required" : "optional"}`;
        })
        .filter(Boolean)
        .join("\n")
    : "";
  return {
    id: typeof r.id === "string" ? r.id : "",
    name: r.name,
    description: typeof r.description === "string" ? r.description : "",
    aliases: aliases.join(", "),
    action_type: r.action_type as ActionType,
    target: r.target,
    parameters,
    autonomy: autonomyOf(Boolean(r.requires_confirmation), r.quiet === true),
    enabled: r.enabled !== false,
  };
}
