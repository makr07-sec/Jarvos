// Skill packs: ready-made sets JarvOS ships (Settings → Skills → Skill packs),
// and skill pack files to share skills between computers or people.
//
// A pack file is plain JSON: { format: "jarvos-skill-pack", version: 1, name,
// skills: [...] } with skills in the skills.json shape. Every imported skill
// passes the same rules as one typed into the form (skills/draft.ts). A file
// is someone else's work, so its skills always ask before they run, and the
// ones that start something on this computer (apps and scripts: on Windows an
// app target is a command line) arrive switched off until the user has looked
// at them.

import type { ActionType, Skill } from "../types";
import { skillToDraft, validateDraft } from "./draft";
import { english, type Tr } from "../i18n/ui";

export const PACK_FORMAT = "jarvos-skill-pack";
export const PACK_VERSION = 1;
export const MAX_PACK_SKILLS = 100;
/** A pack of 100 skills is far below this; anything bigger isn't a pack. */
export const MAX_PACK_CHARS = 512 * 1024;

export interface SkillPack {
  id: string;
  name: string;
  description: string;
  /** The name and description in German, for Settings in German. */
  de: { name: string; description: string };
  skills: Skill[];
  /** Offered only on Windows. */
  windowsOnly?: boolean;
}

/** A skill left out; `name` is empty when the entry had none. */
export interface PackSkip {
  name: string;
  reason: string;
}

/** What adding a pack would do, shown before anything is saved. */
export interface PackPlan {
  name: string;
  add: Skill[];
  skipped: PackSkip[];
  /** Imported apps and scripts that arrive switched off. */
  switchedOff: number;
}

function web(id: string, name: string, description: string, aliases: string[], target: string, params: string[] = []): Skill {
  return {
    id,
    name,
    description,
    aliases,
    action_type: "open_url",
    target,
    parameters: params.map((p) => ({ name: p, type: "string", required: true })),
    requires_confirmation: false,
    quiet: false,
    enabled: true,
  };
}

function app(id: string, name: string, description: string, aliases: string[], target: string): Skill {
  return {
    id,
    name,
    description,
    aliases,
    action_type: "launch_app",
    target,
    parameters: [],
    requires_confirmation: false,
    quiet: false,
    enabled: true,
  };
}

/** The packs JarvOS ships. The web search, map, YouTube and clipboard search
 *  come with every install (platform.READY_MADE_SKILLS), so they aren't here. */
export const BUILTIN_PACKS: SkillPack[] = [
  {
    id: "knowledge",
    name: "Knowledge",
    description: "look things up and translate", // i18n-ignore: German is in `de`
    de: { name: "Wissen", description: "nachschlagen und übersetzen" },
    skills: [
      web("wikipedia", "Wikipedia", "Look a topic up on Wikipedia", ["encyclopedia"], "https://en.wikipedia.org/w/index.php?search={topic}", ["topic"]),
      web(
        "wikipedia-de",
        "Wikipedia Deutsch",
        "Look a topic up on the German Wikipedia",
        ["auf Wikipedia nachschlagen"],
        "https://de.wikipedia.org/w/index.php?search={topic}",
        ["topic"],
      ),
      web(
        "translate-en",
        "Translate to English",
        "Translate a word or a sentence into English",
        ["ins Englische übersetzen"],
        "https://translate.google.com/?sl=auto&tl=en&text={text}&op=translate",
        ["text"],
      ),
      web(
        "translate-de",
        "Translate to German",
        "Translate a word or a sentence into German",
        ["ins Deutsche übersetzen"],
        "https://translate.google.com/?sl=auto&tl=de&text={text}&op=translate",
        ["text"],
      ),
    ],
  },
  {
    id: "music",
    name: "Music",
    description: "find a song, an artist or a playlist", // i18n-ignore: German is in `de`
    de: { name: "Musik", description: "einen Song, eine Band oder eine Playlist finden" },
    skills: [
      web("spotify", "Spotify", "Search Spotify for a song, an artist or a playlist", ["play on Spotify"], "https://open.spotify.com/search/{query}", ["query"]),
      web("youtube-music", "YouTube Music", "Search YouTube Music for a song or an artist", ["YT Music"], "https://music.youtube.com/search?q={query}", ["query"]),
    ],
  },
  {
    id: "google",
    name: "Mail, calendar and files",
    description: "your Google mail, calendar and Drive in the browser", // i18n-ignore: German is in `de`
    de: { name: "Mail, Kalender und Dateien", description: "dein Google-Mail, -Kalender und -Drive im Browser" },
    skills: [
      web("gmail", "Gmail", "Open Gmail, my email", ["my email", "E-Mails"], "https://mail.google.com/"),
      web("google-calendar", "Google Calendar", "Open Google Calendar, my calendar", ["my calendar", "Kalender"], "https://calendar.google.com/"),
      web("google-drive", "Google Drive", "Open Google Drive, my files online", ["my Drive"], "https://drive.google.com/"),
    ],
  },
  {
    id: "windows",
    name: "Windows tools",
    description: "apps that come with Windows", // i18n-ignore: German is in `de`
    de: { name: "Windows-Werkzeuge", description: "Apps, die mit Windows kommen" },
    windowsOnly: true,
    skills: [
      app("task-manager", "Task Manager", "Open the Windows Task Manager", ["Task-Manager"], "taskmgr"),
      app("snipping-tool", "Snipping Tool", "Take a screenshot with the Snipping Tool", ["screenshot", "Bildschirmfoto"], "snippingtool"),
      app("paint", "Paint", "Open Microsoft Paint to draw", ["MS Paint"], "mspaint"),
      app("control-panel", "Control Panel", "Open the Windows Control Panel", ["Systemsteuerung"], "control"),
    ],
  },
];

