// Settings — deliberately a conventional, clean functional window (spec §6.5:
// "the orb is the product; do not invest design effort here").

import { useCallback, useEffect, useRef, useState } from "react";
import type { ActionType, Config, Skill, SkillParameter } from "../types";
import { DEFAULT_CONFIG } from "../types";
import {
  applyHotkey,
  isTauri,
  loadConfig,
  loadSkills,
  notifySettingsChanged,
  ollamaListModels,
  saveConfig,
  saveSkills,
  OLLAMA_BASE_URL,
} from "../platform/platform";
import { listAudioDevices, startMicMonitor } from "../audio/mic";
import { listVoices, speak, ttsAvailable } from "../audio/tts";
import { startWakeWordListener, wakeWordAvailable } from "../audio/wakeword";
import { sttEngine } from "../audio/stt";

const APP_VERSION = "0.1.0";
const LANGUAGES = [
  { id: "en", label: "English" },
  { id: "de", label: "Deutsch" },
  { id: "fr", label: "Français" },
  { id: "it", label: "Italiano" },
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

interface SkillDraft {
  id: string;
  name: string;
  description: string;
  aliases: string;
  action_type: ActionType;
  target: string;
  parameters: string;
  requires_confirmation: boolean;
  enabled: boolean;
}

function toDraft(s: Skill): SkillDraft {
  return {
    id: s.id,
    name: s.name,
    description: s.description,
    aliases: s.aliases.join(", "),
    action_type: s.action_type,
    target: s.target,
    parameters: s.parameters.map((p) => `${p.name},${p.type},${p.required ? "required" : "optional"}`).join("\n"),
    requires_confirmation: s.requires_confirmation,
    enabled: s.enabled,
  };
}

function emptyDraft(): SkillDraft {
  return {
    id: "",
    name: "",
    description: "",
    aliases: "",
    action_type: "launch_app",
    target: "",
    parameters: "",
    requires_confirmation: false,
    enabled: true,
  };
}

function parseParameters(text: string): SkillParameter[] | string {
  const out: SkillParameter[] = [];
  for (const line of text.split("\n").map((l) => l.trim()).filter(Boolean)) {
    const [name, type = "string", req = "optional"] = line.split(",").map((p) => p.trim());
    if (!name) return `Parameter line "${line}" needs a name.`;
    if (!["string", "number", "boolean"].includes(type)) {
      return `Parameter "${name}": type must be string, number or boolean.`;
    }
    out.push({ name, type: type as SkillParameter["type"], required: req === "required" });
  }
  return out;
}

function validateDraft(draft: SkillDraft, others: Skill[]): { skill?: Skill; error?: string } {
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
      requires_confirmation: draft.requires_confirmation,
      enabled: draft.enabled,
    },
  };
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
  const [micLevel, setMicLevel] = useState(-1);
  const [micError, setMicError] = useState("");
  const [wakeTest, setWakeTest] = useState("");
  const [draft, setDraft] = useState<SkillDraft | null>(null);
  const [draftError, setDraftError] = useState("");
  const savedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    void loadConfig().then(setCfg);
    void loadSkills().then(setSkills);
    void listAudioDevices().then((d) => {
      setInputs(d.inputs);
      setOutputs(d.outputs);
    });
    const loadVoiceNames = () => setVoices(listVoices().map((v) => v.name));
    loadVoiceNames();
    if (ttsAvailable()) window.speechSynthesis.onvoiceschanged = loadVoiceNames;
    refreshModels();
  }, []);

  const refreshModels = () => {
    setModelError("");
    ollamaListModels()
      .then(setModels)
      .catch(() =>
        setModelError(`Can't reach Ollama at ${OLLAMA_BASE_URL} — is it running? (ollama serve)`),
      );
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
    speak("Hello — this is JarvOS.", cfg.tts_voice, cfg.language);
  };

  const testWakeWord = () => {
    if (!wakeWordAvailable()) return;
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

  const missingMic =
    cfg.mic_device_id !== "" && inputs.length > 0 && !inputs.some((d) => d.deviceId === cfg.mic_device_id);

  return (
    <div className="settings-root">
      <h1>JarvOS Settings</h1>
      <div className="settings-sub">
        Everything runs on this machine. {saved && <span className="settings-ok">Saved.</span>}
      </div>

      {/* -------- Activation -------- */}
      <section className="settings-section">
        <h2>Activation</h2>
        <div className="settings-row">
          <label htmlFor="wake-word">Wake word</label>
          <input
            id="wake-word"
            type="text"
            value={cfg.wake_word}
            onChange={(e) => set("wake_word", e.target.value.toLowerCase())}
          />
          <button type="button" onClick={testWakeWord} disabled={!wakeWordAvailable() || !cfg.wake_word_enabled}>
            Test wake word
          </button>
          {wakeTest && <span className="settings-ok">{wakeTest}</span>}
        </div>
        {wakeError && <div className="settings-error">{wakeError}</div>}
        {!wakeWordAvailable() && (
          <div className="settings-note">
            This webview has no on-device speech recognizer — wake word is unavailable here; use the
            global hotkey to summon JarvOS.
          </div>
        )}
        <div className="settings-row">
          <label htmlFor="wake-enabled">Wake word enabled</label>
          <input
            id="wake-enabled"
            type="checkbox"
            checked={cfg.wake_word_enabled}
            onChange={(e) => set("wake_word_enabled", e.target.checked)}
          />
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
          />
          <span className="settings-note">click, then press the new combination (needs a modifier)</span>
        </div>
        {hotkeyError && <div className="settings-error">{hotkeyError}</div>}
        <div className="settings-row">
          <label htmlFor="ptt">Push-to-talk (hold hotkey)</label>
          <input
            id="ptt"
            type="checkbox"
            checked={cfg.push_to_talk}
            onChange={(e) => set("push_to_talk", e.target.checked)}
          />
        </div>
      </section>

      {/* -------- Audio & Voice -------- */}
      <section className="settings-section">
        <h2>Audio &amp; Voice</h2>
        <div className="settings-row">
          <label htmlFor="mic">Microphone</label>
          <select id="mic" value={cfg.mic_device_id} onChange={(e) => set("mic_device_id", e.target.value)}>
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
          <div className="settings-warn">
            The saved microphone is unplugged — using the system default until it returns.
          </div>
        )}
        {micError && <div className="settings-error">{micError}</div>}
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
          <select id="language" value={cfg.language} onChange={(e) => set("language", e.target.value)}>
            {LANGUAGES.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
          <span className="settings-note">DE/FR/IT speech support is post-MVP; the setting carries through.</span>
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
          <button type="button" onClick={testVoice} disabled={!ttsAvailable() || !cfg.tts_enabled}>
            Test voice
          </button>
        </div>
      </section>

      {/* -------- Model -------- */}
      <section className="settings-section">
        <h2>Model</h2>
        <div className="settings-row">
          <label htmlFor="model">Local model (Ollama)</label>
          <select id="model" value={cfg.model_id} onChange={(e) => set("model_id", e.target.value)}>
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
        {modelError && <div className="settings-error">{modelError}</div>}
        {!modelError && cfg.model_id && !models.includes(cfg.model_id) && (
          <div className="settings-error">
            “{cfg.model_id}” isn't present locally — pull it first (ollama pull {cfg.model_id}).
          </div>
        )}
        <div className="settings-note">
          Intent resolution runs against your local Ollama instance ({OLLAMA_BASE_URL}) using
          structured output. Nothing leaves this machine.
        </div>
      </section>

      {/* -------- Permissions & Safety -------- */}
      <section className="settings-section">
        <h2>Permissions &amp; Safety</h2>
        <div className="settings-row">
          <label htmlFor="allowlist">Allowlist mode</label>
          <select
            id="allowlist"
            value={cfg.allowlist_mode}
            onChange={(e) => set("allowlist_mode", e.target.value as Config["allowlist_mode"])}
          >
            <option value="strict">strict — only registered skills run</option>
            <option value="prompt">prompt — unknown actions ask first</option>
          </select>
        </div>
        {cfg.allowlist_mode === "prompt" && (
          <div className="settings-warn">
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
          >
            <option value="registered_only">registered only — no free-form shell from voice</option>
            <option value="prompt">prompt — unknown scripts confirm first</option>
            <option value="off">off — scripts disabled</option>
          </select>
        </div>
        {cfg.script_policy === "prompt" && (
          <div className="settings-warn">
            Unregistered scripts spoken aloud will run after a voice “yes”. This is the highest-risk
            surface — registered_only is the safe default.
          </div>
        )}
      </section>

      {/* -------- Skills -------- */}
      <section className="settings-section">
        <h2>Skills</h2>
        <div className="settings-skill-list">
          {skills.map((s) => (
            <div key={s.id} className={`settings-skill${s.enabled ? "" : " disabled"}`}>
              <span className="name">{s.name}</span>
              <span className="kind">{s.action_type.replace("_", " ")}</span>
              <span className="target" title={s.target}>
                {s.target}
              </span>
              {s.requires_confirmation && <span className="settings-warn">confirms</span>}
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
              />
            </div>
            <div className="settings-row">
              <label htmlFor="sk-confirm">Requires confirmation</label>
              <input
                id="sk-confirm"
                type="checkbox"
                checked={draft.requires_confirmation}
                onChange={(e) => setDraft({ ...draft, requires_confirmation: e.target.checked })}
              />
              <label htmlFor="sk-enabled">Enabled</label>
              <input
                id="sk-enabled"
                type="checkbox"
                checked={draft.enabled}
                onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
              />
            </div>
            {draftError && <div className="settings-error">{draftError}</div>}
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
      </section>

      {/* -------- Accessibility -------- */}
      <section className="settings-section">
        <h2>Accessibility</h2>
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
      </section>

      {/* -------- About -------- */}
      <section className="settings-section">
        <h2>About</h2>
        <div>JarvOS v{APP_VERSION}</div>
        <div className="settings-note">
          Local-first: speech recognition, reasoning and actions run entirely on this machine. No
          telemetry, no chat log, no history. The only transcript ever shown is the transient
          command echo.
          {!sttEngine.available &&
            " (Speech recognition is unavailable in this webview — a typed command field appears instead.)"}
          {!isTauri() && " You are viewing the browser preview; OS actions need the desktop app."}
        </div>
      </section>
    </div>
  );
}
