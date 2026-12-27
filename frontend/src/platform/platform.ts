// Thin runtime adapter between the shared React tree and the shell it runs in
// (Tauri desktop vs. plain browser preview). Platform differences stay behind
// this module so the UI never branches on the shell (docs/ARCHITECTURE.md).

import type { ActionType, ClaudeVia, Config, ConnectorCall, DispatchResult, NotesFound, Skill } from "../types";
import { DEFAULT_CONFIG } from "../types";
import { english, type Tr, tr } from "../i18n/ui";
import type { Update } from "@tauri-apps/plugin-updater";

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

/** Ready-made web skills: work on every OS, offered in Settings -> Skills to
 *  installs that predate them. Spoken words are percent-encoded into the URL
 *  (llm/intent.ts fillTemplate); {clipboard} is read only when that skill runs. */
export const READY_MADE_SKILLS: Skill[] = [
  {
    id: "web-search",
    name: "Web search",
    description: "Search the web for something", // i18n-ignore: skill data
    aliases: ["search", "look up"],
    action_type: "open_url",
    target: "https://duckduckgo.com/?q={query}",
    parameters: [{ name: "query", type: "string", required: true }],
    requires_confirmation: false,
    quiet: false,
    enabled: true,
  },
  {
    id: "map",
    name: "Map",
    description: "Show a place, address or city on a map", // i18n-ignore: skill data
    aliases: ["maps", "show on map"],
    action_type: "open_url",
    target: "https://www.google.com/maps/search/?api=1&query={place}",
    parameters: [{ name: "place", type: "string", required: true }],
    requires_confirmation: false,
    quiet: false,
    enabled: true,
  },
  {
    id: "youtube",
    name: "YouTube",
    description: "Search YouTube for videos", // i18n-ignore: skill data
    aliases: ["videos"],
    action_type: "open_url",
    target: "https://www.youtube.com/results?search_query={query}",
    parameters: [{ name: "query", type: "string", required: true }],
    requires_confirmation: false,
    quiet: false,
    enabled: true,
  },
  {
    id: "search-clipboard",
    name: "Search clipboard",
    description: "Search the web for the text that is on the clipboard", // i18n-ignore: skill data
    aliases: ["look up clipboard"],
    action_type: "open_url",
    target: "https://duckduckgo.com/?q={clipboard}",
    parameters: [],
    requires_confirmation: false,
    quiet: false,
    enabled: true,
  },
];

/** Registry seeded on first run — real, working Windows targets, not mocks. */
export const DEFAULT_SKILLS: Skill[] = [
  {
    id: "notepad",
    name: "Notepad",
    description: "Open Notepad for quick text notes", // i18n-ignore: skill data
    aliases: ["notes", "text editor"],
    action_type: "launch_app",
    target: "notepad",
    parameters: [],
    requires_confirmation: false,
    quiet: false,
    enabled: true,
  },
  {
    id: "calculator",
    name: "Calculator",
    description: "Open the Windows calculator", // i18n-ignore: skill data
    aliases: ["calc"],
    action_type: "launch_app",
    target: "calc",
    parameters: [],
    requires_confirmation: false,
    quiet: false,
    enabled: true,
  },
  {
    id: "file-explorer",
    name: "File Explorer",
    description: "Open the file explorer to browse files and folders", // i18n-ignore: skill data
    aliases: ["explorer", "files", "my files"],
    action_type: "launch_app",
    target: "explorer",
    parameters: [],
    requires_confirmation: false,
    quiet: false,
    enabled: true,
  },
  ...READY_MADE_SKILLS,
];

