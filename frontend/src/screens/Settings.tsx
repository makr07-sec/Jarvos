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
import { startLang, voiceText } from "../i18n/voice";
import type { DocId } from "../docs/docs";
import { type Autonomy, emptyDraft, type SkillDraft, skillToDraft, toDraft, validateDraft } from "../skills/draft";
import {
  ACTION_LABEL,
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

// The source repository is private, so links for users go to the public downloads repository.
const ISSUES_URL = "https://github.com/makr07-sec/jarvos-downloads/issues";
const EULA_URL = "https://github.com/makr07-sec/jarvos-downloads/blob/main/EULA.md";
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
    `STT engine: ${sttEngineLabel()}`,
    `TTS engine: ${ttsEngineLabel()}`,
    wakeLine,
  ].join("\n");
}
const LANGUAGES = [
  { id: "en", label: "English" },
  { id: "de", label: "Deutsch" },
  { id: "auto", label: "English + Deutsch (detected for each command)" },
  { id: "fr", label: "Français (speech only, replies in English)" },
  { id: "it", label: "Italiano (speech only, replies in English)" },
];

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
function validateBackupConfig(raw: unknown): Config | { error: string } {
  if (typeof raw !== "object" || raw === null) {
    return { error: "Backup is missing its config section." };
  }
  const r = raw as Record<string, unknown>;
  for (const key of CONFIG_STRING_KEYS) {
    if (typeof r[key] !== "string") return { error: `config.${key} must be a string.` };
  }
  for (const key of CONFIG_BOOL_KEYS) {
    if (typeof r[key] !== "boolean") return { error: `config.${key} must be a boolean.` };
  }
  if (!ALLOWLIST_MODES.includes(r.allowlist_mode as AllowlistMode)) {
    return { error: `config.allowlist_mode must be one of ${ALLOWLIST_MODES.join(", ")}.` };
  }
  if (!SCRIPT_POLICIES.includes(r.script_policy as ScriptPolicy)) {
    return { error: `config.script_policy must be one of ${SCRIPT_POLICIES.join(", ")}.` };
  }
  if (!REDUCED_MOTION_MODES.includes(r.reduced_motion_override as ReducedMotionOverride)) {
    return { error: `config.reduced_motion_override must be one of ${REDUCED_MOTION_MODES.join(", ")}.` };
  }
  if (r.rewrite_hotkey !== undefined && typeof r.rewrite_hotkey !== "string") {
    return { error: "config.rewrite_hotkey must be a string." };
  }
  // Backups from before the rewrite hotkey existed simply leave it off; an
  // unknown Claude setting reads as off (normalizeConfig).
  return normalizeConfig({ ...DEFAULT_CONFIG, ...r });
}

