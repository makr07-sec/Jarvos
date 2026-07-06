// Thin runtime adapter between the shared React tree and the shell it runs in
// (Tauri desktop vs. plain browser preview). Platform differences stay behind
// this module so the UI never branches on the shell (docs/ARCHITECTURE.md).

import type { ActionType, Config, DispatchResult, Skill } from "../types";
import { DEFAULT_CONFIG } from "../types";

export const OLLAMA_BASE_URL: string =
  (import.meta.env.VITE_OLLAMA_BASE_URL as string | undefined) ?? "http://127.0.0.1:11434";

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

// ---------- window identity / routing ----------

export async function getWindowLabel(): Promise<string> {
  if (!isTauri()) {
    return window.location.hash.includes("settings") ? "settings" : "main";
  }
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  return getCurrentWindow().label;
}

// ---------- config + skills persistence ----------

const LS_CONFIG = "jarvos.config";
const LS_SKILLS = "jarvos.skills";

/** Registry seeded on first run — real, working Windows targets, not mocks. */
export const DEFAULT_SKILLS: Skill[] = [
  {
    id: "notepad",
    name: "Notepad",
    description: "Open Notepad for quick text notes",
    aliases: ["notes", "text editor"],
    action_type: "launch_app",
    target: "notepad",
    parameters: [],
    requires_confirmation: false,
    enabled: true,
  },
  {
    id: "calculator",
    name: "Calculator",
    description: "Open the Windows calculator",
    aliases: ["calc"],
    action_type: "launch_app",
    target: "calc",
    parameters: [],
    requires_confirmation: false,
    enabled: true,
  },
  {
    id: "file-explorer",
    name: "File Explorer",
    description: "Open the file explorer to browse files and folders",
    aliases: ["explorer", "files", "my files"],
    action_type: "launch_app",
    target: "explorer",
    parameters: [],
    requires_confirmation: false,
    enabled: true,
  },
];

function normalizeConfig(raw: unknown): Config {
  if (typeof raw !== "object" || raw === null) return { ...DEFAULT_CONFIG };
  return { ...DEFAULT_CONFIG, ...(raw as Partial<Config>) };
}

export async function loadConfig(): Promise<Config> {
  if (isTauri()) {
    return normalizeConfig(await invoke<unknown>("get_config"));
  }
  try {
    const raw = window.localStorage.getItem(LS_CONFIG);
    return raw ? normalizeConfig(JSON.parse(raw)) : { ...DEFAULT_CONFIG };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export async function saveConfig(config: Config): Promise<void> {
  if (isTauri()) {
    await invoke("set_config", { config });
    return;
  }
  window.localStorage.setItem(LS_CONFIG, JSON.stringify(config));
}

export async function loadSkills(): Promise<Skill[]> {
  if (isTauri()) {
    const skills = await invoke<Skill[] | null>("get_skills");
    if (skills === null) {
      await saveSkills(DEFAULT_SKILLS);
      return [...DEFAULT_SKILLS];
    }
    return skills;
  }
  try {
    const raw = window.localStorage.getItem(LS_SKILLS);
    if (!raw) {
      window.localStorage.setItem(LS_SKILLS, JSON.stringify(DEFAULT_SKILLS));
      return [...DEFAULT_SKILLS];
    }
    return JSON.parse(raw) as Skill[];
  } catch {
    return [...DEFAULT_SKILLS];
  }
}

export async function saveSkills(skills: Skill[]): Promise<void> {
  if (isTauri()) {
    await invoke("set_skills", { skills });
    return;
  }
  window.localStorage.setItem(LS_SKILLS, JSON.stringify(skills));
}

// ---------- action dispatch (OS-abstraction boundary) ----------

export async function dispatchAction(
  actionType: ActionType,
  target: string,
): Promise<DispatchResult> {
  if (isTauri()) {
    try {
      await invoke("dispatch_action", { actionType, target });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  }
  // Browser preview: open_url is genuinely possible; OS actions are not.
  if (actionType === "open_url") {
    const w = window.open(target, "_blank", "noopener");
    return w ? { ok: true } : { ok: false, error: "The browser blocked the popup." };
  }
  return {
    ok: false,
    error: "This action needs the JarvOS desktop app — the web preview can only open URLs.",
  };
}

// ---------- local LLM proxy (Ollama over localhost) ----------

export async function ollamaChat(body: unknown): Promise<unknown> {
  if (isTauri()) {
    return invoke<unknown>("ollama_post", {
      baseUrl: OLLAMA_BASE_URL,
      path: "/api/chat",
      body: JSON.stringify(body),
    }).then((raw) => JSON.parse(raw as string) as unknown);
  }
  const res = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Ollama responded ${res.status}`);
  return res.json() as Promise<unknown>;
}

export async function ollamaListModels(): Promise<string[]> {
  let data: unknown;
  if (isTauri()) {
    const raw = await invoke<string>("ollama_get", {
      baseUrl: OLLAMA_BASE_URL,
      path: "/api/tags",
    });
    data = JSON.parse(raw);
  } else {
    const res = await fetch(`${OLLAMA_BASE_URL}/api/tags`);
    if (!res.ok) throw new Error(`Ollama responded ${res.status}`);
    data = await res.json();
  }
  const models = (data as { models?: { name?: string }[] }).models ?? [];
  return models.map((m) => m.name ?? "").filter((n) => n.length > 0);
}

// ---------- overlay / window control ----------

export async function hideOverlay(): Promise<void> {
  if (isTauri()) await invoke("hide_overlay");
}

export async function openSettingsWindow(): Promise<void> {
  if (isTauri()) {
    await invoke("open_settings");
  } else {
    window.location.hash = "#/settings";
    window.location.reload();
  }
}

export async function applyHotkey(hotkey: string): Promise<void> {
  if (isTauri()) await invoke("register_hotkey", { hotkey });
}

// ---------- settings-changed broadcast (settings window → overlay) ----------

export async function notifySettingsChanged(): Promise<void> {
  if (isTauri()) {
    const { emit } = await import("@tauri-apps/api/event");
    await emit("jarvos://settings-changed");
    return;
  }
  // Browser preview: localStorage writes already fire "storage" in the other tab.
  window.localStorage.setItem("jarvos.settings-ping", String(Date.now()));
}

export async function onSettingsChanged(cb: () => void): Promise<() => void> {
  if (isTauri()) {
    const { listen } = await import("@tauri-apps/api/event");
    return listen("jarvos://settings-changed", cb);
  }
  const handler = (e: StorageEvent) => {
    if (e.key?.startsWith("jarvos.")) cb();
  };
  window.addEventListener("storage", handler);
  return () => window.removeEventListener("storage", handler);
}

// ---------- shell events (hotkey / tray summon) ----------

export type HotkeyPhase = "pressed" | "released";

export async function onShellEvent(
  handlers: { onHotkey?: (phase: HotkeyPhase) => void; onSummon?: () => void },
): Promise<() => void> {
  if (!isTauri()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  const unsubs = await Promise.all([
    listen<string>("jarvos://hotkey", (e) => handlers.onHotkey?.(e.payload as HotkeyPhase)),
    listen("jarvos://summon", () => handlers.onSummon?.()),
  ]);
  return () => unsubs.forEach((u) => u());
}