export function normalizeConfig(raw: unknown): Config {
  if (typeof raw !== "object" || raw === null) return { ...DEFAULT_CONFIG };
  const config = { ...DEFAULT_CONFIG, ...(raw as Partial<Config>) };
  // A hand-edited file or a backup with an unknown value must not switch
  // Claude on: anything but the known modes reads as off.
  if (!["off", "fallback", "always"].includes(config.claude_mode)) config.claude_mode = "off";
  if (config.claude_via !== "claude_code") config.claude_via = "api_key";
  config.dev_options = config.dev_options === true;
  config.connector_name = typeof config.connector_name === "string" ? config.connector_name.slice(0, 40) : "";
  config.notes_search = config.notes_search === true;
  return config;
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

/** Skills saved before a field existed get its default (quiet: off). */
export function normalizeSkill(raw: Skill): Skill {
  return { ...raw, quiet: raw.quiet === true };
}

export async function loadSkills(): Promise<Skill[]> {
  if (isTauri()) {
    const skills = await invoke<Skill[] | null>("get_skills");
    if (skills === null) {
      await saveSkills(DEFAULT_SKILLS);
      return [...DEFAULT_SKILLS];
    }
    return skills.map(normalizeSkill);
  }
  try {
    const raw = window.localStorage.getItem(LS_SKILLS);
    if (!raw) {
      window.localStorage.setItem(LS_SKILLS, JSON.stringify(DEFAULT_SKILLS));
      return [...DEFAULT_SKILLS];
    }
    return (JSON.parse(raw) as Skill[]).map(normalizeSkill);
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
  skillId?: string,
): Promise<DispatchResult> {
  if (isTauri()) {
    try {
      await invoke("dispatch_action", { actionType, target, skillId });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  }
  // Browser preview: open_url is genuinely possible; OS actions are not.
  if (actionType === "open_url") {
    const w = window.open(target, "_blank", "noopener");
    return w ? { ok: true } : { ok: false, error: tr("The browser blocked the popup.", "Der Browser hat das Fenster blockiert.") };
  }
  return {
    ok: false,
    error: tr(
      "This action needs the JarvOS desktop app — the web preview can only open URLs.",
      "Dafür braucht es die JarvOS-Desktop-App – die Web-Vorschau kann nur Adressen öffnen.",
    ),
  };
}

// ---------- local LLM proxy (Ollama over localhost) ----------

/** Upper limits for one request to the local model, the same as in the shell
 *  (src-tauri/src/main.rs), which applies them itself in the desktop app. The
 *  chat limit leaves room for a cold model load on a slow machine. */
export const OLLAMA_CHAT_TIMEOUT_MS = 300_000;
export const OLLAMA_TAGS_TIMEOUT_MS = 10_000;

/** Browser preview: asks Ollama directly and gives up after `timeoutMs`,
 *  reading the answer included. */
async function fetchOllama(path: string, timeoutMs: number, init?: RequestInit): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // Without the word "Ollama": useJarvos turns that into "is Ollama running?".
  const tooLong = () => new Error(tr("The local model took too long to answer.", "Das lokale Modell hat zu lange für die Antwort gebraucht."));
  try {
    const res = await fetch(`${OLLAMA_BASE_URL}${path}`, { ...init, signal: controller.signal });
    if (!res.ok) throw new Error(tr(`Ollama responded ${res.status}`, `Ollama hat mit ${res.status} geantwortet`));
    return (await res.json()) as unknown;
  } catch (e) {
    throw controller.signal.aborted ? tooLong() : e;
  } finally {
    clearTimeout(timer);
  }
}

export async function ollamaChat(body: unknown): Promise<unknown> {
  if (isTauri()) {
    return invoke<unknown>("ollama_post", {
      baseUrl: OLLAMA_BASE_URL,
      path: "/api/chat",
      body: JSON.stringify(body),
    }).then((raw) => JSON.parse(raw as string) as unknown);
  }
  return fetchOllama("/api/chat", OLLAMA_CHAT_TIMEOUT_MS, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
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
    data = await fetchOllama("/api/tags", OLLAMA_TAGS_TIMEOUT_MS);
  }
  const models = (data as { models?: { name?: string }[] }).models ?? [];
  return models.map((m) => m.name ?? "").filter((n) => n.length > 0);
}

/** Where to get Ollama, for the first-run guide and Settings → Model. */
export const OLLAMA_DOWNLOAD_URL = "https://ollama.com/download";

/** The model the first-run guide offers to download: small enough for most
 *  computers, good enough for commands in English and German. */
export const RECOMMENDED_MODEL = { name: "llama3.2", label: "Llama 3.2", /* i18n-ignore: model name */ size: "about 2 GB", sizeDe: "etwa 2 GB" } as const;

export interface PullProgress {
  status: string;
  completed: number;
  total: number;
}

/** Downloads `model` into the local Ollama (src-tauri/src/pull.rs); `onProgress`
 *  gets Ollama's status lines while it runs. Resolves when the model is ready. */
export async function ollamaPull(model: string, onProgress: (p: PullProgress) => void): Promise<void> {
  if (!isTauri()) throw new Error(tr(`Run "ollama pull ${model}" in a terminal, then check again.`, `Führe „ollama pull ${model}“ in einem Terminal aus und prüfe dann nochmals.`));
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<PullProgress>("jarvos://ollama-pull", (e) => onProgress(e.payload));
  try {
    await invoke("ollama_pull", { baseUrl: OLLAMA_BASE_URL, model });
  } finally {
    unlisten();
  }
}

/** "Downloading Llama 3.2: 37% (0.7 of 2.0 GB)" from Ollama's progress lines. */
export function pullProgressText(label: string, p: PullProgress | null, tr: Tr = english): string {
  if (!p) return tr(`Starting the download of ${label}…`, `Der Download von ${label} startet…`);
  if (p.total > 0 && p.completed > 0) {
    const gb = (n: number) => (n / 1e9).toFixed(1);
    const pct = Math.min(100, Math.floor((p.completed / p.total) * 100));
    return tr(
      `Downloading ${label}: ${pct}% (${gb(p.completed)} of ${gb(p.total)} GB)`,
      `${label} wird geladen: ${pct} % (${gb(p.completed)} von ${gb(p.total)} GB)`,
    );
  }
  if (p.status.startsWith("verifying")) return tr(`Checking ${label}…`, `${label} wird geprüft…`);
  if (p.status.startsWith("writing") || p.status.startsWith("removing")) {
    return tr(`Finishing ${label}…`, `${label} wird fertig eingerichtet…`);
  }
  return tr(`Downloading ${label}…`, `${label} wird geladen…`);
}

/** The tray menu and the shell's own messages follow the language of JarvOS's
 *  windows (i18n/ui.ts). */
export async function setTrayLanguage(lang: "en" | "de"): Promise<void> {
  if (!isTauri()) return;
  await invoke("set_tray_language", { lang });
}

// ---------- overlay / window control ----------

export async function hideOverlay(): Promise<void> {
  if (isTauri()) await invoke("hide_overlay");
}

/** Native tray toast for a hands-free failure (spec: overlay hidden + os_notifications on).
 *  Visibility/toggle checks happen Rust-side (single source of truth on window state). */
export async function notifyFailure(message: string, evenIfVisible = false): Promise<void> {
  if (isTauri()) await invoke("notify_failure", { message, evenIfVisible });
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

/** Binds the "rewrite selected text" hotkey; an empty string turns it off.
 *  Rejects with the reason if the combination can't be registered. */
export async function applyRewriteHotkey(hotkey: string): Promise<void> {
  if (isTauri()) await invoke("register_rewrite_hotkey", { hotkey });
}

// ---------- SignalForge inbox ("remember ...", "remind me ...") ----------
//
// The API key is write-only from here: Rust stores it in its own owner-only
// file and answers only "is one set". It is not part of Config, so it never
// lands in settings backups or in this window's state.

const notDesktop = () =>
  tr("Saving to SignalForge needs the JarvOS desktop app.", "Zum Speichern in SignalForge braucht es die JarvOS-Desktop-App.");

export async function inboxHasKey(): Promise<boolean> {
  return isTauri() ? invoke<boolean>("inbox_status") : false;
}

export async function inboxSetKey(key: string): Promise<void> {
  if (!isTauri()) throw new Error(notDesktop());
  await invoke("inbox_set_key", { key });
}

export async function inboxClearKey(): Promise<void> {
  if (isTauri()) await invoke("inbox_clear_key");
}

// ---------- Claude (opt-in reasoning core, llm/claude.ts) ----------
//
// Same write-only key as the inbox: Rust keeps the Anthropic key in its own
// owner-only file and only answers whether one is set.

const claudeNotDesktop = () => tr("Claude needs the JarvOS desktop app.", "Für Claude braucht es die JarvOS-Desktop-App.");

export interface ClaudeStatus {
  key_set: boolean;
  /** The owner code was entered (developer options). */
  owner: boolean;
}

export interface ClaudeMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ClaudeIntentRequest {
  system: string;
  context: string;
  messages: ClaudeMessage[];
  schema: object;
  via: ClaudeVia;
}

export async function claudeStatus(): Promise<ClaudeStatus> {
  return isTauri() ? invoke<ClaudeStatus>("claude_status") : { key_set: false, owner: false };
}

export async function claudeSetKey(key: string): Promise<void> {
  if (!isTauri()) throw new Error(claudeNotDesktop());
  await invoke("claude_set_key", { key });
}

export async function claudeClearKey(): Promise<void> {
  if (isTauri()) await invoke("claude_clear_key");
}

export async function ownerUnlock(code: string): Promise<void> {
  if (!isTauri()) throw new Error(claudeNotDesktop());
  await invoke("owner_unlock", { code });
}

export async function ownerLock(): Promise<void> {
  if (isTauri()) await invoke("owner_lock");
}

/** One structured answer from Claude, as JSON text. Rejects with a sentence
 *  the user can act on (no key, key rejected, offline, ...). */
export async function claudeIntent(request: ClaudeIntentRequest): Promise<string> {
  if (!isTauri()) throw new Error(claudeNotDesktop());
  return invoke<string>("claude_intent", { request });
}

// ---------- custom connection (developer options, src-tauri/src/connector.rs) ----------
//
// Address and key are saved together in Rust; the key only goes to that
// address and never comes back to the webview.

export interface ConnectorStatus {
  /** The saved address, or null when no connection is set up. */
  base: string | null;
}

export interface ConnectorReply {
  speech: string;
  /** In the service's order. `id` is null for an entry JarvOS won't decide by
   *  voice (an id or title it can't use); it still keeps its number. */
  items: { id: string | null; title: string }[];
}

export async function connectorStatus(): Promise<ConnectorStatus> {
  return isTauri() ? invoke<ConnectorStatus>("connector_status") : { base: null };
}

export async function connectorSet(base: string, key: string): Promise<void> {
  if (!isTauri()) throw new Error(tr("The custom connection needs the JarvOS desktop app.", "Für die eigene Verbindung braucht es die JarvOS-Desktop-App."));
  await invoke("connector_set", { base, key });
}

export async function connectorClear(): Promise<void> {
  if (isTauri()) await invoke("connector_clear");
}

/** Rejects with a sentence the user can act on. */
export async function connectorCall(request: {
  action: ConnectorCall["action"];
  lang: string;
  text?: string;
  id?: string;
  decision?: ConnectorCall["decision"];
}): Promise<ConnectorReply> {
  if (!isTauri()) throw new Error(tr("The custom connection needs the JarvOS desktop app.", "Für die eigene Verbindung braucht es die JarvOS-Desktop-App."));
  return invoke<ConnectorReply>("connector_call", { request });
}

/** Text on the clipboard, for the {clipboard} placeholder. Read only when a
 *  skill that uses it runs; never sent to the model. */
export async function readClipboardText(): Promise<string> {
  if (isTauri()) return invoke<string>("read_clipboard_text");
  return navigator.clipboard.readText();
}

/** "What do my notes say about ...": the best matches in the user's
 *  SignalForge notes (at most three). Rejects with a sentence. */
export async function searchNotes(query: string): Promise<NotesFound> {
  if (!isTauri()) throw new Error(tr("Searching your notes needs the JarvOS desktop app.", "Zum Durchsuchen deiner Notizen braucht es die JarvOS-Desktop-App."));
  return invoke<NotesFound>("inbox_search", { query });
}

/** Saves `text` as a note in the user's SignalForge inbox. */
export async function saveInboxNote(text: string): Promise<DispatchResult> {
  if (!isTauri()) return { ok: false, error: notDesktop() };
  try {
    await invoke("inbox_add", { text });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** Settings → Permissions "Clear log" — wipes the local audit log and its rotated backups. */
export async function clearAuditLog(): Promise<void> {
  if (isTauri()) await invoke("clear_audit_log");
}

// ---------- Microsoft Store copy (src-tauri/src/store.rs) ----------

/** True in the Microsoft Store copy: the Store installs its updates, so
 *  Settings shows that instead of the update check. */
export async function isStorePackage(): Promise<boolean> {
  return isTauri() ? invoke<boolean>("store_package") : false;
}

// ---------- start at sign-in (Windows; src-tauri/src/autostart.rs) ----------

/** Whether JarvOS starts when the user signs in to Windows; `null` where it
 *  isn't offered (the browser preview, macOS and Linux). Windows' own start-up
 *  list is the only record, so Task Manager changes show here too. */
export async function autostartStatus(): Promise<boolean | null> {
  return isTauri() ? invoke<boolean | null>("autostart_status") : null;
}

/** Switches starting at sign-in on or off; resolves to the state Windows now
 *  reports. */
export async function setAutostart(enabled: boolean): Promise<boolean> {
  if (!isTauri()) throw new Error(tr("Starting at sign-in needs the JarvOS desktop app on Windows.", "Für den Start beim Anmelden braucht es die JarvOS-Desktop-App unter Windows."));
  return invoke<boolean>("autostart_set", { enabled });
}

// ---------- file logging (opt-in, local file only, warn+) ----------

/** Settings → Logging toggle. Flips the live logger on/off immediately —
 *  call alongside persisting `Config.log_to_file` so the change takes effect
 *  without restarting the app. */
export async function setFileLogging(enabled: boolean): Promise<void> {
  if (isTauri()) await invoke("set_file_logging", { enabled });
}

/** Records `message` as an error-level line in the local log file, if
 *  Settings → Logging is on (no-op otherwise — gated Rust-side). */
export async function logToFile(message: string): Promise<void> {
  if (isTauri()) await invoke("log_frontend_error", { message });
}

/** Opens the OS file manager at the log folder. */
export async function revealLogFolder(): Promise<void> {
  if (isTauri()) await invoke("reveal_log_folder");
}

// ---------- settings backup export/import (native file dialog, desktop only) ----------

/** Opens a native "Save As" dialog and writes `text` there; no-ops (including
 *  on user cancel) outside the desktop app — callers fall back to a browser
 *  download instead. */
export async function exportBackupToFile(text: string, suggestedName: string): Promise<void> {
  if (!isTauri()) return;
  const { save } = await import("@tauri-apps/plugin-dialog");
  const { writeTextFile } = await import("@tauri-apps/plugin-fs");
  const path = await save({ defaultPath: suggestedName, filters: [{ name: "JSON", extensions: ["json"] }] });
  if (!path) return;
  await writeTextFile(path, text);
}

/** Opens a native "Open" dialog and returns the picked file's text, or null
 *  if cancelled or outside the desktop app. */
export async function importBackupFromFile(): Promise<string | null> {
  if (!isTauri()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const { readTextFile } = await import("@tauri-apps/plugin-fs");
  const selected = await open({ multiple: false, filters: [{ name: "JSON", extensions: ["json"] }] });
  if (!selected || Array.isArray(selected)) return null;
  return readTextFile(selected);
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

// ---------- app updates (tauri-plugin-updater + tauri-plugin-process) ----------

export interface PendingUpdate {
  version: string;
  currentVersion: string;
  notes?: string;
}

// Holds the live Update handle between checkForUpdate() and installUpdate()
// — it carries the download/install methods, so it can't be flattened into
// PendingUpdate's plain data without losing them.
let pendingUpdateHandle: Update | null = null;

/** Returns null on the web preview, when already current, or on a failed check. */
export async function checkForUpdate(): Promise<PendingUpdate | null> {
  if (!isTauri()) return null;
  const { check } = await import("@tauri-apps/plugin-updater");
  const update = await check();
  pendingUpdateHandle = update;
  if (!update?.available) return null;
  return { version: update.version, currentVersion: update.currentVersion, notes: update.body };
}

/** Downloads + installs the update found by checkForUpdate(), then relaunches the app. */
export async function installUpdate(): Promise<void> {
  if (!pendingUpdateHandle) throw new Error(tr("No update ready to install — check for updates first.", "Kein Update bereit – such zuerst nach Updates."));
  await pendingUpdateHandle.downloadAndInstall();
  const { relaunch } = await import("@tauri-apps/plugin-process");
  await relaunch();
}

/** Fires when the Rust-side background check (on launch) finds an update —
 *  the callback should re-run checkForUpdate() to populate the installable
 *  handle, since the Update object itself can't cross the event boundary. */
export async function onUpdateAvailable(cb: () => void): Promise<() => void> {
  if (!isTauri()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen("jarvos://update-available", cb);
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