/** How the preview names what a skill does. */
export function actionLabel(action: ActionType, tr: Tr = english): string {
  switch (action) {
    case "launch_app":
      return tr("opens the app", "öffnet die App");
    case "open_url":
      return tr("opens", "öffnet");
    case "run_script":
      return tr("runs the script", "führt das Skript aus");
  }
}

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");

/** The checks shared by a shipped pack and a file. `fromFile` makes every
 *  skill ask first and switches its scripts off. Ids stay unique. */
function plan(rawSkills: unknown[], existing: Skill[], fromFile: boolean, name: string, tr: Tr): PackPlan {
  const add: Skill[] = [];
  const skipped: PackSkip[] = [];
  let switchedOff = 0;
  const taken = new Set(existing.map((s) => s.id));
  rawSkills.forEach((raw, i) => {
    const draft = skillToDraft(raw, i, tr);
    if ("error" in draft) {
      skipped.push({ name: "", reason: draft.error });
      return;
    }
    // An empty id: validateDraft makes one from the name; the pack's own id is kept below if free.
    const { skill, error } = validateDraft({ ...draft, id: "" }, [...existing, ...add], tr);
    if (error || !skill) {
      skipped.push({ name: draft.name.trim(), reason: error ?? tr("invalid", "ungültig") });
      return;
    }
    const base = slug(draft.id) || skill.id || "skill";
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
    taken.add(id);
    let out: Skill = { ...skill, id };
    if (fromFile) {
      out = { ...out, requires_confirmation: true, quiet: false };
      if (out.action_type !== "open_url") {
        out.enabled = false;
        switchedOff++;
      }
    }
    add.push(out);
  });
  return { name, add, skipped, switchedOff };
}

/** A shipped skill counts as added when the user has it: same name and the
 *  same action, whatever its id (a taken id gets a new one). */
function hasSkill(existing: Skill[], s: Skill): boolean {
  return existing.some(
    (e) => e.name.toLowerCase() === s.name.toLowerCase() && e.action_type === s.action_type && e.target === s.target,
  );
}

/** Every skill of a shipped pack is there already. */
export function packAdded(pack: SkillPack, existing: Skill[]): boolean {
  return pack.skills.every((s) => hasSkill(existing, s));
}

/** A shipped pack: the skills not added yet. One whose name or alias the
 *  user already uses is skipped, with the reason; one whose id is taken by
 *  another skill gets a new id. */
export function planBuiltinPack(pack: SkillPack, existing: Skill[], tr: Tr = english): PackPlan {
  const missing = pack.skills.filter((s) => !hasSkill(existing, s));
  return plan(missing, existing, false, tr(pack.name, pack.de.name), tr);
}

/** The text of a skill pack file holding `skills`. */
export function packFileText(skills: Skill[], name = "My JarvOS skills"): string {
  return JSON.stringify({ format: PACK_FORMAT, version: PACK_VERSION, name, skills }, null, 2);
}

/** A pack file's text → what importing it would add, or why it can't. */
export function planPackFile(text: string, existing: Skill[], tr: Tr = english): PackPlan | { error: string } {
  const notAPack = { error: tr("That file isn't a JarvOS skill pack.", "Diese Datei ist kein JarvOS-Skill-Paket.") };
  if (text.length > MAX_PACK_CHARS) {
    return { error: tr("That file is too big for a skill pack.", "Diese Datei ist zu gross für ein Skill-Paket.") };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return notAPack;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return notAPack;
  const obj = raw as Record<string, unknown>;
  if (obj.format !== PACK_FORMAT) return notAPack;
  if (typeof obj.version === "number" && obj.version > PACK_VERSION) {
    return {
      error: tr(
        "This skill pack was made by a newer JarvOS. Update JarvOS, then import it again.",
        "Dieses Skill-Paket stammt von einem neueren JarvOS. Aktualisiere JarvOS und importiere es dann noch einmal.",
      ),
    };
  }
  if (obj.version !== PACK_VERSION) {
    return { error: tr("This skill pack has no valid format version.", "Dieses Skill-Paket hat keine gültige Formatversion.") };
  }
  if (!Array.isArray(obj.skills) || obj.skills.length === 0) {
    return { error: tr("This skill pack has no skills.", "Dieses Skill-Paket enthält keine Skills.") };
  }
  if (obj.skills.length > MAX_PACK_SKILLS) {
    return {
      error: tr(
        `A skill pack holds at most ${MAX_PACK_SKILLS} skills.`,
        `Ein Skill-Paket enthält höchstens ${MAX_PACK_SKILLS} Skills.`,
      ),
    };
  }
  const name =
    typeof obj.name === "string" && obj.name.trim() ? obj.name.trim().slice(0, 60) : tr("Skill pack", "Skill-Paket");
  return plan(obj.skills, existing, true, name, tr);
}