function parseBackup(raw: unknown): Backup | { error: string } {
  if (typeof raw !== "object" || raw === null) {
    return { error: "That file isn't a JarvOS backup." };
  }
  const obj = raw as Record<string, unknown>;
  const config = validateBackupConfig(obj.config);
  if ("error" in config) return config;
  if (!Array.isArray(obj.skills)) {
    return { error: "Backup is missing its skills list." };
  }
  const skills: Skill[] = [];
  for (let i = 0; i < obj.skills.length; i++) {
    const draft = skillToDraft(obj.skills[i], i);
    if ("error" in draft) return draft;
    const { skill, error } = validateDraft(draft, skills);
    if (error || !skill) return { error: `Skill "${draft.name}": ${error ?? "invalid."}` };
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
  const [updateStatus, setUpdateStatus] = useState<
    | { kind: "idle" }
    | { kind: "checking" }
    | { kind: "up-to-date" }
    | { kind: "available"; version: string; notes?: string }
    | { kind: "installing" }
    | { kind: "error"; message: string }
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
      .catch(() => {
        setModelError(`Can't reach Ollama at ${OLLAMA_BASE_URL} — is it running? (ollama serve)`);
        setOllamaStatus("unreachable");
      });
  };

  const getOllama = async () => {
    setModelError("");
    const res = await dispatchAction("open_url", OLLAMA_DOWNLOAD_URL);
    if (!res.ok) setModelError(`Couldn't open ${OLLAMA_DOWNLOAD_URL}: ${res.error ?? ""}`.trim());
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
      setWakeError("Wake word must be at least 3 characters.");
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
        setHotkeyError(`Couldn't bind ${combo}: ${String(err)}`);
      });
  };

  const bindRewriteHotkey = (combo: string) => {
    setRewriteHotkeyError("");
    applyRewriteHotkey(combo)
      .then(() => void persist({ ...cfg, rewrite_hotkey: combo }))
      .catch((err: unknown) => {
        setRewriteHotkeyError(`Couldn't bind ${combo || "the rewrite hotkey"}: ${String(err)}`);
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
      setInboxMessage({ ok: true, text: "API key saved on this computer." });
    } catch (e) {
      setInboxMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

  const removeInboxKey = async () => {
    setInboxMessage(null);
    try {
      await inboxClearKey();
      setInboxKeySet(false);
      setInboxMessage({ ok: true, text: "API key removed." });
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
      setClaudeMessage({ ok: true, text: "API key saved on this computer." });
    } catch (e) {
      setClaudeMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

  const removeClaudeKey = async () => {
    setClaudeMessage(null);
    try {
      await claudeClearKey();
      setClaude(await claudeStatus());
      setClaudeMessage({ ok: true, text: "API key removed." });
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
      setDevMessage({ ok: true, text: "Owner code accepted." });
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
      setDevMessage({ ok: true, text: "Owner code removed from this computer." });
    } catch (e) {
      setDevMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };

  const saveConnector = async () => {
    setConnectorMessage(null);
    const name = connectorDraft.name.trim() || cfg.connector_name || "my service";
    try {
      await connectorSet(connectorDraft.base, connectorDraft.key);
      await persist({ ...cfg, connector_name: name.slice(0, 40) });
      setConnector(await connectorStatus());
      setConnectorDraft({ name: "", base: "", key: "" });
      setConnectorMessage({ ok: true, text: `Saved. Say "briefing" or "what's waiting for me" to try it.` });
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
      setConnectorMessage({ ok: true, text: "Connection removed from this computer." });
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
      setMicError(e instanceof Error ? e.message : "Mic test failed.");
    }
  };

  const testVoice = () => {
    const lang = startLang(cfg.language, navigator.language);
    speak(lang === "de" ? "Hallo – hier ist JarvOS." : "Hello — this is JarvOS.", cfg.tts_voice, voiceText(lang).locale);
  };

  const testWakeWord = () => {
    if (!wakeWordAvailable() || !wakeSupport?.supported || !wakeSupport.modelInstalled) return;
    setWakeTest("listening… say the wake word");
    const listener = startWakeWordListener(cfg.wake_word, cfg.language, () => {
      setWakeTest("✓ heard it");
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
    const { skill, error } = validateDraft(draft, others);
    if (error || !skill) {
      setDraftError(error ?? "Invalid skill.");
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
      ? `Added ${count} ${count === 1 ? "skill" : "skills"} from ${from}.`
      : `Nothing added from ${from}.`;
    try {
      if (count) await persistSkills([...skills, ...plan.add]);
      setPackMessage({ ok: true, text: plan.skipped.length ? `${added} Left out: ${skippedText(plan)}.` : added });
    } catch (e) {
      setPackMessage({ ok: false, text: `Couldn't save the skills: ${String(e)}` });
    }
  };

  const addBuiltinPack = (pack: SkillPack) => void addPlanned(planBuiltinPack(pack, skills), pack.name);

  const exportSkills = async () => {
    setPackMessage(null);
    try {
      await saveJsonFile(packFileText(skills), `jarvos-skills-${new Date().toISOString().slice(0, 10)}.json`);
    } catch (e) {
      setPackMessage({ ok: false, text: `Couldn't save the file: ${String(e)}` });
    }
  };

  const loadPackText = (text: string) => {
    setPackMessage(null);
    const plan = planPackFile(text, skills);
    if ("error" in plan) {
      setPackPlan(null);
      setPackMessage({ ok: false, text: plan.error });
      return;
    }
    setPackPlan({ plan, text });
  };

  const packReadFailed = (e: unknown) => {
    setPackPlan(null);
    setPackMessage({ ok: false, text: `Couldn't read that file: ${String(e)}` });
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
      setPackMessage({ ok: false, text: "That file is too big for a skill pack." });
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
    const plan = planPackFile(packPlan.text, skills);
    setPackPlan(null);
    if ("error" in plan) {
      setPackMessage({ ok: false, text: plan.error });
      return;
    }
    void addPlanned(plan, `“${plan.name}”`);
  };

  const openIssues = async () => {
    setIssuesError("");
    const res = await dispatchAction("open_url", ISSUES_URL);
    if (!res.ok) setIssuesError(res.error ?? "Couldn't open the issues page.");
  };

  const [openDoc, setOpenDoc] = useState<DocId | null>(null);
  const closeDoc = useCallback(() => setOpenDoc(null), []);
  const openDocLink = useCallback((url: string) => dispatchAction("open_url", url), []);

  const openEula = async () => {
    setEulaError("");
    const res = await dispatchAction("open_url", EULA_URL);
    if (!res.ok) setEulaError(res.error ?? "Couldn't open the EULA.");
  };

  const checkUpdates = async () => {
    setUpdateStatus({ kind: "checking" });
    try {
      const update = await checkForUpdate();
      setUpdateStatus(
        update
          ? { kind: "available", version: update.version, notes: update.notes }
          : { kind: "up-to-date" },
      );
    } catch (e) {
      setUpdateStatus({ kind: "error", message: e instanceof Error ? e.message : "Update check failed." });
    }
  };

  const installUpdateNow = async () => {
    setUpdateStatus({ kind: "installing" });
    try {
      await installUpdate();
      // installUpdate() relaunches the app on success — nothing left to do here.
    } catch (e) {
      setUpdateStatus({ kind: "error", message: e instanceof Error ? e.message : "Update install failed." });
    }
  };

  const copyDiagnostics = async () => {
    try {
      await navigator.clipboard.writeText(buildDiagnostics(cfg, wakeSupport));
      setDiagStatus("Copied.");
    } catch (e) {
      setDiagStatus(e instanceof Error ? e.message : "Couldn't copy diagnostics.");
    }
    clearTimeout(diagTimer.current);
    diagTimer.current = setTimeout(() => setDiagStatus(""), 2000);
  };

  const clearAuditLogNow = async () => {
    try {
      await clearAuditLog();
      setAuditLogStatus("Cleared.");
    } catch (e) {
      setAuditLogStatus(e instanceof Error ? e.message : "Couldn't clear the audit log.");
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
      setLogFolderError(e instanceof Error ? e.message : "Couldn't open the log folder.");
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
    setResetStatus("Reset to defaults.");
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
      setImportError("That file isn't valid JSON.");
      return;
    }
    const result = parseBackup(parsed);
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
        `The rewrite hotkey from the backup couldn't be bound and was turned off: ${String(err)}`,
      );
    }
    setImportFile(null);
    setImportStatus("Imported.");
    clearTimeout(importTimer.current);
    importTimer.current = setTimeout(() => setImportStatus(""), 2000);
  };

  const missingMic =
    cfg.mic_device_id !== "" && inputs.length > 0 && !inputs.some((d) => d.deviceId === cfg.mic_device_id);

  const showOnboarding = !cfg.onboarding_completed;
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
      setOnboardingMicError(e instanceof Error ? e.message : "Mic test failed.");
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
      label: "Ollama reachable",
      ok: ollamaStatus === "ok",
      hint: `Can't reach Ollama at ${OLLAMA_BASE_URL} — start it with "ollama serve".`,
    },
    {
      label: "Selected model installed",
      ok: cfg.model_id !== "" && models.includes(cfg.model_id),
      hint:
        cfg.model_id === ""
          ? "No model selected — pick one in the Model section above."
          : ollamaStatus !== "ok"
            ? "Can't verify while Ollama is unreachable."
            : `"${cfg.model_id}" isn't pulled locally — run "ollama pull ${cfg.model_id}".`,
    },
    {
      label: "Microphone device present",
      ok: inputs.length > 0,
      hint: "No input device detected — plug in a microphone and click Refresh (check OS privacy settings if one is connected).",
    },
    {
      label: `Speech-to-text engine (${sttEngineLabel()})`,
      ok: sttEngine.available,
      hint: "No on-device or browser speech recognizer available — a typed command field is used instead of voice input.",
    },
    {
      label: "Wake word",
      ok: wakeWordAvailable() && !!wakeSupport?.supported && !!wakeSupport.modelInstalled,
      hint: !wakeWordAvailable()
        ? "The on-device wake-word engine only runs in the desktop app — use the global hotkey to summon JarvOS here."
        : !wakeSupport?.supported
          ? `"${cfg.wake_word}" isn't a phrase this engine supports — pick one of: ${(wakeSupport?.candidates ?? []).join(", ")}.`
          : `Model for "${cfg.wake_word}" isn't installed — see docs/WAKEWORD.md, then use the global hotkey meanwhile.`,
    },
    {
      label: `Text-to-speech (${ttsEngineLabel()})`,
      ok: ttsEngineKind() !== "none",
      hint: !ttsAvailable()
        ? "speechSynthesis isn't available in this webview — spoken replies are silently skipped."
        : "No offline OS voice and no local Piper fallback installed — see docs/TTS.md, or spoken replies stay off.",
    },
    {
      label: "Desktop runtime (Tauri)",
      ok: isTauri(),
      hint: "Running in the browser preview — OS actions (launch app, run script) need the desktop app; open URL still works here.",
    },
  ];

  return (
    <div className="settings-root">
      <h1>JarvOS Settings</h1>
      <div className="settings-sub">
        Everything runs on this machine.{" "}
        <span className="settings-ok" role="status" aria-live="polite">
          {saved ? "Saved." : ""}
        </span>
      </div>

      {/* -------- First-run guided setup (spec: single stepper flow, gates on completion) -------- */}
      {showOnboarding && (
        <OnboardingStepper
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
            modelSize: RECOMMENDED_MODEL.size,
            pulling: pull.busy,
            pullText: pullProgressText(RECOMMENDED_MODEL.label, pull.progress),
            pullPercent,
            pullError: pull.error,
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
        <legend>Activation</legend>
        <div className="settings-row">
          <label htmlFor="wake-word">Wake word</label>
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
            Test wake word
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
            The on-device wake-word engine runs only in the desktop app — this preview has no
            equivalent; use the global hotkey to summon JarvOS here.
          </div>
        )}
        {wakeWordAvailable() && wakeSupport && !wakeSupport.supported && (
          <div id="wake-word-unsupported-note" className="settings-error">
            The on-device engine recognizes a fixed set of trained phrases, not arbitrary text —
            “{cfg.wake_word}” isn't one of them. Supported: {wakeSupport.candidates.join(", ")}.
            Use one of those, or rely on the global hotkey.
          </div>
        )}
        {wakeWordAvailable() && wakeSupport?.supported && !wakeSupport.modelInstalled && (
          <div id="wake-word-uninstalled-note" className="settings-warn">
            The model for “{cfg.wake_word}” isn't installed yet — see <code>docs/WAKEWORD.md</code>.
            The global hotkey works in the meantime.
          </div>
        )}
        <div className="settings-row">
          <label htmlFor="wake-enabled">Wake word enabled</label>
          <input
            id="wake-enabled"
            type="checkbox"
            checked={cfg.wake_word_enabled}
            onChange={(e) => set("wake_word_enabled", e.target.checked)}
            aria-describedby="wake-licence-note"
          />
        </div>
        <div id="wake-licence-note" className="settings-note">
          The wake-word models are licensed for non-commercial use only (CC BY-NC-SA 4.0). For
          commercial use, switch the wake word off and summon JarvOS with the global hotkey.
        </div>
        <div className="settings-row">
          <label htmlFor="hotkey">Global hotkey</label>
          <input
            id="hotkey"
            type="text"
            readOnly
            value={capturingHotkey ? "press a key combination…" : cfg.hotkey}
            onFocus={() => setCapturingHotkey(true)}
            onBlur={() => setCapturingHotkey(false)}
            onKeyDown={onHotkeyCapture}
            aria-describedby="hotkey-note hotkey-error"
          />
          <span id="hotkey-note" className="settings-note">
            click, then press the new combination (needs a modifier)
          </span>
        </div>
        {hotkeyError && (
          <div id="hotkey-error" className="settings-error">
            {hotkeyError}
          </div>
        )}
        <div className="settings-row">
          <label htmlFor="ptt">Push-to-talk (hold hotkey)</label>
          <input
            id="ptt"
            type="checkbox"
            checked={cfg.push_to_talk}
            onChange={(e) => set("push_to_talk", e.target.checked)}
          />
        </div>
        <div className="settings-row">
          <label htmlFor="rewrite-hotkey">Rewrite-selection hotkey</label>
          <input
            id="rewrite-hotkey"
            type="text"
            readOnly
            value={capturingRewrite ? "press a key combination…" : cfg.rewrite_hotkey || "off"}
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
            Turn off
          </button>
        </div>
        <div id="rewrite-hotkey-note" className="settings-note">
          Off by default. Select text in any app, press this combination, and the local model
          rewrites it in place; text and images on your clipboard are put back afterwards (other
          formats, such as copied files, are not). JarvOS sends the text only to your local model. Do not
          use it in a terminal: the copy step sends Ctrl+C, which stops the running program.
          Stay in the same window until it finishes. On macOS, allow JarvOS under Privacy
          &amp; Security, Accessibility.
        </div>
        {rewriteHotkeyError && (
          <div id="rewrite-hotkey-error" className="settings-error">
            {rewriteHotkeyError}
          </div>
        )}
        {autostartOn !== null && (
          <>
            <div className="settings-row">
              <label htmlFor="autostart">Start JarvOS when I sign in to Windows</label>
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
              Off by default. When on, JarvOS starts in the tray as you sign in, without opening a
              window, so the wake word and hotkey work right away. Only your Windows account is
              affected; Task Manager → Startup apps can switch it off too.
            </div>
            {autostartError && <div className="settings-error">{autostartError}</div>}
          </>
        )}
      </fieldset>

      {/* -------- SignalForge inbox -------- */}
      <fieldset className="settings-section">
        <legend>SignalForge inbox</legend>
        <div className="settings-note">
          Say &quot;remember that ...&quot; or &quot;remind me to ...&quot; and JarvOS adds the
          note to your SignalForge inbox. It goes online only once you give it a key (like Claude
          below, and the update check). In SignalForge open Settings, then API Keys,
          create a key and paste it here. The key stays on this computer in a file only you can
          read; it is not part of settings backups.
        </div>
        <div className="settings-row">
          <label htmlFor="inbox-key">SignalForge API key</label>
          <input
            id="inbox-key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={inboxKeySet ? "a key is saved" : "sf_live_..."}
            value={inboxKeyInput}
            onChange={(e) => setInboxKeyInput(e.target.value)}
            aria-describedby="inbox-status"
          />
          <button type="button" onClick={() => void saveInboxKey()} disabled={!inboxKeyInput.trim()}>
            Save key
          </button>
          <button type="button" onClick={() => void removeInboxKey()} disabled={!inboxKeySet}>
            Remove key
          </button>
        </div>
        <div id="inbox-status" className={inboxMessage && !inboxMessage.ok ? "settings-error" : "settings-note"}>
          {inboxMessage ? inboxMessage.text : inboxKeySet ? "A key is saved." : "No key saved yet."}
        </div>
        <div className="settings-row">
          <label htmlFor="notes-search">Search and read out my notes</label>
          <input
            id="notes-search"
            type="checkbox"
            checked={cfg.notes_search}
            onChange={(e) => set("notes_search", e.target.checked)}
            aria-describedby="notes-search-note"
          />
        </div>
        <div id="notes-search-note" className="settings-note">
          Off by default. When on, &quot;what do my notes say about ...&quot; sends the topic words to
          SignalForge with the key above and reads the best matching notes aloud, so anyone nearby
          hears them. Notes locked with a PIN are never read out or named.
        </div>
      </fieldset>

      {/* -------- Audio & Voice -------- */}
      <fieldset className="settings-section">
        <legend>Audio &amp; Voice</legend>
        <div className="settings-row">
          <label htmlFor="mic">Microphone</label>
          <select
            id="mic"
            value={cfg.mic_device_id}
            onChange={(e) => set("mic_device_id", e.target.value)}
            aria-describedby="mic-missing-warn mic-error"
          >
            <option value="">System default</option>
            {inputs.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || `Microphone ${d.deviceId.slice(0, 6)}`}
              </option>
            ))}
          </select>
          <button type="button" onClick={() => void testMic()}>
            Test mic
          </button>
          {micLevel >= 0 && (
            <div className="settings-level-bar">
              <div style={{ width: `${Math.round(micLevel * 100)}%` }} />
            </div>
          )}
        </div>
        {missingMic && (
          <div id="mic-missing-warn" className="settings-warn">
            The saved microphone is unplugged — using the system default until it returns.
          </div>
        )}
        {micError && (
          <div id="mic-error" className="settings-error">
            {micError}
          </div>
        )}
        <div className="settings-row">
          <label htmlFor="output">Output device</label>
          <select id="output" value={cfg.output_device_id} onChange={(e) => set("output_device_id", e.target.value)}>
            <option value="">System default</option>
            {outputs.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || `Output ${d.deviceId.slice(0, 6)}`}
              </option>
            ))}
          </select>
        </div>
        <div className="settings-row">
          <label htmlFor="language">Language</label>
          <select
            id="language"
            value={cfg.language}
            onChange={(e) => set("language", e.target.value)}
            aria-describedby="language-note"
          >
            {LANGUAGES.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
          <span id="language-note" className="settings-note">
            {cfg.language === "auto"
              ? sttEngine.kind === "local"
                ? "JarvOS hears whether you speak English or German and answers in the same language, with a German system voice when one is installed (without one, German replies are shown, not spoken)."
                : "JarvOS answers in the language of each command. This speech recognizer can't tell the languages apart: it listens in your system language, and JarvOS guesses from the words."
              : "The language JarvOS listens in and answers in. With English + Deutsch it detects the language of each command."}
          </span>
        </div>
        <div className="settings-row">
          <label htmlFor="tts-on">Spoken replies (TTS)</label>
          <input
            id="tts-on"
            type="checkbox"
            checked={cfg.tts_enabled}
            onChange={(e) => set("tts_enabled", e.target.checked)}
          />
        </div>
        <div className="settings-row">
          <label htmlFor="voice">Voice</label>
          <select id="voice" value={cfg.tts_voice} onChange={(e) => set("tts_voice", e.target.value)}>
            <option value="">System default</option>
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
            Test voice
          </button>
        </div>
        {ttsAvailable() && !hasOfflineVoice() && ttsEngineKind() === "local" && (
          <p className="settings-note">
            No offline OS voice is installed — using the bundled Piper fallback instead.
            JarvOS never uses a cloud voice.
          </p>
        )}
        {ttsAvailable() && !hasOfflineVoice() && ttsEngineKind() === "none" && (
          <p className="settings-note">
            No offline voice is installed — spoken replies are disabled. JarvOS never
            uses a cloud voice; install a Windows voice pack (Settings → Time &amp; Language
            → Speech) to enable TTS, or see docs/TTS.md for the optional local fallback.
          </p>
        )}
      </fieldset>

      {/* -------- Model -------- */}
      <fieldset className="settings-section">
        <legend>Model</legend>
        <div className="settings-row">
          <label htmlFor="model">Local model (Ollama)</label>
          <select
            id="model"
            value={cfg.model_id}
            onChange={(e) => set("model_id", e.target.value)}
            aria-describedby="model-error model-not-installed model-note"
          >
            <option value="">— select a model —</option>
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
            {cfg.model_id && !models.includes(cfg.model_id) && (
              <option value={cfg.model_id}>{cfg.model_id} (not installed)</option>
            )}
          </select>
          <button type="button" onClick={refreshModels}>
            Refresh
          </button>
        </div>
        {modelError && (
          <div id="model-error" className="settings-error">
            {modelError}
          </div>
        )}
        {!modelError && cfg.model_id && !models.includes(cfg.model_id) && (
          <div id="model-not-installed" className="settings-error">
            “{cfg.model_id}” isn't present locally — pull it first (ollama pull {cfg.model_id}).
          </div>
        )}
        {!showOnboarding && (ollamaStatus === "unreachable" || (ollamaStatus === "ok" && models.length === 0)) && (
          <div className="settings-row">
            {ollamaStatus === "unreachable" ? (
              <button type="button" onClick={() => void getOllama()}>
                Get Ollama
              </button>
            ) : (
              <button type="button" onClick={() => void pullRecommendedModel()} disabled={pull.busy}>
                Download {RECOMMENDED_MODEL.label} ({RECOMMENDED_MODEL.size})
              </button>
            )}
          </div>
        )}
        {pull.busy && !showOnboarding && (
          <div className="settings-note" role="status">
            {pullProgressText(RECOMMENDED_MODEL.label, pull.progress)}
          </div>
        )}
        {pull.error && !showOnboarding && <div className="settings-error">{pull.error}</div>}
        <div id="model-note" className="settings-note">
          Intent resolution runs against your local Ollama instance ({OLLAMA_BASE_URL}) using
          structured output. Nothing leaves this machine unless you switch on Claude below.
        </div>
      </fieldset>

      {/* -------- Claude (opt-in reasoning core) -------- */}
      <fieldset className="settings-section">
        <legend>Claude</legend>
        <div className="settings-note">
          Optional. Claude can take requests the local model can&apos;t handle and answer questions
          (&quot;how far away is the moon?&quot;). It never runs anything itself: every action still goes
          through your skills and the permission rules below. While Claude is on, what you said
          and your skill list go to Anthropic, and Anthropic bills your own API key for it.
        </div>
        <div className="settings-row">
          <label htmlFor="claude-mode">Use Claude</label>
          <select
            id="claude-mode"
            value={cfg.claude_mode}
            onChange={(e) => set("claude_mode", e.target.value as ClaudeMode)}
            aria-describedby="claude-mode-note"
          >
            <option value="off">Off</option>
            <option value="fallback">When the local model can&apos;t help</option>
            <option value="always">For every request</option>
          </select>
        </div>
        <div id="claude-mode-note" className="settings-note">
          {cfg.claude_mode === "off" && "Off: everything stays on this computer."}
          {cfg.claude_mode === "fallback" &&
            "The local model goes first. Claude gets the request only when the local model finds no match, has to ask back, or isn't running."}
          {cfg.claude_mode === "always" && "Claude handles every request. The local model isn't needed."}
        </div>
        {viaClaudeCode ? (
          <div className="settings-note">
            Claude runs through Claude Code on this computer, signed in to your own Claude
            account. No API key is used.
          </div>
        ) : (
          <>
            <div className="settings-row">
              <label htmlFor="claude-key">Anthropic API key</label>
              <input
                id="claude-key"
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder={claude.key_set ? "a key is saved" : "sk-ant-..."}
                value={claudeKeyInput}
                onChange={(e) => setClaudeKeyInput(e.target.value)}
                aria-describedby="claude-key-status"
              />
              <button type="button" onClick={() => void saveClaudeKey()} disabled={!claudeKeyInput.trim()}>
                Save Anthropic key
              </button>
              <button type="button" onClick={() => void removeClaudeKey()} disabled={!claude.key_set}>
                Remove Anthropic key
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
                  ? "A key is saved."
                  : cfg.claude_mode !== "off"
                    ? "Claude is on, but no Anthropic key is saved yet, so requests for Claude will fail."
                    : "No Anthropic key saved yet."}
            </div>
            <div className="settings-note">
              Create a key in the Anthropic Console under API keys. It stays on this computer in a
              file only you can read; it is not part of settings backups.
            </div>
          </>
        )}
        {cfg.dev_options && (
          <div className="settings-row">
            <label htmlFor="claude-via">Connect through</label>
            <select
              id="claude-via"
              value={cfg.claude_via}
              onChange={(e) => set("claude_via", e.target.value as ClaudeVia)}
              aria-describedby="claude-via-note"
            >
              <option value="api_key">My Anthropic API key</option>
              <option value="claude_code" disabled={!claude.owner}>
                Claude Code on this computer (owner only)
              </option>
            </select>
          </div>
        )}
        {cfg.dev_options && (
          <div id="claude-via-note" className="settings-note">
            {claude.owner
              ? "Claude Code uses the owner's own Claude sign-in on this computer."
              : "The Claude Code option needs the owner code under Developer options."}
          </div>
        )}
      </fieldset>

      {/* -------- Permissions & Safety -------- */}
      <fieldset className="settings-section">
        <legend>Permissions &amp; Safety</legend>
        <div className="settings-row">
          <label htmlFor="allowlist">Allowlist mode</label>
          <select
            id="allowlist"
            value={cfg.allowlist_mode}
            onChange={(e) => set("allowlist_mode", e.target.value as Config["allowlist_mode"])}
            aria-describedby="allowlist-warn"
          >
            <option value="strict">strict — only registered skills run</option>
            <option value="prompt">prompt — unknown actions ask first</option>
          </select>
        </div>
        {cfg.allowlist_mode === "prompt" && (
          <div id="allowlist-warn" className="settings-warn">
            Prompt mode lets unregistered apps and URLs run after a voice confirmation. Keep strict
            if in doubt.
          </div>
        )}
        <div className="settings-row">
          <label htmlFor="script-policy">Script policy</label>
          <select
            id="script-policy"
            value={cfg.script_policy}
            onChange={(e) => set("script_policy", e.target.value as Config["script_policy"])}
            aria-describedby="script-policy-warn"
          >
            <option value="registered_only">registered only — no free-form shell from voice</option>
            <option value="prompt">prompt — unknown scripts confirm first</option>
            <option value="off">off — scripts disabled</option>
          </select>
        </div>
        {cfg.script_policy === "prompt" && (
          <div id="script-policy-warn" className="settings-warn">
            Unregistered scripts spoken aloud will run after a voice “yes”. This is the highest-risk
            surface — registered_only is the safe default.
          </div>
        )}
        <div className="settings-row">
          <label htmlFor="audit-log">Local audit log</label>
          <input
            id="audit-log"
            type="checkbox"
            checked={cfg.audit_log_enabled}
            onChange={(e) => set("audit_log_enabled", e.target.checked)}
            aria-describedby="audit-log-note"
          />
          <button type="button" onClick={() => void clearAuditLogNow()} disabled={!isTauri()}>
            Clear log
          </button>
          {auditLogStatus && <span className="settings-ok">{auditLogStatus}</span>}
        </div>
        <div id="audit-log-note" className="settings-note">
          Off by default (spec §11 no-history promise). When on, every executed action
          (timestamp, skill, action type, target, outcome) is appended to a local, rotating{" "}
          <code>audit.log</code> in the app data folder — never sent anywhere.
        </div>
      </fieldset>

      {/* -------- Skills -------- */}
      <fieldset className="settings-section">
        <legend>Skills</legend>
        <div className="settings-row">
          <span className="settings-note">
            Field reference, parameter and target rules, aliases, confirmation and worked examples:
          </span>
          <button type="button" onClick={() => setOpenDoc("skills")}>
            Skill reference
          </button>
        </div>
        <div className="settings-skill-list">
          {skills.map((s) => (
            <div key={s.id} className={`settings-skill${s.enabled ? "" : " disabled"}`}>
              <span className="name">{s.name}</span>
              <span className="kind">{s.action_type.replace("_", " ")}</span>
              <span className="target" title={s.target}>
                {s.target}
              </span>
              {s.requires_confirmation && <span className="settings-warn">asks first</span>}
              {!s.requires_confirmation && s.quiet && <span className="settings-note">quiet</span>}
              <button
                type="button"
                onClick={() =>
                  void persistSkills(skills.map((x) => (x.id === s.id ? { ...x, enabled: !x.enabled } : x)))
                }
              >
                {s.enabled ? "Disable" : "Enable"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setDraft(toDraft(s));
                  setDraftError("");
                }}
              >
                Edit
              </button>
              <button
                type="button"
                className="danger"
                onClick={() => void persistSkills(skills.filter((x) => x.id !== s.id))}
              >
                Remove
              </button>
            </div>
          ))}
          {skills.length === 0 && (
            <div className="settings-note">No skills yet — add one so JarvOS has something to do.</div>
          )}
        </div>
        {missingReadyMade.length > 0 && (
          <div className="settings-row">
            <span className="settings-note">
              Ready-made: {missingReadyMade.map((r) => r.name).join(", ")}.
            </span>
            <button type="button" onClick={addReadyMade}>
              Add ready-made skills
            </button>
          </div>
        )}

        <h3 className="settings-subhead">Skill packs</h3>
        <div className="settings-note">
          Ready-made sets of skills. A skill whose name or alias you already use is left out.
        </div>
        {BUILTIN_PACKS.filter((pack) => !pack.windowsOnly || /win/i.test(osLabel())).map((pack) => {
          const added = packAdded(pack, skills);
          return (
            <div className="settings-row" key={pack.id}>
              <span className="settings-pack-name">
                <strong>{pack.name}</strong> — {pack.description}: {pack.skills.map((p) => p.name).join(", ")}.
              </span>
              <button type="button" onClick={() => addBuiltinPack(pack)} disabled={added}>
                {added ? `${pack.name} added` : `Add ${pack.name}`}
              </button>
            </div>
          );
        })}
        <div className="settings-row">
          <button type="button" onClick={() => void exportSkills()} disabled={skills.length === 0}>
            Export skills
          </button>
          <button type="button" onClick={() => void importPack()}>
            Import skill pack
          </button>
          <input
            ref={packInputRef}
            className="settings-hidden-input"
            type="file"
            accept="application/json,.json"
            onChange={(e) => void onPackFileSelected(e)}
            aria-label="Import JarvOS skill pack file"
          />
        </div>
        <div className="settings-note">
          Export writes all your skills to a file you can import on another computer or share. A
          shared file is someone else&apos;s: imported skills always ask before they run, and
          apps and scripts arrive switched off until you check and switch them on.
        </div>
        {packPlan && (
          <div className="settings-pack-preview" role="group" aria-label="Skill pack to import">
            <div>
              “{packPlan.plan.name}” adds {packPlan.plan.add.length} {packPlan.plan.add.length === 1 ? "skill" : "skills"}.
              They ask before they run
              {packPlan.plan.switchedOff > 0
                ? `; ${packPlan.plan.switchedOff} that ${packPlan.plan.switchedOff === 1 ? "opens an app or runs a script arrives" : "open apps or run scripts arrive"} switched off`
                : ""}
              .
            </div>
            <ul className="settings-pack-list">
              {packPlan.plan.add.map((s) => (
                <li key={s.id}>
                  <strong>{s.name}</strong> {ACTION_LABEL[s.action_type]} <code>{s.target}</code>
                  {s.target.includes("{clipboard}") ? " — sends your clipboard text to this address" : ""}
                </li>
              ))}
            </ul>
            {packPlan.plan.skipped.length > 0 && (
              <div className="settings-note">Left out: {skippedText(packPlan.plan)}.</div>
            )}
            <div className="settings-row">
              <button type="button" onClick={confirmPack} disabled={packPlan.plan.add.length === 0}>
                Add {packPlan.plan.add.length} {packPlan.plan.add.length === 1 ? "skill" : "skills"}
              </button>
              <button type="button" onClick={() => setPackPlan(null)}>
                Cancel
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
            Add skill
          </button>
        ) : (
          <div>
            <div className="settings-row">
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
              <label htmlFor="sk-desc">Trigger description (for the LLM)</label>
              <input
                id="sk-desc"
                type="text"
                value={draft.description}
                placeholder="e.g. Open my monitoring dashboard"
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              />
            </div>
            <div className="settings-row">
              <label htmlFor="sk-aliases">Aliases (comma-separated)</label>
              <input
                id="sk-aliases"
                type="text"
                value={draft.aliases}
                onChange={(e) => setDraft({ ...draft, aliases: e.target.value })}
                aria-describedby="skill-draft-error"
              />
            </div>
            <div className="settings-row">
              <label htmlFor="sk-type">Action type</label>
              <select
                id="sk-type"
                value={draft.action_type}
                onChange={(e) => setDraft({ ...draft, action_type: e.target.value as ActionType })}
              >
                <option value="launch_app">launch_app — start a program</option>
                <option value="open_url">open_url — open a dashboard / URL</option>
                <option value="run_script">run_script — run a registered script</option>
              </select>
            </div>
            <div className="settings-row">
              <label htmlFor="sk-target">Target</label>
              <input
                id="sk-target"
                type="text"
                value={draft.target}
                placeholder={
                  draft.action_type === "open_url"
                    ? "https://…"
                    : draft.action_type === "run_script"
                      ? "powershell command or script path"
                      : "app executable, e.g. notepad or C:\\…\\app.exe"
                }
                onChange={(e) => setDraft({ ...draft, target: e.target.value })}
                aria-describedby="skill-draft-error"
              />
            </div>
            <div className="settings-row">
              <label htmlFor="sk-params">Parameters (one per line: name,type,required)</label>
              <textarea
                id="sk-params"
                rows={2}
                value={draft.parameters}
                placeholder={"query,string,required"}
                onChange={(e) => setDraft({ ...draft, parameters: e.target.value })}
                aria-describedby="skill-draft-error"
              />
            </div>
            <div className="settings-row">
              <label htmlFor="sk-autonomy">When asked</label>
              <select
                id="sk-autonomy"
                value={draft.autonomy}
                onChange={(e) => setDraft({ ...draft, autonomy: e.target.value as Autonomy })}
              >
                <option value="ask">Ask me first (spoken yes or no)</option>
                <option value="tell">Do it and say so</option>
                <option value="quiet">Do it quietly (no spoken reply)</option>
              </select>
            </div>
            <div className="settings-row">
              <label htmlFor="sk-enabled">Enabled</label>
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
                Save skill
              </button>
              <button type="button" onClick={() => setDraft(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </fieldset>

      {/* -------- Accessibility -------- */}
      <fieldset className="settings-section">
        <legend>Accessibility</legend>
        <div className="settings-row">
          <label htmlFor="reduced-motion">Reduced motion</label>
          <select
            id="reduced-motion"
            value={cfg.reduced_motion_override}
            onChange={(e) => set("reduced_motion_override", e.target.value as Config["reduced_motion_override"])}
          >
            <option value="auto">auto — follow system setting</option>
            <option value="on">on — always reduce motion</option>
            <option value="off">off — full motion</option>
          </select>
        </div>
        <div className="settings-note">
          State is never carried by color alone — each orb state pairs a motion signature with a
          text caption.
        </div>
      </fieldset>

      {/* -------- Notifications -------- */}
      <fieldset className="settings-section">
        <legend>Notifications</legend>
        <div className="settings-row">
          <label htmlFor="os-notifications">Notify on background errors</label>
          <input
            id="os-notifications"
            type="checkbox"
            checked={cfg.os_notifications}
            onChange={(e) => set("os_notifications", e.target.checked)}
            aria-describedby="os-notifications-note"
          />
        </div>
        <div id="os-notifications-note" className="settings-note">
          A tray notification fires only when an action or the local model fails while the orb
          overlay isn't visible — e.g. a wake-word command that couldn't run.
        </div>
      </fieldset>

      {/* -------- Logging -------- */}
      <fieldset className="settings-section">
        <legend>Logging</legend>
        <div className="settings-row">
          <label htmlFor="log-to-file">Write diagnostic log to file</label>
          <input
            id="log-to-file"
            type="checkbox"
            checked={cfg.log_to_file}
            onChange={(e) => void onLogToFileChange(e.target.checked)}
            aria-describedby="log-to-file-note"
          />
          <button type="button" onClick={() => void revealLogFolderNow()} disabled={!isTauri()}>
            Reveal log folder
          </button>
        </div>
        {logFolderError && <div className="settings-error">{logFolderError}</div>}
        <div id="log-to-file-note" className="settings-note">
          Off by default. When on, failed actions and local-model errors (warn/error level) are
          appended to a local log file for troubleshooting — never sent anywhere. Distinct from
          the audit log above: this is engine diagnostics, not a record of what JarvOS did.
        </div>
      </fieldset>

      {/* -------- Backup -------- */}
      <fieldset className="settings-section">
        <legend>Backup</legend>
        <div className="settings-note">
          Export your config and skills to a JSON file you control — the only way to back up
          JarvOS or move it to a new machine. Nothing leaves this device automatically.
        </div>
        <div className="settings-row">
          <button type="button" onClick={() => void exportBackup()}>
            Export backup…
          </button>
          <button type="button" onClick={() => void importBackup()}>
            Import backup…
          </button>
          <input
            ref={fileInputRef}
            className="settings-hidden-input"
            type="file"
            accept="application/json,.json"
            onChange={(e) => void onImportFileSelected(e)}
            aria-label="Import JarvOS backup file"
          />
          {importStatus && <span className="settings-ok">{importStatus}</span>}
        </div>
        {importError && <div className="settings-error">{importError}</div>}
        {importFile && (
          <div>
            <div className="settings-warn">
              This replaces your current config and {skills.length} skill
              {skills.length === 1 ? "" : "s"} with {importFile.skills.length} from the file. This
              can't be undone.
            </div>
            <div className="settings-row">
              <button type="button" className="danger" onClick={() => void confirmImport()}>
                Confirm import
              </button>
              <button type="button" onClick={() => setImportFile(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </fieldset>

      {/* -------- Reset -------- */}
      <fieldset className="settings-section">
        <legend>Reset</legend>
        {!resetConfirming ? (
          <div className="settings-row">
            <button type="button" className="danger" onClick={() => setResetConfirming(true)}>
              Reset to defaults
            </button>
            {resetStatus && <span className="settings-ok">{resetStatus}</span>}
          </div>
        ) : (
          <div>
            <div className="settings-warn">
              This restores every setting above to its factory default (JarvOS no longer starts
              when you sign in), removes a saved SignalForge API key, and replaces your skills with the three starter skills (Notepad, Calculator, File Explorer). Custom skills
              and any settings changes are lost — this can't be undone.
            </div>
            <div className="settings-row">
              <button type="button" className="danger" onClick={() => void resetToDefaults()}>
                Confirm reset
              </button>
              <button type="button" onClick={() => setResetConfirming(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </fieldset>

      {/* -------- Diagnostics -------- */}
      <fieldset className="settings-section">
        <legend>Diagnostics</legend>
        <div className="settings-note">
          Live checks for what JarvOS needs to run — Ollama, the selected model, microphone, and
          the speech/wake/TTS engines available in this runtime.
        </div>
        <ul className="settings-diag-list">
          {diagnostics.map((d) => (
            <li key={d.label} className="settings-diag-row">
              <span className={`settings-diag-dot ${d.ok ? "ok" : "bad"}`} aria-hidden="true" />
              <span className="settings-diag-label">{d.label}</span>
              <span className={d.ok ? "settings-ok" : "settings-error"}>{d.ok ? "OK" : "Issue"}</span>
              {!d.ok && <span className="settings-diag-hint">{d.hint}</span>}
            </li>
          ))}
        </ul>
        <div className="settings-row">
          <button type="button" onClick={refreshDiagnostics}>
            Refresh
          </button>
        </div>
      </fieldset>

      {/* -------- About -------- */}
      <fieldset className="settings-section">
        <legend>About</legend>
        <div>
          <button type="button" className="settings-version" onClick={tapVersion}>
            JarvOS v{APP_VERSION}
          </button>
        </div>
        {cfg.dev_options && (
          <div className="settings-note">Developer options are on. They are at the bottom of this page.</div>
        )}
        <div className="settings-note">
          Local-first: speech recognition, reasoning and actions run on this machine, unless you
          switch on Claude. No telemetry, no chat log, no history. The only transcript ever shown is the transient
          command echo.
          {!isTauri() && " You are viewing the browser preview; OS actions need the desktop app."}
        </div>
        <div className="settings-note">
          Speech recognition engine: <strong>{sttEngineLabel()}</strong>.{" "}
          {sttEngine.kind === "local" &&
            "Audio never leaves this machine — whisper.cpp runs entirely on-device (docs/STT.md)."}
          {sttEngine.kind === "web-speech" &&
            "Using this webview's built-in recognizer because no on-device engine is installed — see docs/STT.md to close that gap."}
          {sttEngine.kind === "none" &&
            "No speech recognizer is available in this webview — a typed command field appears instead of voice input."}
        </div>
        <div className="settings-note">
          Spoken replies: <strong>{ttsEngineLabel()}</strong>.{" "}
          {ttsEngineKind() === "os" &&
            "Restricted to on-device voices only — networked voices are never selectable (docs/PRIVACY.md)."}
          {ttsEngineKind() === "local" &&
            "No offline OS voice is installed; using the bundled Piper fallback instead — still fully on-device (docs/TTS.md)."}
          {ttsEngineKind() === "none" &&
            "No offline voice is available — spoken replies stay off rather than use a cloud voice."}
        </div>
        <div className="settings-note">The privacy policy, linked at the bottom of jarvos.app, says exactly what data JarvOS touches.</div>
        <div className="settings-note">
          JarvOS is MIT-licensed. Third-party licenses (npm and Rust components, and the speech
          models the installer bundles) are under <strong>Third-party licenses</strong> below; the
          wake-word models are for non-commercial use only. The local model you select above is
          pulled by Ollama and carries its own license from its publisher, not listed there: review
          it before use, e.g.{" "}
          <code>ollama show {cfg.model_id || "<model>"} --license</code>.
        </div>
        <div className="settings-row">
          <button type="button" onClick={() => setOpenDoc("guide")}>
            User guide
          </button>
          <button type="button" onClick={() => setOpenDoc("notice")}>
            Third-party licenses
          </button>
        </div>
        <div className="settings-row">
          <button type="button" onClick={() => void openIssues()} aria-describedby="issues-error">
            Report an issue (GitHub)
          </button>
          <button type="button" onClick={() => void copyDiagnostics()}>
            Copy diagnostics
          </button>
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
          Diagnostics copy version, OS, selected model and engine availability to your clipboard —
          nothing is sent automatically; paste it into the issue yourself.
        </div>

        <div className="settings-row">
          <button
            type="button"
            onClick={() => void checkUpdates()}
            disabled={!isTauri() || updateStatus.kind === "checking" || updateStatus.kind === "installing"}
            aria-describedby="update-status"
          >
            Check for updates
          </button>
          <span id="update-status">
            {updateStatus.kind === "checking" && <span className="settings-note">Checking…</span>}
            {updateStatus.kind === "up-to-date" && <span className="settings-ok">You're up to date.</span>}
            {updateStatus.kind === "installing" && (
              <span className="settings-note">Downloading and installing — JarvOS will relaunch…</span>
            )}
            {updateStatus.kind === "error" && <span className="settings-error">{updateStatus.message}</span>}
          </span>
        </div>
        {updateStatus.kind === "available" && (
          <div>
            <div className="settings-warn">
              Version {updateStatus.version} is available (you have v{APP_VERSION}).
              {updateStatus.notes ? ` ${updateStatus.notes}` : ""} Installing relaunches JarvOS.
            </div>
            <div className="settings-row">
              <button type="button" onClick={() => void installUpdateNow()}>
                Download &amp; install
              </button>
            </div>
          </div>
        )}
        {!isTauri() && <div className="settings-note">Update checks need the desktop app.</div>}
      </fieldset>

      {/* -------- Developer options (hidden: tap the version 7 times) -------- */}
      {cfg.dev_options && (
        <fieldset className="settings-section">
          <legend>Developer options</legend>
          <div className="settings-note">
            For the owner of this JarvOS install. With the owner code, Claude can run through
            Claude Code on this computer, signed in to the owner&apos;s own Claude account, instead of
            an API key (Settings → Claude → Connect through).
          </div>
          <div className="settings-row">
            <label htmlFor="owner-code">Owner code</label>
            <input
              id="owner-code"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={claude.owner ? "unlocked" : ""}
              value={ownerCodeInput}
              onChange={(e) => setOwnerCodeInput(e.target.value)}
              aria-describedby="owner-status"
            />
            <button type="button" onClick={() => void unlockOwner()} disabled={!ownerCodeInput.trim()}>
              Unlock
            </button>
            <button type="button" onClick={() => void lockOwner()} disabled={!claude.owner}>
              Lock
            </button>
          </div>
          <div id="owner-status" className={devMessage && !devMessage.ok ? "settings-error" : "settings-note"}>
            {devMessage ? devMessage.text : claude.owner ? "The owner code is set on this computer." : "Locked."}
          </div>
          <h3 className="settings-subhead">Custom connection</h3>
          <div className="settings-note">
            Your own service, answering JarvOS&apos;s small connection format (docs/CONNECTOR.md).
            Then say &quot;briefing&quot;, &quot;what&apos;s waiting for me&quot;, &quot;approve number one&quot; or
            &quot;tell the team to …&quot;. JarvOS asks before it passes anything on or decides. What
            you say for these goes to that address; the key goes nowhere else and is never shown
            again. Hiding the developer options turns the connection off until you show them
            again.
          </div>
          <div className="settings-row">
            <label htmlFor="connector-name">Name you say</label>
            <input
              id="connector-name"
              type="text"
              maxLength={40}
              placeholder={cfg.connector_name || "the company"}
              value={connectorDraft.name}
              onChange={(e) => setConnectorDraft({ ...connectorDraft, name: e.target.value })}
            />
          </div>
          <div className="settings-row">
            <label htmlFor="connector-url">Address</label>
            <input
              id="connector-url"
              type="url"
              autoComplete="off"
              spellCheck={false}
              placeholder={connector.base ?? "https://…"}
              value={connectorDraft.base}
              onChange={(e) => setConnectorDraft({ ...connectorDraft, base: e.target.value })}
            />
          </div>
          <div className="settings-row">
            <label htmlFor="connector-key">Key</label>
            <input
              id="connector-key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={connector.base ? "a key is saved" : ""}
              value={connectorDraft.key}
              onChange={(e) => setConnectorDraft({ ...connectorDraft, key: e.target.value })}
              aria-describedby="connector-status"
            />
            <button
              type="button"
              onClick={() => void saveConnector()}
              disabled={!connectorDraft.base.trim() || !connectorDraft.key.trim()}
            >
              Save connection
            </button>
            <button type="button" onClick={() => void removeConnector()} disabled={!connector.base}>
              Remove connection
            </button>
          </div>
          <div
            id="connector-status"
            className={connectorMessage && !connectorMessage.ok ? "settings-error" : "settings-note"}
          >
            {connectorMessage
              ? connectorMessage.text
              : connector.base
                ? `Connected to ${connector.base} as “${cfg.connector_name}”. A new address needs the key again.`
                : "No connection saved."}
          </div>
          <div className="settings-row">
            <button type="button" onClick={() => void hideDevOptions()}>
              Hide developer options
            </button>
          </div>
        </fieldset>
      )}
    </div>
  );
}
