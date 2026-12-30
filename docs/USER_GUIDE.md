# User Guide — JarvOS

JarvOS runs on your machine. No cloud, no account, no history log. The exceptions are a check
for updates at each start, which reveals your IP address to GitHub, and the optional SignalForge
inbox and Claude below, which you switch on with your own API key. This guide covers day-to-day use: how to summon it, what the orb is telling you, what the
permission modes mean, and how to fix the common problems.

## Installing

Download JarvOS from [jarvos.app](https://jarvos.app) or the
[Releases page](https://github.com/makr07-sec/jarvos-downloads/releases/latest).

- **Windows 10/11 (64-bit):** the simplest way is the
  [Microsoft Store](https://apps.microsoft.com/detail/9NZF23LG77QC): signed by Microsoft, no warning, and the Store
  installs the updates. Or run `JarvOS-windows-x64-setup.exe` (or the `.msi`) from the
  Releases page. That installer isn't code-signed, so Windows SmartScreen may say "Windows
  protected your PC": click **More info**, then **Run anyway**. Your browser may also warn that
  the file isn't commonly downloaded; choose **Keep**.
- **macOS, Apple silicon (M1 or newer), preview:** open the `.dmg` and drag JarvOS to
  Applications. It is signed and notarized by Apple.
- **Linux x86-64, preview:** the `.AppImage` runs anywhere once it is executable
  (`chmod +x JarvOS-linux-x86_64.AppImage`); `.deb` for Debian and Ubuntu, `.rpm` for Fedora and
  openSUSE.

To make sure a download is the file the release built, compare its SHA-256 with the
`SHA256SUMS` file on the Releases page: `Get-FileHash .\JarvOS-windows-x64-setup.exe` in
PowerShell, `shasum -a 256 <file>` on macOS and Linux.

## First start

JarvOS understands you with an AI model that runs on your computer, in
[Ollama](https://ollama.com), a free app. The guide that opens on the first start sets it up:

1. **Get Ollama** opens the Ollama download page. Install Ollama and start it; the guide notices
   within a few seconds (or click **Check again**).
2. **Download Llama 3.2 (about 2 GB)** loads a model that works well for commands in English and
   German. The guide shows how far the download is, and picks the model when it's done. If you
   already have models in Ollama, pick one from the list instead.
3. Allow the microphone, and add a first skill.

Settings → Model has the same **Get Ollama** and **Download** buttons later.

## Summoning JarvOS

Two ways to start a request. Both work anywhere — JarvOS lives in the system tray and
listens globally, no need to click into a window first.

- **Wake word** — say the configured phrase (default `"jarvis"`; "hey jarvis" works too,
  set in Settings → Activation) and the orb appears listening. Good for fully hands-free
  use. Only a fixed set of phrases is supported (`jarvis`, `hey jarvis`, `alexa`,
  `hey mycroft`, `hey rhasspy`); their models come with the app (see `docs/WAKEWORD.md`,
  and Troubleshooting if the option is greyed out). The wake-word models are licensed
  for non-commercial use only, even with a commercial JarvOS license: a business using JarvOS
  under a commercial license switches the wake word off and uses the hotkey (`NOTICE.md`).
- **Global hotkey** (default `Ctrl+Shift+J`) — press it to summon the orb. If
  **push-to-talk** is on, hold the hotkey down while you speak and release when done;
  otherwise one press opens listening and it closes on silence, same as wake word.

Use the hotkey in noisy rooms or open-plan spaces where the wake word might mis-trigger
or get missed. Use the wake word when your hands are busy.

Speech recognition runs on your machine: JarvOS comes with its own engine (whisper.cpp,
English and German; also in the macOS and Linux previews), so there's nothing to install or
download — Settings →
About shows "On-device (whisper.cpp)". It listens in the language set under Settings → Audio &
Voice → **Language** (see [English and German](#english-and-german)). If no recognizer is
available at all, a "type your request…" field appears instead.

### Start JarvOS when you sign in (Windows)

Settings → Activation → **Start JarvOS when I sign in to Windows** is off until you tick it.
Then JarvOS starts in the tray each time you sign in, without opening a window, so the wake
word and hotkey work right away. It only affects your own Windows account. Task Manager →
Startup apps lists it as JarvOS; switching it off there shows as off in Settings too.
Uninstalling JarvOS removes the entry as well; updates keep it.

### Rewrite selected text (optional)

Settings → Activation → **Rewrite-selection hotkey** is off until you set it (for example
`Ctrl+Alt+R`). Select text in any app and press it: JarvOS copies the selection, has your
local model fix and tighten it (same language, same meaning), pastes the result over the
selection and puts your old clipboard back (text and images; copied files or rich text are
not restored). Nothing is shown while it works (a few seconds on a small model); stay in the
same window, because the result is pasted wherever the focus is when it finishes. If it can't
rewrite, your text is left alone and a notification says why (if OS notifications are on in
Settings; with them off, nothing is shown). Don't use it in a terminal:
the copy step presses Ctrl+C, which stops the running program there.
Selections over 6000 characters are refused. On macOS, allow JarvOS under System Settings →
Privacy & Security → Accessibility so it may press Cmd+C and Cmd+V for you. What JarvOS writes
to the clipboard, including the restore, is marked to skip clipboard history (and on Windows
cloud sync); tools that ignore the mark may still record it, and your selection itself is
copied like any other text.

### Remember things in SignalForge (optional)

In SignalForge open Settings → API Keys, create a key, and paste it into JarvOS Settings →
SignalForge inbox. Then say "jarvis, remember that the invoice is due on the 3rd" or
"remind me to call Anna on Friday" and the note lands in your SignalForge inbox, tagged
`jarvos`. With the same key, after switching on **Search and read out my notes** there, you can
ask what your notes say: "what do my notes say about the
pricing?", "search my notes for Anna", or in German "was steht in meinen Notizen zur Preisliste?".
JarvOS reads out the best match with a short excerpt and names up to two more by title; a note
locked with a PIN is never read out or named. Anyone nearby hears what is read out, so it is off
by default. Without a key JarvOS tells you where to create one.
Nothing goes online unless you set up this or Claude (below).

### Claude (optional)

Claude can take requests the local model can't handle and answer questions ("how far away is
the moon?", "what's 15% of 80?"). It is off by default. In Settings → Claude pick **When the
local model can't help** (the local model goes first; Claude only gets what it can't match) or
**For every request**, and paste an API key from the Anthropic Console. Anthropic bills that
key. While Claude thinks, the orb says "Asking Claude…".

Claude never runs anything itself: every action it suggests still goes through your skills
and the permission modes below. What goes to Anthropic: what you said, your skills' names and
descriptions (not their paths or web addresses) and the date and time. See PRIVACY.md.

### English and German

Settings → Audio & Voice → **Language**: *English*, *Deutsch*, or *English + Deutsch*, where
JarvOS hears which of the two you speak and answers in the same language, for every command
anew. It speaks German replies with a German Windows voice if one is installed (Windows
Settings → Time & language → Speech → add voices); without one you still see them. Yes and no
work in both languages ("ja", "klar", "nein", "lieber nicht").

Settings, the first-start guide, the orb's labels and the tray menu follow the same setting: German
for *Deutsch*, and for *English + Deutsch* when your system language is German; English otherwise.
This guide and the license texts are in English.

### What you can ask

- **Open things** — your skills by name or alias: "open notes", "start the calculator".
- **Search and look up** — the ready-made skills: "search for tauri plugins", "show London
  on a map", "find lo-fi music on YouTube", "search the clipboard". They open your browser;
  your words go into the web address, so that website sees them. Edit or remove them under
  Settings → Skills; older installs add them there with **Add ready-made skills**.
- **More ready-made skills** — Settings → Skills → **Skill packs**: Wikipedia and translation,
  Spotify and YouTube Music, Gmail, Calendar and Drive, and Windows tools, each with one click.
  **Export skills** and **Import skill pack** move your skills to another computer or share
  them; imported skills ask before they run, and imported apps and scripts stay off until you switch
  them on.
- **Several things at once** — "open Notepad and then the calculator": up to 4 steps, in
  the order you said them. If one step isn't allowed, nothing runs and JarvOS says which
  step. If a step needs your yes, JarvOS asks once for all of them.
- **Time and date** — "what time is it?", "what's today's date?". The answer comes from
  your computer's clock and stays on screen for a few seconds.
- **Questions** — with Claude switched on: "how far away is the moon?". The answer is spoken
  and stays on screen long enough to read.

Each skill has a **When asked** setting: *Ask me first* (JarvOS waits for a spoken yes),
*Do it and say so* (the default), or *Do it quietly* (no spoken reply, the orb still shows
it worked).

To dismiss at any time: press **Esc** or click away from the orb. This cancels
immediately, no matter what state it's in.

## Reading the orb — 9 states

The orb never relies on color alone — every state pairs a distinct color, a motion
signature, *and* a text caption, so it's readable at a glance and for color-blind users.

| # | State | What it looks like | What it means |
|---|---|---|---|
| 1 | **Idle** | Muted cyan, slow breathing | At rest. No active request. |
| 2 | **Wake** | Cyan flares full-bright, one ripple | Just activated (wake word / hotkey caught). |
| 3 | **Listening** | Electric cyan, ring pulses with your voice | Recording. Speak now. Ring thins during silence. |
| 4 | **Thinking** | Indigo/violet, counter-rotating rings | Your speech is being transcribed and reasoned about locally. |
| 5 | **Executing** | Amber/gold, bright rotating arc | An action was resolved and is being carried out. |
| 6 | **Speaking** | Cyan-white, pulses with the reply | JarvOS is talking back (TTS). |
| 7 | **Success** | Green bloom + ripple | Action completed. Returns to Idle. |
| 8 | **Error** | Desaturated red, shake, low ember | Something failed, wasn't understood, or wasn't permitted. |
| 9 | **Awaiting** | Cool/dim cyan, slow sway, dashed ring | Needs more from you — a clarification or a yes/no confirmation. |

**Awaiting is voice-driven.** There's no button to click — when the orb sways in this
state, just answer out loud ("yes"/"no", or restate what you meant). Esc still cancels.

If your system has **reduced motion** turned on (or you've set it in Settings →
Accessibility), the spins/shakes/breathing become gentle opacity fades instead — the
caption carries more of the meaning at that point.

## Permission modes, explained simply

JarvOS won't run just anything it hears — it checks two settings first, both in
**Settings → Permissions & Safety**. Think of these as how cautious JarvOS should be.

### Allowlist mode — controls apps and links

- **Strict (default, recommended)** — JarvOS only ever opens things you've explicitly
  added under Settings → Skills. Anything else it doesn't recognize → **Error**, nothing
  runs. Safest option; if it says it doesn't know how to do something, add it as a skill.
- **Prompt** — unrecognized apps or URLs aren't blocked outright; instead the orb goes to
  **Awaiting** and asks you to confirm out loud before running them. More flexible, but
  it means a misheard command *could* get a "yes" it shouldn't. Use if you frequently
  want JarvOS to try new things without pre-registering them first.

### Script policy — controls running scripts/commands (highest-risk surface)

- **Registered only (default, recommended)** — only scripts you've added as Skills can
  run. No free-form shell commands from voice, ever.
- **Prompt** — an unregistered script can run, but only after you confirm by voice.
- **Off** — scripts are disabled entirely; JarvOS can still launch apps/URLs.

**Rule of thumb:** leave both on their strict/registered-only defaults unless you have a
specific reason to loosen them, and tighten back up if you're ever unsure what a spoken
command might trigger. Settings will warn you when you relax either one.

## Troubleshooting

### Microphone is blocked or missing
- The orb goes to a dim, neutral state and the caption explains the problem — it's
  designed to never fail silently.
- Check Settings → Audio & Voice → **Microphone**: if the saved device is unplugged,
  JarvOS falls back to your system default and shows a note saying so.
- Use **Test mic** in Settings to confirm the input level bar moves when you speak.
- On Windows, check that microphone access is allowed for desktop apps: **Settings →
  Privacy & security → Microphone**.
- If wake word / hotkey capture never enters Listening at all, confirm no other
  application is holding the mic exclusively.

### JarvOS hears you but never gets the words
- Settings → About names the speech recognition engine. It should read
  "On-device (whisper.cpp)". If it says anything else, the install is incomplete —
  reinstall JarvOS from the download page.
- Recognition takes a few seconds on the processor after you stop speaking; the orb
  shows **Thinking** meanwhile.

### Ollama is down
- Settings → Model shows: *"Can't reach Ollama at `http://127.0.0.1:11434` — is it
  running? (ollama serve)"*
- Start it: run `ollama serve`, or just open the Ollama app if it's installed as a
  background service. Not installed yet? **Get Ollama** in Settings → Model opens the download
  page.
- Click **Refresh** in Settings → Model once it's up; the model list should populate.
- Every voice request needs Ollama reachable — without it, requests will fail at the
  Thinking step and land in **Error**.
- *"The local model took too long to answer."*: Ollama took the request but didn't answer
  within five minutes. Restart Ollama and ask again; if it happens often, pick a smaller model.

### Model isn't pulled locally
- Settings → Model shows: *"`<model>` isn't present locally — pull it first (`ollama
  pull <model>`)."*
- Run that exact command in a terminal, e.g. `ollama pull llama3.2`. Wait for the
  download to finish. With no model at all, **Download Llama 3.2** in Settings → Model does
  the same without a terminal.
- Back in Settings → Model, click **Refresh** and select it from the dropdown.
- JarvOS won't silently substitute a different model — pick one that's actually pulled.

### Other quick checks
- **Nothing happens on wake word**: three possible causes, and Settings → Activation
  tells you which — the on-device engine only runs in the desktop app (not the browser
  preview); your configured phrase isn't one of the fixed set the engine supports; or
  that phrase's model files are missing, which means a damaged install — reinstall (see
  `docs/WAKEWORD.md`). The hotkey always works regardless.
- **Command misunderstood repeatedly**: check the skill's trigger description and
  aliases in Settings → Skills; the local model matches against those, so vague or
  overlapping descriptions cause bad matches.
- **Browser preview vs desktop app**: Settings → About tells you if you're in the browser
  preview — OS actions (launching apps, running scripts) only work in the desktop app.

---

Nothing you say is stored. The only transcript ever shown is the transient command echo
during a session — it clears automatically and is never written to disk.
