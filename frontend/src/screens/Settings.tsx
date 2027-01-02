// Settings — deliberately a conventional, clean functional window (spec §6.5:
// "the orb is the product; do not invest design effort here").

import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type {
  AllowlistMode,
  ActionType,
  ClaudeMode,
  ClaudeVia,
  Config,
  ReducedMotionOverride,
  ScriptPolicy,
  Skill,
} from "../types";
import { DEFAULT_CONFIG } from "../types";
import {
  applyHotkey,
  applyRewriteHotkey,
  checkForUpdate,
  claudeClearKey,
  claudeSetKey,
  claudeStatus,
  type ClaudeStatus,
  clearAuditLog,
  connectorClear,
  connectorSet,
  type ConnectorStatus,
  connectorStatus,
  DEFAULT_SKILLS,
  dispatchAction,
  exportBackupToFile,
  importBackupFromFile,
  inboxClearKey,
  inboxHasKey,
  inboxSetKey,
  installUpdate,
  isTauri,
  loadConfig,
  loadSkills,
  normalizeConfig,
  notifySettingsChanged,
  OLLAMA_BASE_URL,
  ollamaListModels,
  onUpdateAvailable,
  ownerLock,
  ownerUnlock,
  READY_MADE_SKILLS,
  revealLogFolder,
  saveConfig,
  saveSkills,
  setFileLogging,
  OLLAMA_DOWNLOAD_URL,
  ollamaPull,
  pullProgressText,
  type PullProgress,
  RECOMMENDED_MODEL,
  autostartStatus,
  isStorePackage,
  setAutostart,
} from "../platform/platform";
import { listAudioDevices, startMicMonitor } from "../audio/mic";
import OnboardingStepper from "./OnboardingStepper";
import { hasOfflineVoice, listVoices, speak, ttsAvailable, ttsEngineKind, ttsEngineLabel, ttsEngineReady } from "../audio/tts";
import {
  checkWakeWordPhrase,
  startWakeWordListener,
  wakeWordAvailable,
  type WakeWordPhraseStatus,
} from "../audio/wakeword";
import { sttEngine, sttEngineLabel, sttEngineReady } from "../audio/stt";
import { version as APP_VERSION } from "../../package.json";
import { translator, uiLang, type Tr, english, setUiLang } from "../i18n/ui";
import { voiceText } from "../i18n/voice";
import type { DocId } from "../docs/docs";
import { type Autonomy, emptyDraft, type SkillDraft, skillToDraft, toDraft, validateDraft } from "../skills/draft";
import {
  actionLabel,
  BUILTIN_PACKS,
  MAX_PACK_CHARS,
  packAdded,
  packFileText,
  type PackPlan,
  planBuiltinPack,
  planPackFile,
  type SkillPack,
} from "../skills/packs";

// The docs are only loaded when one is opened.
const DocViewer = lazy(() => import("../docs/DocViewer"));

// Issues go to the public downloads repository; the EULA is a page of the website.
const ISSUES_URL = "https://github.com/makr07-sec/jarvos-downloads/issues";
const EULA_URL = "https://www.jarvos.app/eula";
/** A third-party website: only ever opened in the browser, on a click. */
const WORLDMONITOR_URL = "https://www.worldmonitor.app/";
/** Taps on the version in About that turn the developer options on. */
const DEV_OPTION_TAPS = 7;

function osLabel(): string {
  if (typeof navigator === "undefined") return "unknown";
  const uaData = (navigator as unknown as { userAgentData?: { platform?: string } }).userAgentData;
  return uaData?.platform || navigator.platform || navigator.userAgent || "unknown";
}

function buildDiagnostics(cfg: Config, wakeSupport: WakeWordPhraseStatus | null): string {
  const wakeLine = !wakeWordAvailable()
    ? "Wake word engine: unavailable"
    : !wakeSupport?.supported
      ? `Wake word engine: available, but phrase "${cfg.wake_word}" isn't supported`
      : !wakeSupport.modelInstalled
        ? `Wake word engine: available, model for "${cfg.wake_word}" not installed`
        : `Wake word engine: available ("${cfg.wake_word}")`;
  return [
    `JarvOS v${APP_VERSION}`,
    `OS: ${osLabel()}`,
    `Runtime: ${isTauri() ? "Tauri desktop" : "browser preview"}`,
    `Model: ${cfg.model_id || "(none selected)"}`,
    `STT engine: ${sttEngineLabel(english)}`,
    `TTS engine: ${ttsEngineLabel(english)}`,
    wakeLine,
  ].join("\n");
}
function kindLabel(action: ActionType, tr: Tr): string {
  if (action === "launch_app") return tr("launch app", "App starten");
  if (action === "open_url") return tr("open url", "Adresse öffnen");
  return tr("run script", "Skript ausführen");
}

function languages(tr: Tr) {
  return [
    { id: "en", label: "English" }, // i18n-ignore: a language names itself
    { id: "de", label: "Deutsch" }, // i18n-ignore
    { id: "auto", label: tr("English + Deutsch (detected for each command)", "English + Deutsch (für jeden Befehl erkannt)") },
    { id: "fr", label: tr("Français (speech only, replies in English)", "Français (nur Spracheingabe, Antworten auf Englisch)") },
    { id: "it", label: tr("Italiano (speech only, replies in English)", "Italiano (nur Spracheingabe, Antworten auf Englisch)") },
  ];
}

function hotkeyFromEvent(e: React.KeyboardEvent): string | null {
  const mods: string[] = [];
  if (e.ctrlKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  if (e.metaKey) mods.push("Super");
  const key = e.key;
  if (["Control", "Alt", "Shift", "Meta"].includes(key)) return null;
  if (mods.length === 0) return null; // must include a modifier
  const norm = key.length === 1 ? key.toUpperCase() : key;
  return [...mods, norm].join("+");
}

interface Backup {
  config: Config;
  skills: Skill[];
}

const CONFIG_STRING_KEYS = [
  "wake_word",
  "hotkey",
  "mic_device_id",
  "output_device_id",
  "language",
  "model_id",
  "tts_voice",
] as const;
const CONFIG_BOOL_KEYS = [
  "wake_word_enabled",
  "push_to_talk",
  "tts_enabled",
  "onboarding_completed",
  "os_notifications",
  "audit_log_enabled",
  "log_to_file",
] as const;
const ALLOWLIST_MODES: AllowlistMode[] = ["strict", "prompt"];
const SCRIPT_POLICIES: ScriptPolicy[] = ["registered_only", "prompt", "off"];
const REDUCED_MOTION_MODES: ReducedMotionOverride[] = ["auto", "on", "off"];

/** Strict — a backup with an unknown shape is rejected outright rather than
 *  silently merged over defaults, so a corrupt/foreign file can't produce a
 *  half-valid config. */
function validateBackupConfig(raw: unknown, tr: Tr): Config | { error: string } {
  if (typeof raw !== "object" || raw === null) {
    return { error: tr("Backup is missing its config section.", "Dem Backup fehlen die Einstellungen (config).") };
  }
  const r = raw as Record<string, unknown>;
  const oneOf = (key: string, values: string[]) =>
    tr(`config.${key} must be one of ${values.join(", ")}.`, `config.${key} muss eins von ${values.join(", ")} sein.`);
  for (const key of CONFIG_STRING_KEYS) {
    if (typeof r[key] !== "string") return { error: tr(`config.${key} must be a string.`, `config.${key} muss ein Text sein.`) };
  }
  for (const key of CONFIG_BOOL_KEYS) {
    if (typeof r[key] !== "boolean") {
      return { error: tr(`config.${key} must be a boolean.`, `config.${key} muss true oder false sein.`) };
    }
  }
  if (!ALLOWLIST_MODES.includes(r.allowlist_mode as AllowlistMode)) {
    return { error: oneOf("allowlist_mode", ALLOWLIST_MODES) };
  }
  if (!SCRIPT_POLICIES.includes(r.script_policy as ScriptPolicy)) {
    return { error: oneOf("script_policy", SCRIPT_POLICIES) };
  }
  if (!REDUCED_MOTION_MODES.includes(r.reduced_motion_override as ReducedMotionOverride)) {
    return { error: oneOf("reduced_motion_override", REDUCED_MOTION_MODES) };
  }
  if (r.rewrite_hotkey !== undefined && typeof r.rewrite_hotkey !== "string") {
    return { error: tr("config.rewrite_hotkey must be a string.", "config.rewrite_hotkey muss ein Text sein.") };
  }
  // Backups from before the rewrite hotkey existed simply leave it off; an
  // unknown Claude setting reads as off (normalizeConfig).
  return normalizeConfig({ ...DEFAULT_CONFIG, ...r });
}

function parseBackup(raw: unknown, tr: Tr): Backup | { error: string } {
  if (typeof raw !== "object" || raw === null) {
    return { error: tr("That file isn't a JarvOS backup.", "Diese Datei ist kein JarvOS-Backup.") };
  }
  const obj = raw as Record<string, unknown>;
  const config = validateBackupConfig(obj.config, tr);
  if ("error" in config) return config;
  if (!Array.isArray(obj.skills)) {
    return { error: tr("Backup is missing its skills list.", "Dem Backup fehlt die Liste der Skills.") };
  }
  const skills: Skill[] = [];
  for (let i = 0; i < obj.skills.length; i++) {
    const draft = skillToDraft(obj.skills[i], i, tr);
    if ("error" in draft) return draft;
    const { skill, error } = validateDraft(draft, skills, tr);
    if (error || !skill) {
      return { error: tr(`Skill "${draft.name}": ${error ?? "invalid."}`, `Skill „${draft.name}“: ${error ?? "ungültig."}`) };
    }
    skills.push(skill);
  }
  return { config, skills };
}

/** Saves `text` as a file: the native "Save As" dialog in the desktop app,
 *  a download in the browser preview. */
async function saveJsonFile(text: string, filename: string): Promise<void> {
  if (isTauri()) {
    // Native "Save As" dialog — the file only exists where the user chose to put it.
    await exportBackupToFile(text, filename);
    return;
  }
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** "“Pack” adds 2 skills. They ask before they run; …" above a pack's list. */
function packPreviewText(plan: PackPlan, tr: Tr): string {
  const n = plan.add.length;
  const off = plan.switchedOff;
  const en =
    `“${plan.name}” adds ${n} ${n === 1 ? "skill" : "skills"}. They ask before they run` +
    (off > 0 ? `; ${off} that ${off === 1 ? "opens an app or runs a script arrives" : "open apps or run scripts arrive"} switched off` : "") +
    ".";
  const de =
    `„${plan.name}“ fügt ${n} ${n === 1 ? "Skill" : "Skills"} hinzu. Sie fragen, bevor sie laufen` +
    (off > 0
      ? `; ${off} ${off === 1 ? "Skill, der eine App öffnet oder ein Skript ausführt, kommt" : "Skills, die Apps öffnen oder Skripte ausführen, kommen"} ausgeschaltet an`
      : "") +
    ".";
  return tr(en, de);
}

/** "A (reason); B (reason)" for the skills a pack left out. */
function skippedText(plan: PackPlan): string {
  return plan.skipped
    .map((k) => {
      const reason = k.reason.replace(/\.$/, "");
      return k.name ? `${k.name} (${reason})` : reason;
    })
    .join("; ");
}

export default function Settings() {
  const [cfg, setCfg] = useState<Config>(DEFAULT_CONFIG);
  // This window's language follows Settings → Audio & Voice → Language (i18n/ui.ts).
  const lang = uiLang(cfg.language);
  const tr = translator(lang);
  setUiLang(lang);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [modelError, setModelError] = useState("");
  const [voices, setVoices] = useState<string[]>([]);
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([]);
  const [saved, setSaved] = useState(false);
  const [hotkeyError, setHotkeyError] = useState("");
  const [wakeError, setWakeError] = useState("");
  const [capturingHotkey, setCapturingHotkey] = useState(false);
  const [rewriteHotkeyError, setRewriteHotkeyError] = useState("");
  const [capturingRewrite, setCapturingRewrite] = useState(false);
  const [inboxKeySet, setInboxKeySet] = useState(false);
  const [inboxKeyInput, setInboxKeyInput] = useState("");
  const [inboxMessage, setInboxMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [claude, setClaude] = useState<ClaudeStatus>({ key_set: false, owner: false });
  const [claudeKeyInput, setClaudeKeyInput] = useState("");
  const [claudeMessage, setClaudeMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [versionTaps, setVersionTaps] = useState(0);
  const [ownerCodeInput, setOwnerCodeInput] = useState("");
  const [devMessage, setDevMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [connector, setConnector] = useState<ConnectorStatus>({ base: null });
  const [connectorDraft, setConnectorDraft] = useState({ name: "", base: "", key: "" });
  const [connectorMessage, setConnectorMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [micLevel, setMicLevel] = useState(-1);
  const [micError, setMicError] = useState("");
  const [wakeTest, setWakeTest] = useState("");
  const [wakeSupport, setWakeSupport] = useState<WakeWordPhraseStatus | null>(null);
  const [draft, setDraft] = useState<SkillDraft | null>(null);
  const [draftError, setDraftError] = useState("");
  const [issuesError, setIssuesError] = useState("");
  const [eulaError, setEulaError] = useState("");
  const [worldMonitorError, setWorldMonitorError] = useState("");
  const [updateStatus, setUpdateStatus] = useState<
    | { kind: "idle" }
    | { kind: "checking" }
    | { kind: "up-to-date" }
    | { kind: "available"; version: string; notes?: string }
    | { kind: "installing" }
    // message "" = no reason given: the text is picked when shown, in the language of then.
    | { kind: "error"; message: string; install?: boolean }
  >({ kind: "idle" });
  const [diagStatus, setDiagStatus] = useState("");
  const [ollamaStatus, setOllamaStatus] = useState<"checking" | "ok" | "unreachable">("checking");
  // One-click model download (first-run guide and Settings → Model).
  const [pull, setPull] = useState<{ busy: boolean; progress: PullProgress | null; error: string }>({
    busy: false,
    progress: null,
    error: "",
  });
  const [resetConfirming, setResetConfirming] = useState(false);
  const [resetStatus, setResetStatus] = useState("");
  const [auditLogStatus, setAuditLogStatus] = useState("");
  const [logFolderError, setLogFolderError] = useState("");
  // null: not offered here (browser preview, macOS, Linux), so the row is hidden.
  const [autostartOn, setAutostartOn] = useState<boolean | null>(null);
  // null until known: a Store copy must never show the self-update button.
  const [storeCopy, setStoreCopy] = useState<boolean | null>(null);
  // The update event handler is set up once, so it reads the answer from a ref.
  const storeCopyRef = useRef(false);
  const [autostartError, setAutostartError] = useState("");
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [importFile, setImportFile] = useState<Backup | null>(null);
  const [importError, setImportError] = useState("");
  // The plan shown, and the file it came from: confirming plans it again against the skills of then.
  const [packPlan, setPackPlan] = useState<{ plan: PackPlan; text: string } | null>(null);
  const [packMessage, setPackMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const packInputRef = useRef<HTMLInputElement>(null);
  const [importStatus, setImportStatus] = useState("");
  const [onboardingStep, setOnboardingStep] = useState(0);
  const [onboardingMicVerified, setOnboardingMicVerified] = useState(false);
  const [onboardingMicError, setOnboardingMicError] = useState("");
  // Bumped once the local-engine availability probe resolves, purely to
  // force a re-render of the diagnostics/About sections below, which read
  // sttEngine.available/kind fresh each render rather than as derived state.
  const [, setSttReadyTick] = useState(0);
  // Same purpose as setSttReadyTick, for the Piper TTS fallback probe.
  const [, setTtsReadyTick] = useState(0);
  const savedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const diagTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const resetTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const auditLogTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const importTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void loadConfig().then(setCfg);
    void loadSkills().then(setSkills);
    void inboxHasKey().then(setInboxKeySet);
    void claudeStatus().then(setClaude);
    void connectorStatus().then(setConnector);
    void autostartStatus().then(setAutostartOn, () => setAutostartOn(null));
    void isStorePackage().then(
      (store) => {
        storeCopyRef.current = store;
        setStoreCopy(store);
      },
      () => setStoreCopy(false),
    );
    void listAudioDevices().then((d) => {
      setInputs(d.inputs);
      setOutputs(d.outputs);
    });
    const loadVoiceNames = () => setVoices(listVoices().map((v) => v.name));
    loadVoiceNames();
    if (ttsAvailable()) window.speechSynthesis.onvoiceschanged = loadVoiceNames;
    refreshModels();
    void sttEngineReady.then(() => setSttReadyTick((n) => n + 1));
    void ttsEngineReady.then(() => setTtsReadyTick((n) => n + 1));
  }, []);

  useEffect(() => {
    let cancelled = false;
    void checkWakeWordPhrase(cfg.wake_word).then((status) => {
      if (!cancelled) setWakeSupport(status);
    });
    return () => {
      cancelled = true;
    };
  }, [cfg.wake_word]);

  // Rust's launch-time background check can't hand over an installable
  // Update handle through an event, so on "found one" just re-run the same
  // frontend check that the manual button uses — cheap, and it populates
  // updateStatus so the banner below appears without user action.
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    void onUpdateAvailable(() => void checkUpdates()).then((fn) => {
      cleanup = fn;
    });
    return () => cleanup?.();
  }, []);

  const refreshModels = () => {
    setModelError("");
    setOllamaStatus("checking");
    ollamaListModels()
      .then((m) => {
        setModels(m);
        setOllamaStatus("ok");
      })
      .catch(() => setOllamaStatus("unreachable"));
  };

  const getOllama = async () => {
    setModelError("");
    const res = await dispatchAction("open_url", OLLAMA_DOWNLOAD_URL);
    if (!res.ok) {
      const why = res.error ?? "";
      setModelError(
        tr(`Couldn't open ${OLLAMA_DOWNLOAD_URL}: ${why}`, `${OLLAMA_DOWNLOAD_URL} liess sich nicht öffnen: ${why}`).trim(),
      );
    }
  };

  const pullRecommendedModel = async () => {
    setPull({ busy: true, progress: null, error: "" });
    try {
      await ollamaPull(RECOMMENDED_MODEL.name, (p) => setPull((prev) => ({ ...prev, progress: p })));
      const m = await ollamaListModels();
      setModels(m);
      setOllamaStatus("ok");
      setModelError("");
      const pulled = m.find((n) => n === RECOMMENDED_MODEL.name || n.startsWith(`${RECOMMENDED_MODEL.name}:`));
      // The download takes minutes and settings may have changed meanwhile: build on the saved config.
      const latest = await loadConfig();
      if (pulled && !latest.model_id) await persist({ ...latest, model_id: pulled });
      setPull({ busy: false, progress: null, error: "" });
    } catch (e) {
      setPull({ busy: false, progress: null, error: e instanceof Error ? e.message : String(e) });
    }
  };

  const pullPercent =
    pull.progress && pull.progress.total > 0
      ? Math.min(100, Math.floor((pull.progress.completed / pull.progress.total) * 100))
      : null;

  const refreshDiagnostics = () => {
    refreshModels();
    void listAudioDevices().then((d) => {
      setInputs(d.inputs);
      setOutputs(d.outputs);
    });
  };

  const persist = useCallback(
    async (next: Config) => {
      setCfg(next);
      await saveConfig(next);
      await notifySettingsChanged();
      setSaved(true);
      clearTimeout(savedTimer.current);
      savedTimer.current = setTimeout(() => setSaved(false), 1500);
    },
    [],
  );

  const persistSkills = useCallback(async (next: Skill[]) => {
    setSkills(next);
    await saveSkills(next);
    await notifySettingsChanged();
  }, []);

  const set = <K extends keyof Config>(key: K, value: Config[K]) => {
    if (key === "wake_word" && String(value).trim().length > 0 && String(value).trim().length < 3) {
      setWakeError(tr("Wake word must be at least 3 characters.", "Das Weckwort braucht mindestens 3 Zeichen."));
      setCfg({ ...cfg, [key]: value });
      return;
    }
    setWakeError("");
    void persist({ ...cfg, [key]: value });
  };

  const onHotkeyCapture = (e: React.KeyboardEvent) => {
    e.preventDefault();
    if (e.key === "Escape") {
      setCapturingHotkey(false);
      return;
    }
    const combo = hotkeyFromEvent(e);
    if (!combo) return;
    setCapturingHotkey(false);
    setHotkeyError("");
    applyHotkey(combo)
      .then(() => void persist({ ...cfg, hotkey: combo }))
      .catch((err: unknown) => {
        // e.g. already bound by the system — reject, keep the old binding.
        setHotkeyError(tr(`Couldn't bind ${combo}: ${String(err)}`, `${combo} liess sich nicht belegen: ${String(err)}`));
      });
  };

  const bindRewriteHotkey = (combo: string) => {
    setRewriteHotkeyError("");
    applyRewriteHotkey(combo)
      .then(() => void persist({ ...cfg, rewrite_hotkey: combo }))
      .catch((err: unknown) => {
        setRewriteHotkeyError(
          tr(
            `Couldn't bind ${combo || "the rewrite hotkey"}: ${String(err)}`,
            `${combo || "Das Tastenkürzel zum Umschreiben"} liess sich nicht belegen: ${String(err)}`,
          ),
        );
      });
  };

  const onRewriteHotkeyCapture = (e: React.KeyboardEvent) => {
    e.preventDefault();
    if (e.key === "Escape") {
      setCapturingRewrite(false);
      return;
    }
    const combo = hotkeyFromEvent(e);
    if (!combo) return;
    setCapturingRewrite(false);
    bindRewriteHotkey(combo);
  };

  const saveInboxKey = async () => {
    setInboxMessage(null);
    try {
      await inboxSetKey(inboxKeyInput);
      setInboxKeyInput("");
      setInboxKeySet(true);
      setInboxMessage({ ok: true, text: tr("API key saved on this computer.", "API-Schlüssel auf diesem Computer gespeichert.") });
    } catch (e) {
      setInboxMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

  const removeInboxKey = async () => {
    setInboxMessage(null);
    try {
      await inboxClearKey();
      setInboxKeySet(false);
      setInboxMessage({ ok: true, text: tr("API key removed.", "API-Schlüssel entfernt.") });
    } catch (e) {
      setInboxMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

  const saveClaudeKey = async () => {
    setClaudeMessage(null);
    try {
      await claudeSetKey(claudeKeyInput);
      setClaudeKeyInput("");
      setClaude(await claudeStatus());
      setClaudeMessage({ ok: true, text: tr("API key saved on this computer.", "API-Schlüssel auf diesem Computer gespeichert.") });
    } catch (e) {
      setClaudeMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

  const removeClaudeKey = async () => {
    setClaudeMessage(null);
    try {
      await claudeClearKey();
      setClaude(await claudeStatus());
      setClaudeMessage({ ok: true, text: tr("API key removed.", "API-Schlüssel entfernt.") });
    } catch (e) {
      setClaudeMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

  /** Seven taps on the version turn the developer options on. */
  const tapVersion = () => {
    if (cfg.dev_options) return;
    const taps = versionTaps + 1;
    setVersionTaps(taps);
    if (taps >= DEV_OPTION_TAPS) {
      setVersionTaps(0);
      setDevMessage(null);
      void persist({ ...cfg, dev_options: true });
    }
  };

  const unlockOwner = async () => {
    setDevMessage(null);
    try {
      await ownerUnlock(ownerCodeInput);
      setOwnerCodeInput("");
      setClaude(await claudeStatus());
      setDevMessage({ ok: true, text: tr("Owner code accepted.", "Besitzercode angenommen.") });
    } catch (e) {
      setDevMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

  const lockOwner = async () => {
    setDevMessage(null);
    try {
      await ownerLock();
      setClaude(await claudeStatus());
      if (cfg.claude_via === "claude_code") await persist({ ...cfg, claude_via: "api_key" });
      setDevMessage({ ok: true, text: tr("Owner code removed from this computer.", "Besitzercode von diesem Computer entfernt.") });
    } catch (e) {
      setDevMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

  const saveConnector = async () => {
    setConnectorMessage(null);
    const name = connectorDraft.name.trim() || cfg.connector_name || tr("my service", "mein Dienst");
    try {
      await connectorSet(connectorDraft.base, connectorDraft.key);
      await persist({ ...cfg, connector_name: name.slice(0, 40) });
      setConnector(await connectorStatus());
      setConnectorDraft({ name: "", base: "", key: "" });
      setConnectorMessage({
        ok: true,
        text: tr(
          `Saved. Say "briefing" or "what's waiting for me" to try it.`,
          "Gespeichert. Sag zum Ausprobieren „Briefing“ oder „was gibt's Neues“.",
        ),
      });
    } catch (e) {
      setConnectorMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

  const removeConnector = async () => {
    setConnectorMessage(null);
    try {
      await connectorClear();
      await persist({ ...cfg, connector_name: "" });
      setConnector(await connectorStatus());
      setConnectorMessage({ ok: true, text: tr("Connection removed from this computer.", "Verbindung von diesem Computer entfernt.") });
    } catch (e) {
      setConnectorMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

  const hideDevOptions = async () => {
    setDevMessage(null);
    await persist({ ...cfg, dev_options: false, claude_via: "api_key" });
  };

  const testMic = async () => {
    setMicError("");
    try {
      const mon = await startMicMonitor(cfg.mic_device_id || undefined);
      const start = Date.now();
      const id = setInterval(() => {
        setMicLevel(mon.level);
        if (Date.now() - start > 3000) {
          clearInterval(id);
          mon.stop();
          setMicLevel(-1);
        }
      }, 50);
    } catch (e) {
      setMicError(e instanceof Error ? e.message : tr("Mic test failed.", "Der Mikrofontest ist fehlgeschlagen."));
    }
  };

  const testVoice = () => {
    speak(tr("Hello — this is JarvOS.", "Hallo – hier ist JarvOS."), cfg.tts_voice, voiceText(lang).locale);
  };

  const testWakeWord = () => {
    if (!wakeWordAvailable() || !wakeSupport?.supported || !wakeSupport.modelInstalled) return;
    setWakeTest(tr("listening… say the wake word", "ich höre zu… sag das Weckwort"));
    const listener = startWakeWordListener(cfg.wake_word, cfg.language, () => {
      setWakeTest(tr("✓ heard it", "✓ gehört"));
      setTimeout(() => setWakeTest(""), 2000);
    });
    setTimeout(() => {
      listener.stop();
      setWakeTest((prev) => (prev.startsWith("✓") ? prev : ""));
    }, 6000);
  };

  const saveDraft = () => {
    if (!draft) return;
    const others = skills.filter((s) => s.id !== draft.id);
    const { skill, error } = validateDraft(draft, others, tr);
    if (error || !skill) {
      setDraftError(error ?? tr("Invalid skill.", "Ungültiger Skill."));
      return;
    }
    setDraftError("");
    const next = draft.id
      ? skills.map((s) => (s.id === draft.id ? skill : s))
      : [...skills, skill];
    void persistSkills(next);
    setDraft(null);
  };

  // Offered only to installs that predate the ready-made skills (none of them
  // present), so removing one on purpose doesn't bring a nagging button back.
  // A name or alias the user already uses wins.
  const hasReadyMade = skills.some((s) => READY_MADE_SKILLS.some((r) => r.id === s.id));
  const missingReadyMade = hasReadyMade
    ? []
    : READY_MADE_SKILLS.filter((r) => !validateDraft(toDraft(r), skills).error);
  const addReadyMade = () => {
    const next = [...skills];
    for (const r of missingReadyMade) {
      const { skill } = validateDraft(toDraft(r), next);
      if (skill) next.push(skill);
    }
    void persistSkills(next);
  };

  // ---------- skill packs (skills/packs.ts) ----------

  const addPlanned = async (plan: PackPlan, from: string) => {
    const count = plan.add.length;
    const added = count
      ? tr(
          `Added ${count} ${count === 1 ? "skill" : "skills"} from ${from}.`,
          `${count} ${count === 1 ? "Skill" : "Skills"} aus ${from} hinzugefügt.`,
        )
      : tr(`Nothing added from ${from}.`, `Aus ${from} wurde nichts hinzugefügt.`);
    const left = plan.skipped.length ? ` ${tr("Left out:", "Weggelassen:")} ${skippedText(plan)}.` : "";
    try {
      if (count) await persistSkills([...skills, ...plan.add]);
      setPackMessage({ ok: true, text: added + left });
    } catch (e) {
      setPackMessage({
        ok: false,
        text: tr(`Couldn't save the skills: ${String(e)}`, `Die Skills liessen sich nicht speichern: ${String(e)}`),
      });
    }
  };

  const addBuiltinPack = (pack: SkillPack) =>
    void addPlanned(planBuiltinPack(pack, skills, tr), tr(pack.name, pack.de.name));

  const exportSkills = async () => {
    setPackMessage(null);
    try {
      await saveJsonFile(packFileText(skills), `jarvos-skills-${new Date().toISOString().slice(0, 10)}.json`);
    } catch (e) {
      setPackMessage({
        ok: false,
        text: tr(`Couldn't save the file: ${String(e)}`, `Die Datei liess sich nicht speichern: ${String(e)}`),
      });
    }
  };

  const loadPackText = (text: string) => {
    setPackMessage(null);
    const plan = planPackFile(text, skills, tr);
    if ("error" in plan) {
      setPackPlan(null);
      setPackMessage({ ok: false, text: plan.error });
      return;
    }
    setPackPlan({ plan, text });
  };

  const packReadFailed = (e: unknown) => {
    setPackPlan(null);
    setPackMessage({
      ok: false,
      text: tr(`Couldn't read that file: ${String(e)}`, `Diese Datei liess sich nicht lesen: ${String(e)}`),
    });
  };

  const importPack = async () => {
    if (!isTauri()) {
      packInputRef.current?.click();
      return;
    }
    try {
      const text = await importBackupFromFile();
      if (text !== null) loadPackText(text);
    } catch (e) {
      packReadFailed(e);
    }
  };

  const onPackFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > MAX_PACK_CHARS * 4) {
      // Not read at all: far beyond any pack (planPackFile checks the exact size of a smaller one).
      setPackPlan(null);
      setPackMessage({
        ok: false,
        text: tr("That file is too big for a skill pack.", "Diese Datei ist zu gross für ein Skill-Paket."),
      });
      return;
    }
    try {
      loadPackText(await file.text());
    } catch (err) {
      packReadFailed(err);
    }
  };

  const confirmPack = () => {
    if (!packPlan) return;
    // The skills may have changed since the preview: plan the same file again against them.
    const plan = planPackFile(packPlan.text, skills, tr);
    setPackPlan(null);
    if ("error" in plan) {
      setPackMessage({ ok: false, text: plan.error });
      return;
    }
    void addPlanned(plan, tr(`“${plan.name}”`, `„${plan.name}“`));
  };

  const openIssues = async () => {
    setIssuesError("");
    const res = await dispatchAction("open_url", ISSUES_URL);
    if (!res.ok) {
      setIssuesError(res.error ?? tr("Couldn't open the issues page.", "Die Seite für Fehlermeldungen liess sich nicht öffnen."));
    }
  };

  const openWorldMonitor = async () => {
    setWorldMonitorError("");
    const res = await dispatchAction("open_url", WORLDMONITOR_URL);
    if (!res.ok) {
      setWorldMonitorError(res.error ?? tr("Couldn't open World Monitor.", "World Monitor liess sich nicht öffnen."));
    }
  };

  const [openDoc, setOpenDoc] = useState<DocId | null>(null);
  const closeDoc = useCallback(() => setOpenDoc(null), []);
  const openDocLink = useCallback((url: string) => dispatchAction("open_url", url), []);

  const openEula = async () => {
    setEulaError("");
    const res = await dispatchAction("open_url", EULA_URL);
    if (!res.ok) setEulaError(res.error ?? tr("Couldn't open the EULA.", "Die EULA liess sich nicht öffnen."));
  };

  const checkUpdates = async () => {
    if (storeCopyRef.current) return; // the Store updates a Store copy
    setUpdateStatus({ kind: "checking" });
    try {
      const update = await checkForUpdate();
      setUpdateStatus(
        update
          ? { kind: "available", version: update.version, notes: update.notes }
          : { kind: "up-to-date" },
      );
    } catch (e) {
      setUpdateStatus({ kind: "error", message: e instanceof Error ? e.message : "" });
    }
  };

  const installUpdateNow = async () => {
    setUpdateStatus({ kind: "installing" });
    try {
      await installUpdate();
      // installUpdate() relaunches the app on success — nothing left to do here.
    } catch (e) {
      setUpdateStatus({ kind: "error", message: e instanceof Error ? e.message : "", install: true });
    }
  };

  const copyDiagnostics = async () => {
    try {
      await navigator.clipboard.writeText(buildDiagnostics(cfg, wakeSupport));
      setDiagStatus(tr("Copied.", "Kopiert."));
    } catch (e) {
      setDiagStatus(e instanceof Error ? e.message : tr("Couldn't copy diagnostics.", "Die Diagnose liess sich nicht kopieren."));
    }
    clearTimeout(diagTimer.current);
    diagTimer.current = setTimeout(() => setDiagStatus(""), 2000);
  };

  const clearAuditLogNow = async () => {
    try {
      await clearAuditLog();
      setAuditLogStatus(tr("Cleared.", "Geleert."));
    } catch (e) {
      setAuditLogStatus(
        e instanceof Error ? e.message : tr("Couldn't clear the audit log.", "Das Aktionsprotokoll liess sich nicht leeren."),
      );
    }
    clearTimeout(auditLogTimer.current);
    auditLogTimer.current = setTimeout(() => setAuditLogStatus(""), 2000);
  };

  const onAutostartChange = async (enabled: boolean) => {
    setAutostartError("");
    setAutostartBusy(true);
    try {
      setAutostartOn(await setAutostart(enabled));
    } catch (e) {
      setAutostartError(e instanceof Error ? e.message : String(e));
    } finally {
      setAutostartBusy(false);
    }
  };

  // Task Manager → Startup apps can switch it off while Settings is open: read it again
  // whenever this window gets the focus back.
  useEffect(() => {
    const refresh = () => void autostartStatus().then(setAutostartOn, () => undefined);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);

  const onLogToFileChange = async (enabled: boolean) => {
    // Flips the live logger immediately, alongside persisting the setting —
    // same two-step pattern as onHotkeyCapture (apply, then save).
    await setFileLogging(enabled);
    await persist({ ...cfg, log_to_file: enabled });
  };

  const revealLogFolderNow = async () => {
    setLogFolderError("");
    try {
      await revealLogFolder();
    } catch (e) {
      setLogFolderError(e instanceof Error ? e.message : tr("Couldn't open the log folder.", "Der Log-Ordner liess sich nicht öffnen."));
    }
  };

  const resetToDefaults = async () => {
    setResetConfirming(false);
    await persist({ ...DEFAULT_CONFIG });
    await persistSkills([...DEFAULT_SKILLS]);
    // Keep the live shortcut in step with the stored (now empty) setting.
    await applyRewriteHotkey("").catch(() => undefined);
    // A leftover key would keep the one online feature on after a reset.
    setInboxKeyInput("");
    if (inboxKeySet) await removeInboxKey();
    setClaudeKeyInput("");
    if (claude.key_set) await removeClaudeKey();
    if (claude.owner) {
      await ownerLock().catch(() => undefined);
      setClaude(await claudeStatus());
    }
    if (connector.base) {
      await connectorClear().catch(() => undefined);
      setConnector(await connectorStatus());
      setConnectorMessage(null);
    }
    // Off is the default: a reset doesn't leave JarvOS starting at every sign-in.
    if (autostartOn) setAutostartOn(await setAutostart(false).catch(() => autostartOn));
    setResetStatus(tr("Reset to defaults.", "Auf Standard zurückgesetzt."));
    clearTimeout(resetTimer.current);
    resetTimer.current = setTimeout(() => setResetStatus(""), 2000);
  };

  const buildBackup = () => ({
    jarvos_backup: true,
    version: 1,
    app_version: APP_VERSION,
    exported_at: new Date().toISOString(),
    config: cfg,
    skills,
  });

  const exportBackup = async () => {
    const text = JSON.stringify(buildBackup(), null, 2);
    await saveJsonFile(text, `jarvos-backup-${new Date().toISOString().slice(0, 10)}.json`);
  };

  const loadBackupText = (text: string) => {
    setImportError("");
    setImportFile(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      setImportError(tr("That file isn't valid JSON.", "Diese Datei ist kein gültiges JSON."));
      return;
    }
    const result = parseBackup(parsed, tr);
    if ("error" in result) {
      setImportError(result.error);
      return;
    }
    setImportFile(result);
  };

  const onImportFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-selecting the same file after a fixed error
    if (!file) return;
    loadBackupText(await file.text());
  };

  const importBackup = async () => {
    if (isTauri()) {
      // Native "Open" dialog; falls through to the hidden file input only if
      // the user cancels without picking a file.
      const text = await importBackupFromFile();
      if (text !== null) loadBackupText(text);
      return;
    }
    fileInputRef.current?.click();
  };

  const confirmImport = async () => {
    if (!importFile) return;
    await persist(importFile.config);
    await persistSkills(importFile.skills);
    setRewriteHotkeyError("");
    try {
      await applyRewriteHotkey(importFile.config.rewrite_hotkey);
    } catch (err: unknown) {
      // Taken by another app on this machine: don't keep a binding that never fires,
      // and drop the old one too, which the failed attempt left live.
      await applyRewriteHotkey("").catch(() => undefined);
      await persist({ ...importFile.config, rewrite_hotkey: "" });
      setRewriteHotkeyError(
        tr(
          `The rewrite hotkey from the backup couldn't be bound and was turned off: ${String(err)}`,
          `Das Tastenkürzel zum Umschreiben aus dem Backup liess sich nicht belegen und ist jetzt aus: ${String(err)}`,
        ),
      );
    }
    setImportFile(null);
    setImportStatus(tr("Imported.", "Importiert."));
    clearTimeout(importTimer.current);
    importTimer.current = setTimeout(() => setImportStatus(""), 2000);
  };

  const missingMic =
    cfg.mic_device_id !== "" && inputs.length > 0 && !inputs.some((d) => d.deviceId === cfg.mic_device_id);

  const showOnboarding = !cfg.onboarding_completed;
  // Unreachable is shown from the status, so the text is in the language of now, not of the first check.
  const modelErrorText =
    modelError ||
    (ollamaStatus === "unreachable"
      ? tr(
          `Can't reach Ollama at ${OLLAMA_BASE_URL} — is it running? (ollama serve)`,
          `Ollama ist unter ${OLLAMA_BASE_URL} nicht erreichbar – läuft es? (ollama serve)`,
        )
      : "");
  const viaClaudeCode = cfg.dev_options && cfg.claude_via === "claude_code";

  // First-run guide: while Ollama isn't running yet, look again every 5 s, so starting it is enough.
  useEffect(() => {
    if (!showOnboarding || onboardingStep !== 0 || ollamaStatus !== "unreachable") return;
    const timer = setInterval(() => {
      ollamaListModels().then(
        (m) => {
          setModels(m);
          setOllamaStatus("ok");
          setModelError("");
        },
        () => undefined,
      );
    }, 5000);
    return () => clearInterval(timer);
  }, [showOnboarding, onboardingStep, ollamaStatus]);

  const verifyOnboardingMic = async () => {
    setOnboardingMicError("");
    try {
      const mon = await startMicMonitor(cfg.mic_device_id || undefined);
      mon.stop();
      setOnboardingMicVerified(true);
    } catch (e) {
      setOnboardingMicError(e instanceof Error ? e.message : tr("Mic test failed.", "Der Mikrofontest ist fehlgeschlagen."));
    }
  };

  const enableStarterSkill = () => {
    if (skills.length === 0) {
      void persistSkills([...DEFAULT_SKILLS]);
      return;
    }
    if (!skills.some((s) => s.enabled)) {
      void persistSkills(skills.map((s, i) => (i === 0 ? { ...s, enabled: true } : s)));
    }
  };

  const completeOnboarding = () => void persist({ ...cfg, onboarding_completed: true });

  const diagnostics: { label: string; ok: boolean; hint: string }[] = [
    {
      label: tr("Ollama reachable", "Ollama erreichbar"),
      ok: ollamaStatus === "ok",
      hint: tr(
        `Can't reach Ollama at ${OLLAMA_BASE_URL} — start it with "ollama serve".`,
        `Ollama ist unter ${OLLAMA_BASE_URL} nicht erreichbar – starte es mit „ollama serve“.`,
      ),
    },
    {
      label: tr("Selected model installed", "Gewähltes Modell installiert"),
      ok: cfg.model_id !== "" && models.includes(cfg.model_id),
      hint:
        cfg.model_id === ""
          ? tr("No model selected — pick one in the Model section above.", "Kein Modell gewählt – wähle oben unter Modell eines.")
          : ollamaStatus !== "ok"
            ? tr("Can't verify while Ollama is unreachable.", "Lässt sich nicht prüfen, solange Ollama nicht erreichbar ist.")
            : tr(
                `"${cfg.model_id}" isn't pulled locally — run "ollama pull ${cfg.model_id}".`,
                `„${cfg.model_id}“ ist nicht lokal geladen – führe „ollama pull ${cfg.model_id}“ aus.`,
              ),
    },
    {
      label: tr("Microphone device present", "Mikrofon vorhanden"),
      ok: inputs.length > 0,
      hint: tr(
        "No input device detected — plug in a microphone and click Refresh (check OS privacy settings if one is connected).",
        "Kein Eingabegerät gefunden – schliesse ein Mikrofon an und klicke auf Aktualisieren (ist eines angeschlossen, prüfe die Datenschutzeinstellungen des Systems).",
      ),
    },
    {
      label: tr(`Speech-to-text engine (${sttEngineLabel()})`, `Spracherkennung (${sttEngineLabel()})`),
      ok: sttEngine.available,
      hint: tr(
        "No on-device or browser speech recognizer available — a typed command field is used instead of voice input.",
        "Keine Spracherkennung auf dem Gerät oder im Browser – statt der Spracheingabe gibt es ein Feld zum Tippen.",
      ),
    },
    {
      label: tr("Wake word", "Weckwort"),
      ok: wakeWordAvailable() && !!wakeSupport?.supported && !!wakeSupport.modelInstalled,
      hint: !wakeWordAvailable()
        ? tr(
            "The on-device wake-word engine only runs in the desktop app — use the global hotkey to summon JarvOS here.",
            "Die Weckwort-Erkennung läuft nur in der Desktop-App – rufe JarvOS hier mit dem globalen Tastenkürzel.",
          )
        : !wakeSupport?.supported
          ? tr(
              `"${cfg.wake_word}" isn't a phrase this engine supports — pick one of: ${(wakeSupport?.candidates ?? []).join(", ")}.`,
              `„${cfg.wake_word}“ kennt diese Erkennung nicht – wähle eins von: ${(wakeSupport?.candidates ?? []).join(", ")}.`,
            )
          : tr(
              `Model for "${cfg.wake_word}" isn't installed — see docs/WAKEWORD.md, then use the global hotkey meanwhile.`,
              `Das Modell für „${cfg.wake_word}“ ist nicht installiert – siehe docs/WAKEWORD.md; nutze bis dahin das globale Tastenkürzel.`,
            ),
    },
    {
      label: tr(`Text-to-speech (${ttsEngineLabel()})`, `Sprachausgabe (${ttsEngineLabel()})`),
      ok: ttsEngineKind() !== "none",
      hint: !ttsAvailable()
        ? tr(
            "speechSynthesis isn't available in this webview — spoken replies are silently skipped.",
            "speechSynthesis gibt es in dieser Webview nicht – gesprochene Antworten fallen still weg.",
          )
        : tr(
            "No offline OS voice and no local Piper fallback installed — see docs/TTS.md, or spoken replies stay off.",
            "Keine Offline-Systemstimme und kein lokales Piper installiert – siehe docs/TTS.md, sonst bleiben gesprochene Antworten aus.",
          ),
    },
    {
      label: tr("Desktop runtime (Tauri)", "Desktop-App (Tauri)"),
      ok: isTauri(),
      hint: tr(
        "Running in the browser preview — OS actions (launch app, run script) need the desktop app; open URL still works here.",
        "Läuft in der Browser-Vorschau – Apps starten und Skripte brauchen die Desktop-App; Adressen öffnen geht auch hier.",
      ),
    },
  ];

  return (
    <div className="settings-root">
      <h1>{tr("JarvOS Settings", "JarvOS-Einstellungen")}</h1>
      <div className="settings-sub">
        {tr("Everything runs on this machine.", "Alles läuft auf diesem Computer.")}{" "}
        <span className="settings-ok" role="status" aria-live="polite">
          {saved ? tr("Saved.", "Gespeichert.") : ""}
        </span>
      </div>

      {/* -------- First-run guided setup (spec: single stepper flow, gates on completion) -------- */}
      {showOnboarding && (
        <OnboardingStepper
          tr={tr}
          step={onboardingStep}
          onStepChange={setOnboardingStep}
          models={models}
          modelId={cfg.model_id}
          onSelectModel={(id) => set("model_id", id)}
          ollama={{
            status: ollamaStatus,
            onGetOllama: () => void getOllama(),
            onCheckAgain: refreshModels,
            modelLabel: RECOMMENDED_MODEL.label,
            modelSize: tr(RECOMMENDED_MODEL.size, RECOMMENDED_MODEL.sizeDe),
            pulling: pull.busy,
            pullText: pullProgressText(RECOMMENDED_MODEL.label, pull.progress, tr),
            pullPercent,
            // modelError: "Get Ollama" couldn't open the download page.
            pullError: pull.error || modelError,
            onPull: () => void pullRecommendedModel(),
          }}
          micVerified={onboardingMicVerified}
          micError={onboardingMicError}
          onVerifyMic={() => void verifyOnboardingMic()}
          skillEnabled={skills.some((s) => s.enabled)}
          onEnableStarterSkill={enableStarterSkill}
          onComplete={completeOnboarding}
        />
      )}

      {/* -------- Activation -------- */}
      <fieldset className="settings-section">
        <legend>{tr("Activation", "Aktivierung")}</legend>
        <div className="settings-row">
          <label htmlFor="wake-word">{tr("Wake word", "Weckwort")}</label>
          <input
            id="wake-word"
            type="text"
            value={cfg.wake_word}
            onChange={(e) => set("wake_word", e.target.value.toLowerCase())}
            aria-describedby="wake-word-error wake-word-unavailable-note wake-word-unsupported-note wake-word-uninstalled-note"
          />
          <button
            type="button"
            onClick={testWakeWord}
            disabled={
              !wakeWordAvailable() || !cfg.wake_word_enabled || !wakeSupport?.supported || !wakeSupport.modelInstalled
            }
          >
            {tr("Test wake word", "Weckwort testen")}
          </button>
          {wakeTest && <span className="settings-ok">{wakeTest}</span>}
        </div>
        {wakeError && (
          <div id="wake-word-error" className="settings-error">
            {wakeError}
          </div>
        )}
        {!wakeWordAvailable() && (
          <div id="wake-word-unavailable-note" className="settings-note">
            {tr(
              "The on-device wake-word engine runs only in the desktop app — this preview has no equivalent; use the global hotkey to summon JarvOS here.",
              "Die Weckwort-Erkennung läuft nur in der Desktop-App – diese Vorschau hat nichts Vergleichbares; rufe JarvOS hier mit dem globalen Tastenkürzel.",
            )}
          </div>
        )}
        {wakeWordAvailable() && wakeSupport && !wakeSupport.supported && (
          <div id="wake-word-unsupported-note" className="settings-error">
            {tr(
              `The on-device engine recognizes a fixed set of trained phrases, not arbitrary text — “${cfg.wake_word}” isn't one of them. Supported: ${wakeSupport.candidates.join(", ")}. Use one of those, or rely on the global hotkey.`,
              `Die Erkennung auf dem Gerät kennt nur eine feste Auswahl trainierter Wörter, keinen beliebigen Text – „${cfg.wake_word}“ gehört nicht dazu. Möglich: ${wakeSupport.candidates.join(", ")}. Nimm eins davon oder nutze das globale Tastenkürzel.`,
            )}
          </div>
        )}
        {wakeWordAvailable() && wakeSupport?.supported && !wakeSupport.modelInstalled && (
          <div id="wake-word-uninstalled-note" className="settings-warn">
            {tr(
              <>
                The model for “{cfg.wake_word}” isn't installed yet — see <code>docs/WAKEWORD.md</code>.
                The global hotkey works in the meantime.
              </>,
              <>
                Das Modell für „{cfg.wake_word}“ ist noch nicht installiert – siehe <code>docs/WAKEWORD.md</code>.
                Bis dahin geht das globale Tastenkürzel.
              </>,
            )}
          </div>
        )}
        <div className="settings-row">
          <label htmlFor="wake-enabled">{tr("Wake word enabled", "Weckwort an")}</label>
          <input
            id="wake-enabled"
            type="checkbox"
            checked={cfg.wake_word_enabled}
            onChange={(e) => set("wake_word_enabled", e.target.checked)}
            aria-describedby="wake-licence-note"
          />
        </div>
        <div id="wake-licence-note" className="settings-note">
          {tr(
            "The wake-word models are licensed for non-commercial use only (CC BY-NC-SA 4.0), even with a commercial JarvOS license. If you use JarvOS for a business under a commercial license, switch the wake word off and summon JarvOS with the global hotkey.",
            "Die Weckwort-Modelle sind nur für nicht kommerzielle Nutzung lizenziert (CC BY-NC-SA 4.0), auch mit einer kommerziellen JarvOS-Lizenz. Nutzt du JarvOS mit einer kommerziellen Lizenz geschäftlich, schalte das Weckwort aus und rufe JarvOS mit dem globalen Tastenkürzel.",
          )}
        </div>
        <div className="settings-row">
          <label htmlFor="hotkey">{tr("Global hotkey", "Globales Tastenkürzel")}</label>
          <input
            id="hotkey"
            type="text"
            readOnly
            value={capturingHotkey ? tr("press a key combination…", "drück eine Tastenkombination…") : cfg.hotkey}
            onFocus={() => setCapturingHotkey(true)}
            onBlur={() => setCapturingHotkey(false)}
            onKeyDown={onHotkeyCapture}
            aria-describedby="hotkey-note hotkey-error"
          />
          <span id="hotkey-note" className="settings-note">
            {tr(
              "click, then press the new combination (needs a modifier)",
              "klicken, dann die neue Kombination drücken (mit Ctrl, Alt, Shift oder Win)",
            )}
          </span>
        </div>
        {hotkeyError && (
          <div id="hotkey-error" className="settings-error">
            {hotkeyError}
          </div>
        )}
        <div className="settings-row">
          <label htmlFor="ptt">{tr("Push-to-talk (hold hotkey)", "Push-to-Talk (Tastenkürzel halten)")}</label>
          <input
            id="ptt"
            type="checkbox"
            checked={cfg.push_to_talk}
            onChange={(e) => set("push_to_talk", e.target.checked)}
          />
        </div>
        <div className="settings-row">
          <label htmlFor="rewrite-hotkey">{tr("Rewrite-selection hotkey", "Tastenkürzel: Auswahl umschreiben")}</label>
          <input
            id="rewrite-hotkey"
            type="text"
            readOnly
            value={
              capturingRewrite ? tr("press a key combination…", "drück eine Tastenkombination…") : cfg.rewrite_hotkey || tr("off", "aus")
            }
            onFocus={() => setCapturingRewrite(true)}
            onBlur={() => setCapturingRewrite(false)}
            onKeyDown={onRewriteHotkeyCapture}
            aria-describedby="rewrite-hotkey-note rewrite-hotkey-error"
          />
          <button
            type="button"
            onClick={() => bindRewriteHotkey("")}
            disabled={!cfg.rewrite_hotkey}
          >
            {tr("Turn off", "Ausschalten")}
          </button>
        </div>
        <div id="rewrite-hotkey-note" className="settings-note">
          {tr(
            "Off by default. Select text in any app, press this combination, and the local model rewrites it in place; text and images on your clipboard are put back afterwards (other formats, such as copied files, are not). JarvOS sends the text only to your local model. Do not use it in a terminal: the copy step sends Ctrl+C, which stops the running program. Stay in the same window until it finishes. On macOS, allow JarvOS under Privacy & Security, Accessibility.",
            "Standardmässig aus. Markiere Text in einer beliebigen App, drück diese Kombination, und das lokale Modell schreibt ihn an Ort und Stelle um; Text und Bilder in deiner Zwischenablage kommen danach zurück (andere Formate wie kopierte Dateien nicht). JarvOS schickt den Text nur an dein lokales Modell. Nicht in einem Terminal verwenden: Der Kopierschritt sendet Ctrl+C, und das stoppt das laufende Programm. Bleib im selben Fenster, bis es fertig ist. Unter macOS erlaube JarvOS unter Datenschutz & Sicherheit, Bedienungshilfen.",
          )}
        </div>
        {rewriteHotkeyError && (
          <div id="rewrite-hotkey-error" className="settings-error">
            {rewriteHotkeyError}
          </div>
        )}
        {autostartOn !== null && (
          <>
            <div className="settings-row">
              <label htmlFor="autostart">
                {tr("Start JarvOS when I sign in to Windows", "JarvOS beim Anmelden bei Windows starten")}
              </label>
              <input
                id="autostart"
                type="checkbox"
                checked={autostartOn}
                disabled={autostartBusy}
                onChange={(e) => void onAutostartChange(e.target.checked)}
                aria-describedby="autostart-note"
              />
            </div>
            <div id="autostart-note" className="settings-note">
              {tr(
                "Off by default. When on, JarvOS starts in the tray as you sign in, without opening a window, so the wake word and hotkey work right away. Only your Windows account is affected; Task Manager → Startup apps can switch it off too.",
                "Standardmässig aus. Wenn an, startet JarvOS beim Anmelden im Infobereich, ohne ein Fenster zu öffnen, damit Weckwort und Tastenkürzel gleich funktionieren. Das betrifft nur dein Windows-Konto; im Task-Manager unter Autostart-Apps lässt es sich auch ausschalten.",
              )}
            </div>
            {autostartError && <div className="settings-error">{autostartError}</div>}
          </>
        )}
      </fieldset>

      {/* -------- SignalForge inbox -------- */}
      <fieldset className="settings-section">
        <legend>{tr("SignalForge inbox", "SignalForge-Inbox")}</legend>
        <div className="settings-note">
          {tr(
            'Say "remember that ..." or "remind me to ..." and JarvOS adds the note to your SignalForge inbox. It goes online only once you give it a key (like Claude below, and the update check). In SignalForge open Settings, then API Keys, create a key and paste it here. The key stays on this computer in a file only you can read; it is not part of settings backups.',
            "Sag „merk dir, dass …“ oder „erinnere mich, …“, und JarvOS legt die Notiz in deiner SignalForge-Inbox ab. Online geht es erst, wenn du einen Schlüssel einträgst (wie bei Claude unten und der Update-Suche). Öffne in SignalForge die Einstellungen, dann API Keys, erstelle einen Schlüssel und füge ihn hier ein. Der Schlüssel bleibt auf diesem Computer in einer Datei, die nur du lesen kannst; er gehört nicht zu den Backups der Einstellungen.",
          )}
        </div>
        <div className="settings-row">
          <label htmlFor="inbox-key">{tr("SignalForge API key", "SignalForge-API-Schlüssel")}</label>
          <input
            id="inbox-key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            // i18n-ignore: how the key starts
            placeholder={inboxKeySet ? tr("a key is saved", "ein Schlüssel ist gespeichert") : "sf_live_..."}
            value={inboxKeyInput}
            onChange={(e) => setInboxKeyInput(e.target.value)}
            aria-describedby="inbox-status"
          />
          <button type="button" onClick={() => void saveInboxKey()} disabled={!inboxKeyInput.trim()}>
            {tr("Save key", "Schlüssel speichern")}
          </button>
          <button type="button" onClick={() => void removeInboxKey()} disabled={!inboxKeySet}>
            {tr("Remove key", "Schlüssel entfernen")}
          </button>
        </div>
        <div id="inbox-status" className={inboxMessage && !inboxMessage.ok ? "settings-error" : "settings-note"}>
          {inboxMessage
            ? inboxMessage.text
            : inboxKeySet
              ? tr("A key is saved.", "Ein Schlüssel ist gespeichert.")
              : tr("No key saved yet.", "Noch kein Schlüssel gespeichert.")}
        </div>
        <div className="settings-row">
          <label htmlFor="notes-search">{tr("Search and read out my notes", "Meine Notizen durchsuchen und vorlesen")}</label>
          <input
            id="notes-search"
            type="checkbox"
            checked={cfg.notes_search}
            onChange={(e) => set("notes_search", e.target.checked)}
            aria-describedby="notes-search-note"
          />
        </div>
        <div id="notes-search-note" className="settings-note">
          {tr(
            'Off by default. When on, "what do my notes say about ..." sends the topic words to SignalForge with the key above and reads the best matching notes aloud, so anyone nearby hears them. Notes locked with a PIN are never read out or named.',
            "Standardmässig aus. Wenn an, schickt „was steht in meinen Notizen zu …“ die Themenwörter mit dem Schlüssel oben an SignalForge und liest die passendsten Notizen laut vor; wer in der Nähe ist, hört sie mit. Mit PIN gesperrte Notizen werden nie vorgelesen oder genannt.",
          )}
        </div>
      </fieldset>

      {/* -------- Audio & Voice -------- */}
      <fieldset className="settings-section">
        <legend>{tr("Audio & Voice", "Audio & Stimme")}</legend>
        <div className="settings-row">
          <label htmlFor="mic">{tr("Microphone", "Mikrofon")}</label>
          <select
            id="mic"
            value={cfg.mic_device_id}
            onChange={(e) => set("mic_device_id", e.target.value)}
            aria-describedby="mic-missing-warn mic-error"
          >
            <option value="">{tr("System default", "Systemstandard")}</option>
            {inputs.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || `${tr("Microphone", "Mikrofon")} ${d.deviceId.slice(0, 6)}`}
              </option>
            ))}
          </select>
          <button type="button" onClick={() => void testMic()}>
            {tr("Test mic", "Mikrofon testen")}
          </button>
          {micLevel >= 0 && (
            <div className="settings-level-bar">
              <div style={{ width: `${Math.round(micLevel * 100)}%` }} />
            </div>
          )}
        </div>
        {missingMic && (
          <div id="mic-missing-warn" className="settings-warn">
            {tr(
              "The saved microphone is unplugged — using the system default until it returns.",
              "Das gespeicherte Mikrofon ist nicht angeschlossen – bis es zurück ist, gilt der Systemstandard.",
            )}
          </div>
        )}
        {micError && (
          <div id="mic-error" className="settings-error">
            {micError}
          </div>
        )}
        <div className="settings-row">
          <label htmlFor="output">{tr("Output device", "Ausgabegerät")}</label>
          <select id="output" value={cfg.output_device_id} onChange={(e) => set("output_device_id", e.target.value)}>
            <option value="">{tr("System default", "Systemstandard")}</option>
            {outputs.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || `${tr("Output", "Ausgabe")} ${d.deviceId.slice(0, 6)}`}
              </option>
            ))}
          </select>
        </div>
        <div className="settings-row">
          <label htmlFor="language">{tr("Language", "Sprache")}</label>
          <select
            id="language"
            value={cfg.language}
            onChange={(e) => set("language", e.target.value)}
            aria-describedby="language-note"
          >
            {languages(tr).map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
          <span id="language-note" className="settings-note">
            {cfg.language === "auto"
              ? sttEngine.kind === "local"
                ? tr(
                    "JarvOS hears whether you speak English or German and answers in the same language, with a German system voice when one is installed (without one, German replies are shown, not spoken). Its windows follow your system language.",
                    "JarvOS hört, ob du Englisch oder Deutsch sprichst, und antwortet in derselben Sprache, mit einer deutschen Systemstimme, wenn eine installiert ist (ohne sie werden deutsche Antworten angezeigt, nicht gesprochen). Die Fenster folgen deiner Systemsprache.",
                  )
                : tr(
                    "JarvOS answers in the language of each command. This speech recognizer can't tell the languages apart: it listens in your system language, and JarvOS guesses from the words. Its windows follow your system language.",
                    "JarvOS antwortet in der Sprache jedes Befehls. Diese Spracherkennung kann die Sprachen nicht unterscheiden: Sie hört in deiner Systemsprache, und JarvOS errät die Sprache aus den Wörtern. Die Fenster folgen deiner Systemsprache.",
                  )
              : tr(
                  "The language JarvOS listens in, answers in and shows its windows in. With English + Deutsch it detects the language of each command.",
                  "Die Sprache, in der JarvOS zuhört, antwortet und seine Fenster zeigt. Mit English + Deutsch erkennt es die Sprache jedes Befehls.",
                )}
          </span>
        </div>
        <div className="settings-row">
          <label htmlFor="tts-on">{tr("Spoken replies (TTS)", "Gesprochene Antworten (TTS)")}</label>
          <input
            id="tts-on"
            type="checkbox"
            checked={cfg.tts_enabled}
            onChange={(e) => set("tts_enabled", e.target.checked)}
          />
        </div>
        <div className="settings-row">
          <label htmlFor="voice">{tr("Voice", "Stimme")}</label>
          <select id="voice" value={cfg.tts_voice} onChange={(e) => set("tts_voice", e.target.value)}>
            <option value="">{tr("System default", "Systemstandard")}</option>
            {voices.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={testVoice}
            disabled={ttsEngineKind() === "none" || !cfg.tts_enabled}
          >
            {tr("Test voice", "Stimme testen")}
          </button>
        </div>
        {ttsAvailable() && !hasOfflineVoice() && ttsEngineKind() === "local" && (
          <p className="settings-note">
            {tr(
              "No offline OS voice is installed — using the bundled Piper fallback instead. JarvOS never uses a cloud voice.",
              "Keine Offline-Systemstimme installiert – JarvOS nimmt stattdessen das mitgelieferte Piper. JarvOS nutzt nie eine Cloud-Stimme.",
            )}
          </p>
        )}
        {ttsAvailable() && !hasOfflineVoice() && ttsEngineKind() === "none" && (
          <p className="settings-note">
            {tr(
              "No offline voice is installed — spoken replies are disabled. JarvOS never uses a cloud voice; install a Windows voice pack (Settings → Time & Language → Speech) to enable TTS, or see docs/TTS.md for the optional local fallback.",
              "Keine Offline-Stimme installiert – gesprochene Antworten sind aus. JarvOS nutzt nie eine Cloud-Stimme; installiere ein Windows-Sprachpaket (Einstellungen → Zeit und Sprache → Sprache), oder siehe docs/TTS.md für die optionale lokale Alternative.",
            )}
          </p>
        )}
      </fieldset>

      {/* -------- Model -------- */}
      <fieldset className="settings-section">
        <legend>{tr("Model", "Modell")}</legend>
        <div className="settings-row">
          <label htmlFor="model">{tr("Local model (Ollama)", "Lokales Modell (Ollama)")}</label>
          <select
            id="model"
            value={cfg.model_id}
            onChange={(e) => set("model_id", e.target.value)}
            aria-describedby="model-error model-not-installed model-note"
          >
            <option value="">{tr("— select a model —", "— Modell wählen —")}</option>
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
            {cfg.model_id && !models.includes(cfg.model_id) && (
              <option value={cfg.model_id}>
                {cfg.model_id} {tr("(not installed)", "(nicht installiert)")}
              </option>
            )}
          </select>
          <button type="button" onClick={refreshModels}>
            {tr("Refresh", "Aktualisieren")}
          </button>
        </div>
        {modelErrorText && (
          <div id="model-error" className="settings-error">
            {modelErrorText}
          </div>
        )}
        {!modelErrorText && cfg.model_id && !models.includes(cfg.model_id) && (
          <div id="model-not-installed" className="settings-error">
            {tr(
              `“${cfg.model_id}” isn't present locally — pull it first (ollama pull ${cfg.model_id}).`,
              `„${cfg.model_id}“ ist nicht lokal vorhanden – lade es zuerst (ollama pull ${cfg.model_id}).`,
            )}
          </div>
        )}
        {!showOnboarding && (ollamaStatus === "unreachable" || (ollamaStatus === "ok" && models.length === 0)) && (
          <div className="settings-row">
            {ollamaStatus === "unreachable" ? (
              <button type="button" onClick={() => void getOllama()}>
                {tr("Get Ollama", "Ollama holen")}
              </button>
            ) : (
              <button type="button" onClick={() => void pullRecommendedModel()} disabled={pull.busy}>
                {tr(
                  `Download ${RECOMMENDED_MODEL.label} (${RECOMMENDED_MODEL.size})`,
                  `${RECOMMENDED_MODEL.label} laden (${RECOMMENDED_MODEL.sizeDe})`,
                )}
              </button>
            )}
          </div>
        )}
        {pull.busy && !showOnboarding && (
          <div className="settings-note" role="status">
            {pullProgressText(RECOMMENDED_MODEL.label, pull.progress, tr)}
          </div>
        )}
        {pull.error && !showOnboarding && <div className="settings-error">{pull.error}</div>}
        <div id="model-note" className="settings-note">
          {tr(
            `Intent resolution runs against your local Ollama instance (${OLLAMA_BASE_URL}) using structured output. Nothing leaves this machine unless you switch on Claude below.`,
            `JarvOS versteht deine Befehle mit deinem lokalen Ollama (${OLLAMA_BASE_URL}). Nichts verlässt diesen Computer, ausser du schaltest unten Claude ein.`,
          )}
        </div>
      </fieldset>

      {/* -------- Claude (opt-in reasoning core) -------- */}
      <fieldset className="settings-section">
        {/* i18n-ignore */}
        <legend>Claude</legend>
        <div className="settings-note">
          {tr(
            'Optional. Claude can take requests the local model can\'t handle and answer questions ("how far away is the moon?"). It never runs anything itself: every action still goes through your skills and the permission rules below. While Claude is on, what you said and your skill list go to Anthropic, and Anthropic bills your own API key for it.',
            "Optional. Claude kann Anfragen übernehmen, mit denen das lokale Modell nicht klarkommt, und Fragen beantworten („wie weit ist der Mond weg?“). Claude führt nie selbst etwas aus: Jede Aktion läuft weiter über deine Skills und die Berechtigungen unten. Solange Claude an ist, gehen das Gesagte und deine Skill-Liste an Anthropic, und Anthropic rechnet über deinen eigenen API-Schlüssel ab.",
          )}
        </div>
        <div className="settings-row">
          <label htmlFor="claude-mode">{tr("Use Claude", "Claude nutzen")}</label>
          <select
            id="claude-mode"
            value={cfg.claude_mode}
            onChange={(e) => set("claude_mode", e.target.value as ClaudeMode)}
            aria-describedby="claude-mode-note"
          >
            <option value="off">{tr("Off", "Aus")}</option>
            <option value="fallback">{tr("When the local model can't help", "Wenn das lokale Modell nicht weiterkommt")}</option>
            <option value="always">{tr("For every request", "Für jede Anfrage")}</option>
          </select>
        </div>
        <div id="claude-mode-note" className="settings-note">
          {cfg.claude_mode === "off" && tr("Off: everything stays on this computer.", "Aus: Alles bleibt auf diesem Computer.")}
          {cfg.claude_mode === "fallback" &&
            tr(
              "The local model goes first. Claude gets the request only when the local model finds no match, has to ask back, or isn't running.",
              "Das lokale Modell kommt zuerst. Claude bekommt die Anfrage nur, wenn das lokale Modell nichts Passendes findet, nachfragen müsste oder nicht läuft.",
            )}
          {cfg.claude_mode === "always" &&
            tr("Claude handles every request. The local model isn't needed.", "Claude übernimmt jede Anfrage. Das lokale Modell braucht es nicht.")}
        </div>
        {viaClaudeCode ? (
          <div className="settings-note">
            {tr(
              "Claude runs through Claude Code on this computer, signed in to your own Claude account. No API key is used.",
              "Claude läuft über Claude Code auf diesem Computer, angemeldet mit deinem eigenen Claude-Konto. Es wird kein API-Schlüssel verwendet.",
            )}
          </div>
        ) : (
          <>
            <div className="settings-row">
              <label htmlFor="claude-key">{tr("Anthropic API key", "Anthropic-API-Schlüssel")}</label>
              <input
                id="claude-key"
                type="password"
                autoComplete="off"
                spellCheck={false}
                // i18n-ignore: how the key starts
                placeholder={claude.key_set ? tr("a key is saved", "ein Schlüssel ist gespeichert") : "sk-ant-..."}
                value={claudeKeyInput}
                onChange={(e) => setClaudeKeyInput(e.target.value)}
                aria-describedby="claude-key-status"
              />
              <button type="button" onClick={() => void saveClaudeKey()} disabled={!claudeKeyInput.trim()}>
                {tr("Save Anthropic key", "Anthropic-Schlüssel speichern")}
              </button>
              <button type="button" onClick={() => void removeClaudeKey()} disabled={!claude.key_set}>
                {tr("Remove Anthropic key", "Anthropic-Schlüssel entfernen")}
              </button>
            </div>
            <div
              id="claude-key-status"
              className={
                (claudeMessage && !claudeMessage.ok) || (cfg.claude_mode !== "off" && !claude.key_set && !claudeMessage)
                  ? "settings-error"
                  : "settings-note"
              }
            >
              {claudeMessage
                ? claudeMessage.text
                : claude.key_set
                  ? tr("A key is saved.", "Ein Schlüssel ist gespeichert.")
                  : cfg.claude_mode !== "off"
                    ? tr(
                        "Claude is on, but no Anthropic key is saved yet, so requests for Claude will fail.",
                        "Claude ist an, aber es ist noch kein Anthropic-Schlüssel gespeichert; Anfragen an Claude schlagen deshalb fehl.",
                      )
                    : tr("No Anthropic key saved yet.", "Noch kein Anthropic-Schlüssel gespeichert.")}
            </div>
            <div className="settings-note">
              {tr(
                "Create a key in the Anthropic Console under API keys. It stays on this computer in a file only you can read; it is not part of settings backups.",
                "Erstelle einen Schlüssel in der Anthropic Console unter API keys. Er bleibt auf diesem Computer in einer Datei, die nur du lesen kannst; er gehört nicht zu den Backups der Einstellungen.",
              )}
            </div>
          </>
        )}
        {cfg.dev_options && (
          <div className="settings-row">
            <label htmlFor="claude-via">{tr("Connect through", "Verbinden über")}</label>
            <select
              id="claude-via"
              value={cfg.claude_via}
              onChange={(e) => set("claude_via", e.target.value as ClaudeVia)}
              aria-describedby="claude-via-note"
            >
              <option value="api_key">{tr("My Anthropic API key", "Mein Anthropic-API-Schlüssel")}</option>
              <option value="claude_code" disabled={!claude.owner}>
                {tr("Claude Code on this computer (owner only)", "Claude Code auf diesem Computer (nur Besitzer)")}
              </option>
            </select>
          </div>
        )}
        {cfg.dev_options && (
          <div id="claude-via-note" className="settings-note">
            {claude.owner
              ? tr(
                  "Claude Code uses the owner's own Claude sign-in on this computer.",
                  "Claude Code nutzt die eigene Claude-Anmeldung des Besitzers auf diesem Computer.",
                )
              : tr(
                  "The Claude Code option needs the owner code under Developer options.",
                  "Für Claude Code braucht es den Besitzercode unter Entwickleroptionen.",
                )}
          </div>
        )}
      </fieldset>

      {/* -------- Permissions & Safety -------- */}
      <fieldset className="settings-section">
        <legend>{tr("Permissions & Safety", "Berechtigungen & Sicherheit")}</legend>
        <div className="settings-row">
          <label htmlFor="allowlist">{tr("Allowlist mode", "Freigabemodus")}</label>
          <select
            id="allowlist"
            value={cfg.allowlist_mode}
            onChange={(e) => set("allowlist_mode", e.target.value as Config["allowlist_mode"])}
            aria-describedby="allowlist-warn"
          >
            <option value="strict">{tr("strict — only registered skills run", "strict – nur eingetragene Skills laufen")}</option>
            <option value="prompt">{tr("prompt — unknown actions ask first", "prompt – Unbekanntes fragt zuerst nach")}</option>
          </select>
        </div>
        {cfg.allowlist_mode === "prompt" && (
          <div id="allowlist-warn" className="settings-warn">
            {tr(
              "Prompt mode lets unregistered apps and URLs run after a voice confirmation. Keep strict if in doubt.",
              "Im Modus prompt laufen nicht eingetragene Apps und Adressen nach einer Bestätigung per Stimme. Im Zweifel bleib bei strict.",
            )}
          </div>
        )}
        <div className="settings-row">
          <label htmlFor="script-policy">{tr("Script policy", "Skript-Regel")}</label>
          <select
            id="script-policy"
            value={cfg.script_policy}
            onChange={(e) => set("script_policy", e.target.value as Config["script_policy"])}
            aria-describedby="script-policy-warn"
          >
            <option value="registered_only">
              {tr("registered only — no free-form shell from voice", "registered only – keine freien Shell-Befehle per Stimme")}
            </option>
            <option value="prompt">{tr("prompt — unknown scripts confirm first", "prompt – unbekannte Skripte fragen zuerst nach")}</option>
            <option value="off">{tr("off — scripts disabled", "off – Skripte ausgeschaltet")}</option>
          </select>
        </div>
        {cfg.script_policy === "prompt" && (
          <div id="script-policy-warn" className="settings-warn">
            {tr(
              "Unregistered scripts spoken aloud will run after a voice “yes”. This is the highest-risk surface — registered_only is the safe default.",
              "Nicht eingetragene, laut gesagte Skripte laufen nach einem „Ja“. Das ist das grösste Risiko – registered_only ist die sichere Standardeinstellung.",
            )}
          </div>
        )}
        <div className="settings-row">
          <label htmlFor="audit-log">{tr("Local audit log", "Lokales Aktionsprotokoll")}</label>
          <input
            id="audit-log"
            type="checkbox"
            checked={cfg.audit_log_enabled}
            onChange={(e) => set("audit_log_enabled", e.target.checked)}
            aria-describedby="audit-log-note"
          />
          <button type="button" onClick={() => void clearAuditLogNow()} disabled={!isTauri()}>
            {tr("Clear log", "Protokoll leeren")}
          </button>
          {auditLogStatus && <span className="settings-ok">{auditLogStatus}</span>}
        </div>
        <div id="audit-log-note" className="settings-note">
          {tr(
            <>
              Off by default (spec §11 no-history promise). When on, every executed action
              (timestamp, skill, action type, target, outcome) is appended to a local, rotating{" "}
              <code>audit.log</code> in the app data folder — never sent anywhere.
            </>,
            <>
              Standardmässig aus (JarvOS führt keinen Verlauf). Wenn an, wird jede ausgeführte Aktion
              (Zeit, Skill, Aktionstyp, Ziel, Ergebnis) an ein lokales, rotierendes <code>audit.log</code>{" "}
              im App-Datenordner angehängt – nie irgendwohin gesendet.
            </>,
          )}
        </div>
      </fieldset>

      {/* -------- Skills -------- */}
      <fieldset className="settings-section">
        {/* i18n-ignore */}
        <legend>Skills</legend>
        <div className="settings-row">
          <span className="settings-note">
            {tr(
              "Field reference, parameter and target rules, aliases, confirmation and worked examples:",
              "Felder, Regeln für Parameter und Ziele, Aliasse, Bestätigung und Beispiele (auf Englisch):",
            )}
          </span>
          <button type="button" onClick={() => setOpenDoc("skills")}>
            {tr("Skill reference", "Skill-Referenz")}
          </button>
        </div>
        <div className="settings-skill-list">
          {skills.map((s) => (
            <div key={s.id} className={`settings-skill${s.enabled ? "" : " disabled"}`}>
              <span className="name">{s.name}</span>
              <span className="kind">{kindLabel(s.action_type, tr)}</span>
              <span className="target" title={s.target}>
                {s.target}
              </span>
              {s.requires_confirmation && <span className="settings-warn">{tr("asks first", "fragt zuerst")}</span>}
              {!s.requires_confirmation && s.quiet && <span className="settings-note">{tr("quiet", "leise")}</span>}
              <button
                type="button"
                onClick={() =>
                  void persistSkills(skills.map((x) => (x.id === s.id ? { ...x, enabled: !x.enabled } : x)))
                }
              >
                {s.enabled ? tr("Disable", "Ausschalten") : tr("Enable", "Einschalten")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setDraft(toDraft(s));
                  setDraftError("");
                }}
              >
                {tr("Edit", "Bearbeiten")}
              </button>
              <button
                type="button"
                className="danger"
                onClick={() => void persistSkills(skills.filter((x) => x.id !== s.id))}
              >
                {tr("Remove", "Entfernen")}
              </button>
            </div>
          ))}
          {skills.length === 0 && (
            <div className="settings-note">
              {tr(
                "No skills yet — add one so JarvOS has something to do.",
                "Noch keine Skills – füge einen hinzu, damit JarvOS etwas zu tun hat.",
              )}
            </div>
          )}
        </div>
        {missingReadyMade.length > 0 && (
          <div className="settings-row">
            <span className="settings-note">
              {tr("Ready-made:", "Fertig dabei:")} {missingReadyMade.map((r) => r.name).join(", ")}.
            </span>
            <button type="button" onClick={addReadyMade}>
              {tr("Add ready-made skills", "Fertige Skills hinzufügen")}
            </button>
          </div>
        )}

        <h3 className="settings-subhead">{tr("Skill packs", "Skill-Pakete")}</h3>
        <div className="settings-note">
          {tr(
            "Ready-made sets of skills. A skill whose name or alias you already use is left out.",
            "Fertige Sets von Skills. Ein Skill, dessen Name oder Alias du schon nutzt, wird weggelassen.",
          )}
        </div>
        {BUILTIN_PACKS.filter((pack) => !pack.windowsOnly || /win/i.test(osLabel())).map((pack) => {
          const added = packAdded(pack, skills);
          const packName = tr(pack.name, pack.de.name);
          return (
            <div className="settings-row" key={pack.id}>
              <span className="settings-pack-name">
                <strong>{packName}</strong> — {tr(pack.description, pack.de.description)}:{" "}
                {pack.skills.map((p) => p.name).join(", ")}.
              </span>
              <button type="button" onClick={() => addBuiltinPack(pack)} disabled={added}>
                {added ? tr(`${packName} added`, `${packName} hinzugefügt`) : tr(`Add ${packName}`, `${packName} hinzufügen`)}
              </button>
            </div>
          );
        })}
        <div className="settings-row">
          <button type="button" onClick={() => void exportSkills()} disabled={skills.length === 0}>
            {tr("Export skills", "Skills exportieren")}
          </button>
          <button type="button" onClick={() => void importPack()}>
            {tr("Import skill pack", "Skill-Paket importieren")}
          </button>
          <input
            ref={packInputRef}
            className="settings-hidden-input"
            type="file"
            accept="application/json,.json"
            onChange={(e) => void onPackFileSelected(e)}
            aria-label={tr("Import JarvOS skill pack file", "JarvOS-Skill-Paket-Datei importieren")}
          />
        </div>
        <div className="settings-note">
          {tr(
            "Export writes all your skills to a file you can import on another computer or share. A shared file is someone else's: imported skills always ask before they run, and apps and scripts arrive switched off until you check and switch them on.",
            "Exportieren schreibt alle deine Skills in eine Datei, die du auf einem anderen Computer importieren oder weitergeben kannst. Eine geteilte Datei stammt von jemand anderem: Importierte Skills fragen immer, bevor sie laufen, und Apps und Skripte kommen ausgeschaltet an, bis du sie geprüft und eingeschaltet hast.",
          )}
        </div>
        {packPlan && (
          <div
            className="settings-pack-preview"
            role="group"
            aria-label={tr("Skill pack to import", "Zu importierendes Skill-Paket")}
          >
            <div>{packPreviewText(packPlan.plan, tr)}</div>
            <ul className="settings-pack-list">
              {packPlan.plan.add.map((s) => (
                <li key={s.id}>
                  <strong>{s.name}</strong> {actionLabel(s.action_type, tr)} <code>{s.target}</code>
                  {s.target.includes("{clipboard}")
                    ? tr(" — sends your clipboard text to this address", " – schickt den Text deiner Zwischenablage an diese Adresse")
                    : ""}
                </li>
              ))}
            </ul>
            {packPlan.plan.skipped.length > 0 && (
              <div className="settings-note">
                {tr("Left out:", "Weggelassen:")} {skippedText(packPlan.plan)}.
              </div>
            )}
            <div className="settings-row">
              <button type="button" onClick={confirmPack} disabled={packPlan.plan.add.length === 0}>
                {tr(
                  `Add ${packPlan.plan.add.length} ${packPlan.plan.add.length === 1 ? "skill" : "skills"}`,
                  `${packPlan.plan.add.length} ${packPlan.plan.add.length === 1 ? "Skill" : "Skills"} hinzufügen`,
                )}
              </button>
              <button type="button" onClick={() => setPackPlan(null)}>
                {tr("Cancel", "Abbrechen")}
              </button>
            </div>
          </div>
        )}
        {packMessage && (
          <div className={packMessage.ok ? "settings-note" : "settings-error"} role="status">
            {packMessage.text}
          </div>
        )}

        {draft === null ? (
          <button
            type="button"
            onClick={() => {
              setDraft(emptyDraft());
              setDraftError("");
            }}
          >
            {tr("Add skill", "Skill hinzufügen")}
          </button>
        ) : (
          <div>
            <div className="settings-row">
              {/* i18n-ignore */}
              <label htmlFor="sk-name">Name</label>
              <input
                id="sk-name"
                type="text"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                aria-describedby="skill-draft-error"
              />
            </div>
            <div className="settings-row">
              <label htmlFor="sk-desc">{tr("Trigger description (for the LLM)", "Beschreibung, wann er passt (für das Modell)")}</label>
              <input
                id="sk-desc"
                type="text"
                value={draft.description}
                placeholder={tr("e.g. Open my monitoring dashboard", "z. B. Öffne mein Monitoring-Dashboard")}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              />
            </div>
            <div className="settings-row">
              <label htmlFor="sk-aliases">{tr("Aliases (comma-separated)", "Aliasse (durch Kommas getrennt)")}</label>
              <input
                id="sk-aliases"
                type="text"
                value={draft.aliases}
                onChange={(e) => setDraft({ ...draft, aliases: e.target.value })}
                aria-describedby="skill-draft-error"
              />
            </div>
            <div className="settings-row">
              <label htmlFor="sk-type">{tr("Action type", "Aktionstyp")}</label>
              <select
                id="sk-type"
                value={draft.action_type}
                onChange={(e) => setDraft({ ...draft, action_type: e.target.value as ActionType })}
              >
                <option value="launch_app">{tr("launch_app — start a program", "launch_app – ein Programm starten")}</option>
                <option value="open_url">{tr("open_url — open a dashboard / URL", "open_url – ein Dashboard / eine Adresse öffnen")}</option>
                <option value="run_script">
                  {tr("run_script — run a registered script", "run_script – ein eingetragenes Skript ausführen")}
                </option>
              </select>
            </div>
            <div className="settings-row">
              <label htmlFor="sk-target">{tr("Target", "Ziel")}</label>
              <input
                id="sk-target"
                type="text"
                value={draft.target}
                placeholder={ // i18n-ignore: the start of an address; the other two are translated
                  draft.action_type === "open_url"
                    ? "https://…"
                    : draft.action_type === "run_script"
                      ? tr("powershell command or script path", "PowerShell-Befehl oder Pfad zum Skript")
                      : tr("app executable, e.g. notepad or C:\\…\\app.exe", "Programmdatei, z. B. notepad oder C:\\…\\app.exe")
                }
                onChange={(e) => setDraft({ ...draft, target: e.target.value })}
                aria-describedby="skill-draft-error"
              />
            </div>
            <div className="settings-row">
              <label htmlFor="sk-params">
                {tr("Parameters (one per line: name,type,required)", "Parameter (einer pro Zeile: name,type,required)")}
              </label>
              <textarea
                id="sk-params"
                rows={2}
                value={draft.parameters}
                // i18n-ignore: the format the field takes
                placeholder={"query,string,required"}
                onChange={(e) => setDraft({ ...draft, parameters: e.target.value })}
                aria-describedby="skill-draft-error"
              />
            </div>
            <div className="settings-row">
              <label htmlFor="sk-autonomy">{tr("When asked", "Auf Zuruf")}</label>
              <select
                id="sk-autonomy"
                value={draft.autonomy}
                onChange={(e) => setDraft({ ...draft, autonomy: e.target.value as Autonomy })}
              >
                <option value="ask">{tr("Ask me first (spoken yes or no)", "Zuerst fragen (Ja oder Nein sagen)")}</option>
                <option value="tell">{tr("Do it and say so", "Machen und Bescheid sagen")}</option>
                <option value="quiet">{tr("Do it quietly (no spoken reply)", "Still machen (keine gesprochene Antwort)")}</option>
              </select>
            </div>
            <div className="settings-row">
              <label htmlFor="sk-enabled">{tr("Enabled", "Eingeschaltet")}</label>
              <input
                id="sk-enabled"
                type="checkbox"
                checked={draft.enabled}
                onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
              />
            </div>
            {draftError && (
              <div id="skill-draft-error" className="settings-error">
                {draftError}
              </div>
            )}
            <div className="settings-row">
              <button type="button" onClick={saveDraft}>
                {tr("Save skill", "Skill speichern")}
              </button>
              <button type="button" onClick={() => setDraft(null)}>
                {tr("Cancel", "Abbrechen")}
              </button>
            </div>
          </div>
        )}
      </fieldset>

      {/* -------- World Monitor -------- */}
      <fieldset className="settings-section">
        {/* i18n-ignore: a brand name */}
        <legend>World Monitor</legend>
        <div className="settings-row">
          <button type="button" onClick={() => void openWorldMonitor()} aria-describedby="world-monitor-note world-monitor-error">
            {tr("Open World Monitor", "World Monitor öffnen")}
          </button>
        </div>
        {worldMonitorError && (
          <div id="world-monitor-error" className="settings-error">
            {worldMonitorError}
          </div>
        )}
        <div id="world-monitor-note" className="settings-note">
          {tr(
            "Third-party service, opens in your browser. Free for personal use only. Its privacy rules apply.",
            "Externer Dienst eines Drittanbieters, öffnet im Browser. Kostenlos nur für die private Nutzung. Es gelten dessen Datenschutzregeln.",
          )}
        </div>
      </fieldset>

      {/* -------- Accessibility -------- */}
      <fieldset className="settings-section">
        <legend>{tr("Accessibility", "Barrierefreiheit")}</legend>
        <div className="settings-row">
          <label htmlFor="reduced-motion">{tr("Reduced motion", "Weniger Bewegung")}</label>
          <select
            id="reduced-motion"
            value={cfg.reduced_motion_override}
            onChange={(e) => set("reduced_motion_override", e.target.value as Config["reduced_motion_override"])}
          >
            <option value="auto">{tr("auto — follow system setting", "auto – wie im System eingestellt")}</option>
            <option value="on">{tr("on — always reduce motion", "an – immer weniger Bewegung")}</option>
            <option value="off">{tr("off — full motion", "aus – volle Bewegung")}</option>
          </select>
        </div>
        <div className="settings-note">
          {tr(
            "State is never carried by color alone — each orb state pairs a motion signature with a text caption.",
            "Der Zustand hängt nie nur an der Farbe – jeder Zustand des Orbs hat eine eigene Bewegung und eine Beschriftung.",
          )}
        </div>
      </fieldset>

      {/* -------- Notifications -------- */}
      <fieldset className="settings-section">
        <legend>{tr("Notifications", "Mitteilungen")}</legend>
        <div className="settings-row">
          <label htmlFor="os-notifications">{tr("Notify on background errors", "Bei Fehlern im Hintergrund benachrichtigen")}</label>
          <input
            id="os-notifications"
            type="checkbox"
            checked={cfg.os_notifications}
            onChange={(e) => set("os_notifications", e.target.checked)}
            aria-describedby="os-notifications-note"
          />
        </div>
        <div id="os-notifications-note" className="settings-note">
          {tr(
            "A tray notification fires only when an action or the local model fails while the orb overlay isn't visible — e.g. a wake-word command that couldn't run.",
            "Eine Mitteilung kommt nur, wenn eine Aktion oder das lokale Modell scheitert, während der Orb nicht zu sehen ist – z. B. ein Befehl nach dem Weckwort, der nicht laufen konnte.",
          )}
        </div>
      </fieldset>

      {/* -------- Logging -------- */}
      <fieldset className="settings-section">
        <legend>{tr("Logging", "Protokoll")}</legend>
        <div className="settings-row">
          <label htmlFor="log-to-file">{tr("Write diagnostic log to file", "Diagnoseprotokoll in eine Datei schreiben")}</label>
          <input
            id="log-to-file"
            type="checkbox"
            checked={cfg.log_to_file}
            onChange={(e) => void onLogToFileChange(e.target.checked)}
            aria-describedby="log-to-file-note"
          />
          <button type="button" onClick={() => void revealLogFolderNow()} disabled={!isTauri()}>
            {tr("Reveal log folder", "Log-Ordner zeigen")}
          </button>
        </div>
        {logFolderError && <div className="settings-error">{logFolderError}</div>}
        <div id="log-to-file-note" className="settings-note">
          {tr(
            "Off by default. When on, failed actions and local-model errors (warn/error level) are appended to a local log file for troubleshooting — never sent anywhere. Distinct from the audit log above: this is engine diagnostics, not a record of what JarvOS did.",
            "Standardmässig aus. Wenn an, kommen gescheiterte Aktionen und Fehler des lokalen Modells (Stufe warn/error) zur Fehlersuche in eine lokale Log-Datei – nie irgendwohin gesendet. Anders als das Aktionsprotokoll oben: Das ist Diagnose der Technik, keine Liste dessen, was JarvOS getan hat.",
          )}
        </div>
      </fieldset>

      {/* -------- Backup -------- */}
      <fieldset className="settings-section">
        {/* i18n-ignore */}
        <legend>Backup</legend>
        <div className="settings-note">
          {tr(
            "Export your config and skills to a JSON file you control — the only way to back up JarvOS or move it to a new machine. Nothing leaves this device automatically.",
            "Exportiere deine Einstellungen und Skills in eine JSON-Datei, über die du bestimmst – der einzige Weg, JarvOS zu sichern oder auf einen neuen Computer zu bringen. Nichts verlässt dieses Gerät von selbst.",
          )}
        </div>
        <div className="settings-row">
          <button type="button" onClick={() => void exportBackup()}>
            {tr("Export backup…", "Backup exportieren…")}
          </button>
          <button type="button" onClick={() => void importBackup()}>
            {tr("Import backup…", "Backup importieren…")}
          </button>
          <input
            ref={fileInputRef}
            className="settings-hidden-input"
            type="file"
            accept="application/json,.json"
            onChange={(e) => void onImportFileSelected(e)}
            aria-label={tr("Import JarvOS backup file", "JarvOS-Backup-Datei importieren")}
          />
          {importStatus && <span className="settings-ok">{importStatus}</span>}
        </div>
        {importError && <div className="settings-error">{importError}</div>}
        {importFile && (
          <div>
            <div className="settings-warn">
              {tr(
                `This replaces your current config and ${skills.length} skill${skills.length === 1 ? "" : "s"} with ${importFile.skills.length} from the file. This can't be undone.`,
                `Das ersetzt deine jetzigen Einstellungen und ${skills.length} ${skills.length === 1 ? "Skill" : "Skills"} durch ${importFile.skills.length} aus der Datei. Das lässt sich nicht rückgängig machen.`,
              )}
            </div>
            <div className="settings-row">
              <button type="button" className="danger" onClick={() => void confirmImport()}>
                {tr("Confirm import", "Import bestätigen")}
              </button>
              <button type="button" onClick={() => setImportFile(null)}>
                {tr("Cancel", "Abbrechen")}
              </button>
            </div>
          </div>
        )}
      </fieldset>

      {/* -------- Reset -------- */}
      <fieldset className="settings-section">
        <legend>{tr("Reset", "Zurücksetzen")}</legend>
        {!resetConfirming ? (
          <div className="settings-row">
            <button type="button" className="danger" onClick={() => setResetConfirming(true)}>
              {tr("Reset to defaults", "Auf Standard zurücksetzen")}
            </button>
            {resetStatus && <span className="settings-ok">{resetStatus}</span>}
          </div>
        ) : (
          <div>
            <div className="settings-warn">
              {tr(
                "This restores every setting above to its factory default (JarvOS no longer starts when you sign in), removes a saved SignalForge API key, and replaces your skills with the three starter skills (Notepad, Calculator, File Explorer). Custom skills and any settings changes are lost — this can't be undone.",
                "Das setzt alle Einstellungen oben auf den Auslieferungszustand zurück (JarvOS startet nicht mehr beim Anmelden), entfernt einen gespeicherten SignalForge-API-Schlüssel und ersetzt deine Skills durch die drei Start-Skills (Notepad, Rechner, Explorer). Eigene Skills und alle geänderten Einstellungen gehen verloren – das lässt sich nicht rückgängig machen.",
              )}
            </div>
            <div className="settings-row">
              <button type="button" className="danger" onClick={() => void resetToDefaults()}>
                {tr("Confirm reset", "Zurücksetzen bestätigen")}
              </button>
              <button type="button" onClick={() => setResetConfirming(false)}>
                {tr("Cancel", "Abbrechen")}
              </button>
            </div>
          </div>
        )}
      </fieldset>

      {/* -------- Diagnostics -------- */}
      <fieldset className="settings-section">
        <legend>{tr("Diagnostics", "Diagnose")}</legend>
        <div className="settings-note">
          {tr(
            "Live checks for what JarvOS needs to run — Ollama, the selected model, microphone, and the speech/wake/TTS engines available in this runtime.",
            "Laufende Prüfung dessen, was JarvOS braucht – Ollama, das gewählte Modell, das Mikrofon und die Erkennung von Sprache und Weckwort sowie die Sprachausgabe.",
          )}
        </div>
        <ul className="settings-diag-list">
          {diagnostics.map((d) => (
            <li key={d.label} className="settings-diag-row">
              <span className={`settings-diag-dot ${d.ok ? "ok" : "bad"}`} aria-hidden="true" />
              <span className="settings-diag-label">{d.label}</span>
              <span className={d.ok ? "settings-ok" : "settings-error"}>{d.ok ? tr("OK", "In Ordnung") : tr("Issue", "Problem")}</span>
              {!d.ok && <span className="settings-diag-hint">{d.hint}</span>}
            </li>
          ))}
        </ul>
        <div className="settings-row">
          <button type="button" onClick={refreshDiagnostics}>
            {tr("Refresh", "Aktualisieren")}
          </button>
        </div>
      </fieldset>

      {/* -------- About -------- */}
      <fieldset className="settings-section">
        <legend>{tr("About", "Über JarvOS")}</legend>
        <div>
          {/* i18n-ignore: name and version */}
          <button type="button" className="settings-version" onClick={tapVersion}>
            JarvOS v{APP_VERSION}
          </button>
        </div>
        {cfg.dev_options && (
          <div className="settings-note">
            {tr(
              "Developer options are on. They are at the bottom of this page.",
              "Die Entwickleroptionen sind an. Sie stehen ganz unten auf dieser Seite.",
            )}
          </div>
        )}
        <div className="settings-note">
          {tr(
            "Local-first: speech recognition, reasoning and actions run on this machine, unless you switch on Claude. No telemetry, no chat log, no history. The only transcript ever shown is the transient command echo.",
            "Lokal zuerst: Spracherkennung, Verstehen und Aktionen laufen auf diesem Computer, ausser du schaltest Claude ein. Keine Telemetrie, kein Chatprotokoll, kein Verlauf. Das Gesagte erscheint nur kurz als Echo im Orb.",
          )}
          {!isTauri() &&
            tr(
              " You are viewing the browser preview; OS actions need the desktop app.",
              " Das ist die Browser-Vorschau; Aktionen auf dem Computer brauchen die Desktop-App.",
            )}
        </div>
        <div className="settings-note">
          {tr("Speech recognition engine:", "Spracherkennung:")} <strong>{sttEngineLabel()}</strong>.{" "}
          {sttEngine.kind === "local" &&
            tr(
              "Audio never leaves this machine — whisper.cpp runs entirely on-device (docs/STT.md).",
              "Der Ton verlässt diesen Computer nie – whisper.cpp läuft ganz auf dem Gerät (docs/STT.md).",
            )}
          {sttEngine.kind === "web-speech" &&
            tr(
              "Using this webview's built-in recognizer because no on-device engine is installed — see docs/STT.md to close that gap.",
              "JarvOS nutzt die eingebaute Erkennung dieser Webview, weil keine Erkennung auf dem Gerät installiert ist – siehe docs/STT.md, um das zu ändern.",
            )}
          {sttEngine.kind === "none" &&
            tr(
              "No speech recognizer is available in this webview — a typed command field appears instead of voice input.",
              "In dieser Webview gibt es keine Spracherkennung – statt der Spracheingabe erscheint ein Feld zum Tippen.",
            )}
        </div>
        <div className="settings-note">
          {tr("Spoken replies:", "Gesprochene Antworten:")} <strong>{ttsEngineLabel()}</strong>.{" "}
          {ttsEngineKind() === "os" &&
            tr(
              "Restricted to on-device voices only — networked voices are never selectable (docs/PRIVACY.md).",
              "Nur Stimmen auf dem Gerät – Stimmen aus dem Netz lassen sich nie wählen (docs/PRIVACY.md).",
            )}
          {ttsEngineKind() === "local" &&
            tr(
              "No offline OS voice is installed; using the bundled Piper fallback instead — still fully on-device (docs/TTS.md).",
              "Keine Offline-Systemstimme installiert; JarvOS nimmt das mitgelieferte Piper – auch das läuft ganz auf dem Gerät (docs/TTS.md).",
            )}
          {ttsEngineKind() === "none" &&
            tr(
              "No offline voice is available — spoken replies stay off rather than use a cloud voice.",
              "Keine Offline-Stimme vorhanden – gesprochene Antworten bleiben aus, statt eine Cloud-Stimme zu nutzen.",
            )}
        </div>
        <div className="settings-note">
          {tr(
            "The privacy policy, linked at the bottom of jarvos.app, says exactly what data JarvOS touches.",
            "Die Datenschutzerklärung, unten auf jarvos.app verlinkt, sagt genau, welche Daten JarvOS berührt.",
          )}
        </div>
        <div className="settings-note">
          {tr(
            <>
              JarvOS is licensed under the PolyForm Noncommercial License 1.0.0: free for personal use,
              study, research, hobby projects and noncommercial organizations. Using it for a business
              needs a commercial license: contact@helveticlabs.org. Third-party licenses (npm and Rust components, and the speech
              models the installer bundles) are under <strong>Third-party licenses</strong> below; the
              wake-word models are for non-commercial use only. The local model you select above is
              pulled by Ollama and carries its own license from its publisher, not listed there: review
              it before use, e.g.{" "}
              <code>ollama show {cfg.model_id || "<model>"} --license</code>.
            </>,
            <>
              JarvOS steht unter der PolyForm Noncommercial License 1.0.0: kostenlos für private Nutzung,
              Studium, Forschung, Hobbyprojekte und nicht kommerzielle Organisationen (z. B. gemeinnützige
              Vereine, Schulen, Behörden). Für die Nutzung in einem Unternehmen oder für bezahlte
              Kundenarbeit braucht es eine kommerzielle Lizenz: contact@helveticlabs.org. Lizenzen von Drittanbietern (npm- und Rust-Komponenten und die
              Sprachmodelle im Installer) stehen unten unter <strong>Lizenzen von Drittanbietern</strong>; die
              Weckwort-Modelle sind nur für nicht kommerzielle Nutzung. Das lokale Modell, das du oben wählst, lädt
              Ollama, und es hat eine eigene Lizenz seines Herausgebers, die dort nicht steht: Lies sie vor der
              Nutzung, z. B. mit <code>ollama show {cfg.model_id || "<model>"} --license</code>.
            </>,
          )}
        </div>
        <div className="settings-row">
          <button type="button" onClick={() => setOpenDoc("guide")}>
            {tr("User guide", "Anleitung (Englisch)")}
          </button>
          <button type="button" onClick={() => setOpenDoc("notice")}>
            {tr("Third-party licenses", "Lizenzen von Drittanbietern")}
          </button>
        </div>
        <div className="settings-row">
          <button type="button" onClick={() => void openIssues()} aria-describedby="issues-error">
            {tr("Report an issue (GitHub)", "Problem melden (GitHub)")}
          </button>
          <button type="button" onClick={() => void copyDiagnostics()}>
            {tr("Copy diagnostics", "Diagnose kopieren")}
          </button>
          {/* i18n-ignore: the legal document is English */}
          <button type="button" onClick={() => void openEula()} aria-describedby="eula-error">
            EULA
          </button>
          {diagStatus && <span className="settings-ok">{diagStatus}</span>}
        </div>
        {issuesError && (
          <div id="issues-error" className="settings-error">
            {issuesError}
          </div>
        )}
        {openDoc && (
          <Suspense fallback={null}>
            <DocViewer doc={openDoc} onClose={closeDoc} openLink={openDocLink} />
          </Suspense>
        )}
        {eulaError && (
          <div id="eula-error" className="settings-error">
            {eulaError}
          </div>
        )}
        <div className="settings-note">
          {tr(
            "Diagnostics copy version, OS, selected model and engine availability to your clipboard — nothing is sent automatically; paste it into the issue yourself.",
            "Die Diagnose kopiert Version, Betriebssystem, gewähltes Modell und die verfügbaren Erkennungen in deine Zwischenablage – nichts wird von selbst gesendet; füge sie selbst in die Meldung ein.",
          )}
        </div>

        {storeCopy === null ? null : storeCopy ? (
          <div className="settings-note" id="update-status">
            {tr("Updates come through the Microsoft Store.", "Updates kommen über den Microsoft Store.")}
          </div>
        ) : (
          <div className="settings-row">
            <button
              type="button"
              onClick={() => void checkUpdates()}
              disabled={!isTauri() || updateStatus.kind === "checking" || updateStatus.kind === "installing"}
              aria-describedby="update-status"
            >
              {tr("Check for updates", "Nach Updates suchen")}
            </button>
            <span id="update-status">
              {updateStatus.kind === "checking" && <span className="settings-note">{tr("Checking…", "Suche…")}</span>}
              {updateStatus.kind === "up-to-date" && (
                <span className="settings-ok">{tr("You're up to date.", "Du hast die neuste Version.")}</span>
              )}
              {updateStatus.kind === "installing" && (
                <span className="settings-note">
                  {tr("Downloading and installing — JarvOS will relaunch…", "Wird geladen und installiert – JarvOS startet neu…")}
                </span>
              )}
              {updateStatus.kind === "error" && (
                <span className="settings-error">
                  {updateStatus.message ||
                    (updateStatus.install
                      ? tr("Update install failed.", "Das Update liess sich nicht installieren.")
                      : tr("Update check failed.", "Die Suche nach Updates ist fehlgeschlagen."))}
                </span>
              )}
            </span>
          </div>
        )}
        {updateStatus.kind === "available" && (
          <div>
            <div className="settings-warn">
              {tr(
                `Version ${updateStatus.version} is available (you have v${APP_VERSION}).`,
                `Version ${updateStatus.version} ist da (du hast v${APP_VERSION}).`,
              )}
              {updateStatus.notes ? ` ${updateStatus.notes}` : ""}{" "}
              {tr("Installing relaunches JarvOS.", "Beim Installieren startet JarvOS neu.")}
            </div>
            <div className="settings-row">
              <button type="button" onClick={() => void installUpdateNow()}>
                {tr("Download & install", "Laden und installieren")}
              </button>
            </div>
          </div>
        )}
        {!isTauri() && (
          <div className="settings-note">{tr("Update checks need the desktop app.", "Die Suche nach Updates braucht die Desktop-App.")}</div>
        )}
      </fieldset>

      {/* -------- Developer options (hidden: tap the version 7 times) -------- */}
      {cfg.dev_options && (
        <fieldset className="settings-section">
          <legend>{tr("Developer options", "Entwickleroptionen")}</legend>
          <div className="settings-note">
            {tr(
              "For the owner of this JarvOS install. With the owner code, Claude can run through Claude Code on this computer, signed in to the owner's own Claude account, instead of an API key (Settings → Claude → Connect through).",
              "Für den Besitzer dieser JarvOS-Installation. Mit dem Besitzercode kann Claude statt über einen API-Schlüssel über Claude Code auf diesem Computer laufen, angemeldet mit dem eigenen Claude-Konto des Besitzers (Einstellungen → Claude → Verbinden über).",
            )}
          </div>
          <div className="settings-row">
            <label htmlFor="owner-code">{tr("Owner code", "Besitzercode")}</label>
            <input
              id="owner-code"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={claude.owner ? tr("unlocked", "entsperrt") : ""}
              value={ownerCodeInput}
              onChange={(e) => setOwnerCodeInput(e.target.value)}
              aria-describedby="owner-status"
            />
            <button type="button" onClick={() => void unlockOwner()} disabled={!ownerCodeInput.trim()}>
              {tr("Unlock", "Entsperren")}
            </button>
            <button type="button" onClick={() => void lockOwner()} disabled={!claude.owner}>
              {tr("Lock", "Sperren")}
            </button>
          </div>
          <div id="owner-status" className={devMessage && !devMessage.ok ? "settings-error" : "settings-note"}>
            {devMessage
              ? devMessage.text
              : claude.owner
                ? tr("The owner code is set on this computer.", "Der Besitzercode ist auf diesem Computer gesetzt.")
                : tr("Locked.", "Gesperrt.")}
          </div>
          <h3 className="settings-subhead">{tr("Custom connection", "Eigene Verbindung")}</h3>
          <div className="settings-note">
            {tr(
              'Your own service, answering JarvOS\'s small connection format (docs/CONNECTOR.md). Then say "briefing", "what\'s waiting for me", "approve number one" or "tell the team to …". JarvOS asks before it passes anything on or decides. What you say for these goes to that address; the key goes nowhere else and is never shown again. Hiding the developer options turns the connection off until you show them again.',
              "Dein eigener Dienst, der das kleine Verbindungsformat von JarvOS beantwortet (docs/CONNECTOR.md). Sag dann „Briefing“, „was wartet auf mich“, „genehmige Nummer eins“ oder „sag dem Team, …“. JarvOS fragt, bevor es etwas weitergibt oder entscheidet. Was du dafür sagst, geht an diese Adresse; der Schlüssel geht nirgendwo sonst hin und wird nie wieder angezeigt. Blendest du die Entwickleroptionen aus, ist die Verbindung aus, bis du sie wieder einblendest.",
            )}
          </div>
          <div className="settings-row">
            <label htmlFor="connector-name">{tr("Name you say", "Name, den du sagst")}</label>
            <input
              id="connector-name"
              type="text"
              maxLength={40}
              placeholder={cfg.connector_name || tr("the company", "die Firma")}
              value={connectorDraft.name}
              onChange={(e) => setConnectorDraft({ ...connectorDraft, name: e.target.value })}
            />
          </div>
          <div className="settings-row">
            <label htmlFor="connector-url">{tr("Address", "Adresse")}</label>
            <input
              id="connector-url"
              type="url"
              autoComplete="off"
              spellCheck={false}
              // i18n-ignore
              placeholder={connector.base ?? "https://…"}
              value={connectorDraft.base}
              onChange={(e) => setConnectorDraft({ ...connectorDraft, base: e.target.value })}
            />
          </div>
          <div className="settings-row">
            <label htmlFor="connector-key">{tr("Key", "Schlüssel")}</label>
            <input
              id="connector-key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={connector.base ? tr("a key is saved", "ein Schlüssel ist gespeichert") : ""}
              value={connectorDraft.key}
              onChange={(e) => setConnectorDraft({ ...connectorDraft, key: e.target.value })}
              aria-describedby="connector-status"
            />
            <button
              type="button"
              onClick={() => void saveConnector()}
              disabled={!connectorDraft.base.trim() || !connectorDraft.key.trim()}
            >
              {tr("Save connection", "Verbindung speichern")}
            </button>
            <button type="button" onClick={() => void removeConnector()} disabled={!connector.base}>
              {tr("Remove connection", "Verbindung entfernen")}
            </button>
          </div>
          <div
            id="connector-status"
            className={connectorMessage && !connectorMessage.ok ? "settings-error" : "settings-note"}
          >
            {connectorMessage
              ? connectorMessage.text
              : connector.base
                ? tr(
                    `Connected to ${connector.base} as “${cfg.connector_name}”. A new address needs the key again.`,
                    `Verbunden mit ${connector.base} als „${cfg.connector_name}“. Eine neue Adresse braucht den Schlüssel noch einmal.`,
                  )
                : tr("No connection saved.", "Keine Verbindung gespeichert.")}
          </div>
          <div className="settings-row">
            <button type="button" onClick={() => void hideDevOptions()}>
              {tr("Hide developer options", "Entwickleroptionen ausblenden")}
            </button>
          </div>
        </fieldset>
      )}
    </div>
  );
}
