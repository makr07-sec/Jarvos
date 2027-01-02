# JarvOS — Manual Test Plan

The complete hand-run test suite for the JarvOS desktop app. Before a release, run all of it; for a
hotfix, at least the smoke test at the end. After a change, run the sections the UI Surface Index
maps to the files you touched. Each case says what to do and what must happen; a case passes only
when everything in "Expected" holds.

JarvOS is a local voice assistant: a tray daemon, a full-screen orb overlay, a local model (Ollama)
that turns speech into an intent, and a skill allowlist that decides what may run. The voice loop
runs locally and nothing is kept as history. Most cases need a **real microphone and speakers**.

## Maintenance rules

1. **Everything reachable in the UI has at least one case:** the tray menu, every orb state, every
   Settings control and every onboarding step. Diff the UI Surface Index against
   `frontend/src/screens` and the tray menu in `src-tauri/src/main.rs`.
2. **Update the plan in the same change that changes the UI.** A UI change without a plan change is
   incomplete.
3. **IDs are stable.** New cases take the next free number (currently **TC-161**) and go in their
   topical section. Numbers are never reused. A case retired while its code still exists is marked
   `**RETIRED —** reason`; a case whose code is deleted is removed.
4. **Tauri commands with no UI caller** are marked `[IPC only]`.
5. **When a case fails because the app changed on purpose,** fix the case. When it fails because the
   app broke, file the bug. Never delete a failing case to make the run pass.

## Environment

| What | Value |
| --- | --- |
| App | The Windows installer from the public `jarvos-downloads` releases (Windows is the MVP target; the macOS / Linux previews lack the bundled STT engine) |
| Model engine | [Ollama](https://ollama.com) running at `127.0.0.1:11434` with at least one model pulled (`ollama pull llama3.2`) |
| Audio | A microphone and speakers or headphones; a second microphone to unplug for the fallback case |
| Skills to add | One `launch_app` (e.g. Notepad), one `open_url` (e.g. a dashboard), one `run_script` (a harmless script that writes a file) |

Tags: `[REQUIRES: …]` = needs something beyond the setup above.

## UI Surface Index

| File | Cases |
| --- | --- |
| Installer, tray menu (`src-tauri/src/main.rs`), updater, bundled speech models and Visual C++ runtime (`scripts/fetch-speech-models.mjs`, `src-tauri/tauri.windows.conf.json`) | TC-001 – TC-006, TC-075, TC-077 |
| `screens/OnboardingStepper.tsx`, `src-tauri/src/pull.rs` | TC-007 – TC-012, TC-118 – TC-119 |
| `screens/Orb.tsx`, `orb/*`, `state/orbMachine.ts`, `state/useReducedMotion.ts` | TC-013 – TC-026, TC-122 |
| `audio/*`, `llm/*`, `state/useJarvos.ts`, `src-tauri/src/stt.rs`, `src-tauri/src/tts.rs`, `src-tauri/src/wakeword.rs` (voice loop, several steps, time and date) | TC-027 – TC-035, TC-076, TC-092 – TC-095 |
| `dispatch/dispatch.ts`, `src-tauri/src/os.rs`, `src-tauri/src/rewrite.rs` (clipboard), `screens/Settings.tsx` (Skills, Permissions & Safety), `skills/draft.ts`, `skills/packs.ts` | TC-036 – TC-049, TC-088 – TC-091, TC-096, TC-114 – TC-116 |
| `screens/Settings.tsx` (Activation, Audio & Voice, Model), `src-tauri/src/autostart.rs` | TC-050 – TC-061, TC-117 |
| `i18n/voice.ts`, `i18n/ui.ts`, `audio/stt.ts`, `audio/tts.ts`, `src-tauri/src/stt.rs`, `scripts/fetch-speech-models.mjs` (English and German) | TC-103 – TC-107, TC-120 – TC-121, TC-137 |
| `screens/Settings.tsx` (Rewrite-selection hotkey, SignalForge inbox), `src-tauri/src/rewrite.rs`, `src-tauri/src/inbox.rs`, `useJarvos.runRecall` | TC-078 – TC-084, TC-112 – TC-113 |
| `screens/Settings.tsx` (Accessibility, Notifications, Logging, Backup, Reset, Diagnostics, About), `src-tauri/src/storage.rs` | TC-062 – TC-069 |
| `site/` (jarvos.app landing and legal pages), `frontend/scripts/build-site-pages.mjs` | TC-124 – TC-126, TC-128 – TC-132 |
| Privacy and failure handling | TC-070 – TC-074 |
| `screens/Settings.tsx` (Claude, Developer options), `llm/brain.ts`, `llm/claude.ts`, `llm/prompt.ts`, `src-tauri/src/claude.rs` | TC-097 – TC-102 |
| `screens/TalkSettings.tsx`, `screens/Orb.tsx` (question), `conversation/*`, `src-tauri/src/assistant/*`, `src-tauri/src/speech/*` | TC-138 – TC-150 |
| `screens/HubSettings.tsx`, `src-tauri/src/helveticlabs/*`, `assistant/tools.rs` (connected apps) | TC-152 – TC-154 |
| `screens/Settings.tsx` (Developer options → Custom connection), `src-tauri/src/connector.rs`, `useJarvos.runConnector` | TC-108 – TC-111 |

---

## 1. Install, tray, updates

| ID | Case | Expected |
| --- | --- | --- |
| TC-001 | Install on Windows from a browser download | SmartScreen may show "Windows protected your PC" (the installer is unsigned): **More info → Run anyway** installs; JarvOS starts in the system tray |
| TC-002 | Tray menu | **Summon JarvOS**, **Settings**, **Quit JarvOS**, each working |
| TC-003 | **Quit JarvOS** | The tray icon and the process are gone; the hotkey no longer reacts |
| TC-004 | Settings → About → **Check for updates** on the latest version | "Checking…", then "You're up to date." |
| TC-005 | The same on an older version `[REQUIRES: an older build]` | An update offer; **Download & install** shows "Downloading and installing — JarvOS will relaunch…" and relaunches on the new version |
| TC-006 | Update check in the browser preview | "Update checks need the desktop app." |
| TC-075 | Fresh install on a PC that never had JarvOS (or after deleting `%APPDATA%\org.helveticlabs.jarvos`), nothing else installed by hand | Settings → About names "On-device (whisper.cpp)"; Diagnostics shows **Speech-to-text engine** and **Wake word** OK; the install folder has `whisper\` (`whisper-cli.exe`, `ggml-base.en-q5_1.bin`, DLLs, licences) and `wakeword\` (six `.onnx` files, licence), and next to `jarvos.exe` the Visual C++ runtime (`msvcp140.dll`, `msvcp140_1.dll`, `vcruntime140.dll`, `vcruntime140_1.dll`, `LICENSE-vcruntime.txt`) |
| TC-077 | Fresh Windows **without the Visual C++ Redistributable** `[REQUIRES: a clean Windows VM or Windows Sandbox; check that Settings → Apps → Installed apps lists no "Microsoft Visual C++ 2015-2022 Redistributable"]`: install with the `setup.exe`, start JarvOS; repeat with the `.msi` on a fresh VM | JarvOS starts and sits in the tray, with no "MSVCP140.dll was not found" or "VCRUNTIME140_1.dll was not found" error; the hotkey summons the orb; Settings → About names "On-device (whisper.cpp)" and a spoken request is transcribed |

## 2. Onboarding

| ID | Case | Expected |
| --- | --- | --- |
| TC-007 | First start | The orb shows "FIRST TIME? TRAY ICON → SETTINGS TO PICK A MODEL & ADD A SKILL"; the onboarding stepper opens |
| TC-008 | Model step with models pulled | "Pick the local Ollama model JarvOS should use." with the list |
| TC-009 | Model step with Ollama running and no model pulled | "Ollama is running. Download a model so JarvOS can understand you." and a **Download Llama 3.2 (about 2 GB)** button |
| TC-010 | Microphone step | "Grant microphone access so JarvOS can hear you."; Windows asks for access |
| TC-011 | Skill step | "Create or enable one starter skill so JarvOS has something to do." |
| TC-012 | **Back** / **Next** / **Finish** | Step through; Finish closes the stepper with the choices saved |
| TC-118 | First start with Ollama not installed or not running: click **Get Ollama**, install Ollama and start it, wait without clicking; once more with Ollama quit, click **Check again** after starting it. Also at a narrow window width | The model step explains that JarvOS needs Ollama and lists three steps. **Get Ollama** opens ollama.com/download in the browser. Within about five seconds of Ollama starting, the step changes by itself to the download button (or the model list if a model is already there); **Check again** does it at once. The steps wrap, nothing is cut off |
| TC-119 | Model step: click **Download Llama 3.2 (about 2 GB)** and wait. Once more with the network unplugged in the middle of the download. Then with the onboarding finished and no model left (`ollama rm llama3.2`), click the same button in Settings → Model | A progress line reads "Downloading Llama 3.2: 37% (0.7 of 2.0 GB)" with a bar that fills, then "Checking Llama 3.2…" and "Finishing Llama 3.2…". When it is done the model list shows llama3.2 and it is selected, and Settings → Model shows it after a restart. Without network an error says the download stopped or Ollama couldn't download the model, and the button works again. In Settings → Model the progress line and errors show under the button |

## 3. The orb

| ID | Case | Expected |
| --- | --- | --- |
| TC-013 | Idle | Muted cyan, slow breathing, caption |
| TC-014 | Wake (hotkey or wake word) | Cyan flare and one ripple, then Listening |
| TC-015 | Listening | Electric cyan; the ring pulses with your voice and thins in silence |
| TC-016 | Thinking | Indigo / violet with counter-rotating rings |
| TC-017 | Executing | Amber arc while the action runs |
| TC-018 | Speaking | Cyan-white, pulsing with the spoken reply |
| TC-019 | Success | Green bloom and ripple, then back to Idle |
| TC-020 | Error | Desaturated red with a shake and a caption saying what went wrong |
| TC-021 | Awaiting | Dim cyan sway with a dashed ring; answered by voice only |
| TC-022 | Every state | A text caption as well as colour and motion (readable without colour) |
| TC-023 | **Esc** or a click away in any state | Cancels at once; the overlay dissolves to the tray |
| TC-024 | Type into "type your request…" and Enter | Handled like a spoken request |
| TC-025 | Reduced motion (system or Settings) | Spins, shakes and breathing become gentle fades; captions stay |
| TC-026 | Screen reader on the orb | "Voice orb, currently *state*" |
| TC-122 | Summon the orb; click the gear at the top right; then Tab to it and press Enter; in German | The Settings window opens (or comes to the front) and the orb neither wakes nor dismisses from that click. The gear lights up on hover and shows a focus ring from the keyboard; its tooltip reads "Settings" / "Einstellungen". Before setup, the hint at the bottom reads "FIRST TIME? ⚙ TOP RIGHT → SETTINGS …" |

## 4. Voice loop

| ID | Case | Expected |
| --- | --- | --- |
| TC-027 | Hotkey `Ctrl+Shift+J`, say "open notepad" (a registered skill) | Listening → Thinking → Executing → Speaking → Success; Notepad opens; a short spoken reply |
| TC-028 | Wake word "jarvis", then a request | The same loop without touching the keyboard |
| TC-029 | Push-to-talk on: hold the hotkey while speaking, release | Listening only while held; the request runs after release |
| TC-030 | Push-to-talk off: one press | Listening until silence |
| TC-031 | A request that matches no skill (strict mode) | Error with a caption; nothing runs |
| TC-032 | A vague request matching two skills | Awaiting with a clarifying question; answering by voice picks one |
| TC-033 | The transcript echo | Shown during the session only; cleared afterwards |
| TC-034 | Silence after waking | Ends without an action |
| TC-035 | Noise or a TV in the background with wake word on | Rare false wakes; Esc dismisses |
| TC-076 | Network disconnected (Wi-Fi off, cable out): say "jarvis", then "open notepad"; repeat with "hey jarvis" and with the hotkey | Wakes and transcribes exactly as online — speech recognition and wake word never need the network |
| TC-092 | Say "open Notepad and then the calculator" | Both open, Notepad first; the caption counts "(1 of 2)", "(2 of 2)"; one spoken line for both, then Success |
| TC-093 | Strict mode: "open Notepad and then Random Unregistered App". Then set a skill to **Ask me first** and ask for it together with Notepad; answer "no", then repeat and answer "yes" | First: Error "Step 2: That's not on your allowlist." and nothing opens, not even Notepad. Second: one question "Should I go ahead with all 2: …?"; "no" runs nothing, "yes" runs both |
| TC-094 | Ask for five apps in one sentence. Then ask for two slow-starting apps and press Esc right after the first opens | Five: Error "That's more than 4 steps at once. Ask for fewer." and nothing opens. Esc: the orb rests and the second app does not open |
| TC-095 | "What time is it?", then "what's today's date?"; repeat with **Spoken replies** off | The time and date of the computer's clock, spoken and shown; the answer stays readable for a few seconds before the orb rests. With replies off it is shown only, just as long |

## 5. Skills and permissions

| ID | Case | Expected |
| --- | --- | --- |
| TC-036 | Skills with none added | "No skills yet — add one so JarvOS has something to do." |
| TC-037 | **Add skill**: name, trigger description, aliases, action type `launch_app`, target → **Save skill** | Listed; the voice request by its alias works |
| TC-038 | `open_url` skill | Opens the URL in the default browser |
| TC-039 | `run_script` skill with parameters (`name,type,required` per line) | The model fills the parameters from speech; the script runs |
| TC-040 | **When asked → Ask me first** on a skill | The list shows "asks first"; the orb goes to Awaiting and runs only after a spoken "yes"; "no" cancels |
| TC-041 | **Enabled** off | The skill is ignored |
| TC-042 | **Edit** / **Remove** / **Cancel** in the form | Saved / removed / nothing saved |
| TC-043 | Allowlist mode **strict** + an unregistered app | Error; nothing runs |
| TC-044 | Allowlist mode **prompt** + an unregistered app | Awaiting; runs only after "yes"; Settings warned when switching to prompt |
| TC-045 | Script policy **registered only** + an unregistered command | Refused; no free-form shell |
| TC-046 | Script policy **prompt** | An unregistered script runs only after "yes" |
| TC-047 | Script policy **off** | No script runs; apps and URLs still do |
| TC-048 | Local audit log | Each dispatched action written to `audit.log` in the app data folder; **Clear log** empties it |
| TC-049 | A spoken request containing shell syntax (`; del …`) for a script skill | Treated as a parameter value or refused; never executed as a command |
| TC-088 | **When asked → Do it quietly** on a skill, then ask for it; switch back to **Do it and say so** | Quiet: the list shows "quiet", the action runs with no spoken reply, the orb still shows Success. Back to the default: the reply is spoken again. Edit shows the saved choice |
| TC-089 | Fresh install: Settings → Skills. Then on an install from 1.5.0 or older (or after removing all four): **Add ready-made skills**. Then remove only YouTube. Then, with none of them, name one of your skills "Map" and look again | Fresh: Web search, Map, YouTube and Search clipboard are listed and no button shows. Older install: the button names them and adds them; it disappears. Removing only YouTube brings no button back. With your own "Map": the line leaves Map out |
| TC-090 | Say "search for fish and chips", "show Zurich main station on a map", "find lo-fi music on YouTube" | The browser opens DuckDuckGo with the words "fish & chips" (or "and") as one search, Google Maps at Zurich HB, YouTube results. The whole address arrives; nothing else starts |
| TC-091 | Copy a sentence, say "search the clipboard"; then copy an image and ask again; then switch on the audit log and ask once more. In the skill form, put `{clipboard}` into a `launch_app` target and save; name a parameter `date` | Text: a DuckDuckGo search for that sentence. Image or empty: Error "The clipboard is empty.". With the audit log on, its entry holds the address with the text. The form refuses both: "{clipboard} only works in an open_url target." and "\"date\" is filled in by JarvOS itself" |
| TC-114 | Settings → Skills → **Skill packs**: **Add Knowledge**, then **Add Windows tools**. Rename one of your skills "Paint" first, or give one the alias "screenshot". Then say "look up the Matterhorn on Wikipedia", "translate guten Morgen to English" and "open Task Manager". Also at a narrow window width | Knowledge adds its four skills and its button reads "Knowledge added" (disabled). A skill whose name or alias you already use is left out: "Added 3 skills from Windows tools. Left out: Snipping Tool (“screenshot” conflicts with …).". Wikipedia and Google Translate open with the words filled in; Task Manager opens. Nothing is cut off at a narrow width. On macOS/Linux the Windows tools pack isn't offered |
| TC-115 | **Export skills**, save the file; open it in a text editor. Then **Reset to defaults** (or another computer) and **Import skill pack** with that file | The file starts with `"format": "jarvos-skill-pack"` and holds every skill, no keys or settings. The preview names the pack, lists each skill with what it does and its target, and says they ask before they run (and how many that open apps or run scripts arrive switched off). **Add N skills** adds them; each now asks before it runs, apps and scripts show as off. **Cancel** adds nothing |
| TC-116 | Import a settings backup instead of a pack, a file with broken JSON, then a pack with one skill named like one of yours, one `ftp://` web skill and one `https://example.org/?q={clipboard}` skill | Backup and broken file: "That file isn't a JarvOS skill pack."; nothing changes. The mixed pack: the preview leaves out the two with reasons ("conflicts with …", "Target must be a full http(s):// URL.") and marks the clipboard skill "sends your clipboard text to this address" |
| TC-096 | `[REQUIRES: Windows]` Add a `launch_app` skill with the target `notepad & calc` and ask for it. Then add an `open_url` skill `https://www.google.com/maps/search/?api=1&query=Bern` and ask for it | First: Error naming the `&`; neither Notepad nor the calculator opens. Second: Maps opens at Bern (the part after `&` is kept); no extra window or program starts |

## 6. Activation, audio and model settings

| ID | Case | Expected |
| --- | --- | --- |
| TC-050 | Activation: **Wake word enabled** off / on | The wake word stops / works; the hotkey works either way. The note below the checkbox says the wake-word models are for non-commercial use only (CC BY-NC-SA 4.0) and points commercial use at the hotkey |
| TC-051 | **Test wake word** | Confirms detection; an unsupported phrase or missing model files is explained, with the hotkey as fallback |
| TC-052 | Global hotkey: click, press a new combination with a modifier | Saved and active at once; a combination without a modifier is refused |
| TC-053 | Microphone: pick a device → **Test mic** | The level bar moves when you speak |
| TC-054 | Unplug the saved microphone | "The saved microphone is unplugged — using the system default until it returns." |
| TC-055 | Output device | Replies come out of the chosen device |
| TC-056 | Language: each choice, then **English + Deutsch** | Saved; the note under it explains what the choice does; with English + Deutsch it says JarvOS detects the language of each command |
| TC-057 | Spoken replies (TTS) off / on; Voice → **Test voice** | Silent / speaks; the test plays the chosen voice |
| TC-058 | No offline Windows voice installed `[REQUIRES: a machine without one]` | "No offline OS voice is installed — using the bundled Piper fallback instead. JarvOS never uses a cloud voice." |
| TC-059 | Model: pick a model, **Refresh** | The list matches `ollama list` |
| TC-060 | Ollama stopped | "Can't reach Ollama at `http://127.0.0.1:11434` — is it running? (ollama serve)"; requests end in Error at Thinking |
| TC-061 | A saved model that was removed | "*model* isn't present locally — pull it first (`ollama pull <model>`)."; no silent substitute |
| TC-127 | Microsoft Store copy: install JarvOS from the Store (apps.microsoft.com/detail/9NZF23LG77QC; to check a package before it is in the Store: download the `jarvos-msix-test` artifact of the "Microsoft Store package (check)" workflow, turn on Developer Mode, then `Add-AppxPackage -Register layout\AppxManifest.xml`). Launch it, ask a question by hotkey and by wake word, then Settings → About; tick **Start JarvOS when I sign in to Windows**, sign out and in, untick it | Opens without a SmartScreen prompt; Windows asks once for the microphone; the answer comes from Ollama; About reads "Updates come through the Microsoft Store" with no update button; the sign-in box works like TC-117 and Task Manager → Startup apps lists JarvOS |
| TC-117 | Settings → Activation: tick **Start JarvOS when I sign in to Windows**. Sign out and in again. Then open Task Manager → Startup apps, set JarvOS to **Disabled**, reopen Settings; tick the box again; untick it; tick it once more, update JarvOS to a newer version, then uninstall it (once with the `.exe`, once with the `.msi` installer). Also check the row at a narrow window width | Off after a fresh install. After signing in, the JarvOS tray icon is there, no window opens, and the wake word and hotkey work. Task Manager lists JarvOS as Enabled; once disabled there, Settings shows the box unticked; ticking it again shows Enabled in Task Manager. Unticked: JarvOS no longer starts at sign-in and is gone from Startup apps. After the update the box is still ticked; after the uninstall Startup apps has no JarvOS entry. The note wraps, nothing is cut off |

## 7. Accessibility, logging, backup, reset, about

| ID | Case | Expected |
| --- | --- | --- |
| TC-062 | Reduced motion auto / on / off | Follows the system / always reduced / full motion |
| TC-063 | Notifications: **Notify on background errors** | A Windows notification when a background step fails; none when off |
| TC-064 | Logging: **Write diagnostic log to file** → **Reveal log folder** | The log file exists and the folder opens |
| TC-065 | **Export backup…** | A file with settings and skills |
| TC-066 | **Import backup…** → **Confirm import** | Settings and skills replaced from the file; a broken file is refused |
| TC-067 | **Reset to defaults** → **Confirm reset** | Everything back to defaults; skills cleared |
| TC-068 | Diagnostics → **Copy diagnostics** | Text with versions and engine status, no transcript or personal data |
| TC-069 | About | Speech recognition and spoken-reply engines named; links to the user guide, NOTICE, EULA, **Report an issue (GitHub)**; the licence note names the bundled speech models and says the wake-word models are for non-commercial use only |

## 8. Privacy and failure handling

| ID | Case | Expected |
| --- | --- | --- |
| TC-070 | Watch network traffic during a full voice loop | Only `127.0.0.1:11434`; nothing to the internet (apart from the update check at launch or when asked) |
| TC-071 | App data folder after several requests | Settings, skills and the audit log only; no audio, no transcripts |
| TC-072 | Windows blocks microphone access for desktop apps | A dim orb with a caption explaining it; never a silent failure |
| TC-073 | Another app holds the microphone exclusively | Explained; the hotkey does not hang |
| TC-074 | Ollama dies mid-request | Error with a caption; the next request works once Ollama is back |

## 9. Rewrite selection and SignalForge inbox

| ID | Case | Expected |
| --- | --- | --- |
| TC-078 | Settings → Activation → **Rewrite-selection hotkey** is off after a fresh install; click the field, press `Ctrl+Alt+R` | The field shows the combination; **Turn off** becomes enabled; a combination another app already owns is refused with a message and the old value stays |
| TC-079 | Copy "sample text" to the clipboard. In Notepad type a sentence with typos ("teh quick brwon fox jumpd"), select it, press the rewrite hotkey | After a few seconds the selection is replaced by a corrected sentence in the same language; afterwards paste with `Ctrl+V` in another window and "sample text" comes back (the old clipboard is restored). Repeat with an image on the clipboard: the image comes back |
| TC-080 | Press the rewrite hotkey with nothing selected, then with no model picked in Settings → Model, then with Ollama stopped | With OS notifications on, a Windows notification names the reason each time; with them off, nothing is shown. The text and the clipboard are unchanged. Select more than 6000 characters: a notification says it is too long and nothing is replaced |
| TC-081 | Settings → **SignalForge inbox**: paste a made-up key such as `hunter2`, then **Save key** | Refused ("doesn't look like a SignalForge API key"); nothing is stored. Paste a real `sf_live_` key (SignalForge → Settings → API Keys): "API key saved", the field clears, the placeholder reads "a key is saved". Export a backup: the file contains no key. **Remove key** brings back "No key saved yet." |
| TC-082 | With a valid key saved, say "jarvis", then "remember that I have to call Anna on Friday" | Orb goes Executing and Success; the caption says it was saved; the note appears in the SignalForge inbox folder within seconds, tagged `jarvos`, with the full text |
| TC-083 | With no key saved (or after **Remove key**) say "remind me to buy milk"; then with a revoked key; then with Wi-Fi off | Error caption each time: no key explains where to create one and where to paste it; revoked key says SignalForge rejected it; offline says it couldn't reach SignalForge. The key never appears in any caption or log |
| TC-084 | Save a key, set a rewrite hotkey and tick **Start JarvOS when I sign in to Windows**, then **Reset to defaults** → **Confirm reset** | The warning names the key and says JarvOS no longer starts when you sign in; afterwards the status says "API key removed.", **Remove key** is disabled, the rewrite hotkey is off, the sign-in box is unticked (Task Manager → Startup apps no longer lists JarvOS as enabled), and "remember ..." explains that no key is set |
| TC-112 | Settings → **SignalForge inbox**: **Search and read out my notes** is off after a fresh install; say "what do my notes say about pricing?"; then switch it on. With a valid key saved, write a note "Pricing 2027: Pro stays at 9 francs" in SignalForge, and lock another note with a PIN whose title contains "pricing". Say "jarvis", then "what do my notes say about pricing?"; then, with the language on English + Deutsch, "was steht in meinen Notizen zu Pricing?" | While off: "Reading your notes aloud is off …", nothing is sent. Once on: Orb goes Executing ("Looking through your notes…") and Success. The best match is read out with a short excerpt and stays on screen long enough to read; up to two more are named by title ("Also: …"). The PIN-locked note is never named or read. Lock the "Pricing 2027" note too and ask again: "Only notes locked with a PIN match …". The German request is answered in German ("Am besten passt …") |
| TC-113 | With the notes search on, say "search my notes for xyzzy-nothing"; then "what do my notes say" with no topic; then remove the key and ask again; then with Wi-Fi off | No hit: "I found nothing about “xyzzy-nothing” in your notes." No topic: JarvOS asks what to look up. No key: the caption explains where to create one; offline: it couldn't reach SignalForge. Nothing is saved to the inbox, and no caption or log shows the key. **Reset to defaults** turns the notes search off again |
| TC-085 | Settings → About, signed out of GitHub in the browser | The version line shows the installed version, not 0.1.0; **Copy diagnostics** shows the same version; **Report an issue (GitHub)** opens a public page, not a 404; **EULA** opens jarvos.app/eula (a formatted page, not raw Markdown) |
| TC-086 | Say the wake word, finish a command, wait for the orb to rest, say the wake word again; then change the phrase in Settings and say the new one | The orb wakes every time. A wake word that works only once is a failure |
| TC-087 | Settings → About → **User guide**, then **Third-party licenses**; Settings → Skills → **Skill reference**. Also at a narrow window width | Each opens inside JarvOS with its title, headings, lists and tables; text wraps and nothing is cut off, wide tables scroll sideways; a web link opens in the browser, a link to a section (Third-party licenses, top paragraph) scrolls to it; Tab stays inside the panel; **Close** and Escape return to the settings |
| TC-123 | Settings → About, licence note, in English and in German; at a narrow window width | English: "JarvOS is licensed under the PolyForm Noncommercial License 1.0.0: free for personal use, study, research, hobby projects and noncommercial organisations. Using it for a business needs a commercial license: contact@helveticlabs.org." German: the same in German. No "MIT" for JarvOS itself; the wake-word note stays; nothing cut off |
| TC-124 | jarvos.app footer at 1280 px and 320 px, and the paragraph under the download cards | The note says "source available" and ends with "free for personal use; for business use, a commercial license: contact@helveticlabs.org" (mail link); links **Source code (GitHub)** (github.com/makr07-sec/Jarvos), Releases, Privacy, Imprint, EULA, **License (PolyForm Noncommercial)**, Commercial license, Third-party licenses; the download paragraph links the source code, the license and the commercial license; the header's **Source** opens the same repository; nothing cut off at 320 px |
| TC-125 | jarvos.app: read the browser tab title on the landing page and on a page that does not exist (404) | Landing: "JarvOS · local-first desktop voice assistant in one orb"; 404: "JarvOS · Page not found"; a dot between the parts, never a dash |
| TC-126 | jarvos.app: open **Privacy**, **Imprint**, **EULA**, **License** and **Third-party licenses** from the footer; follow the links between them and the section links; switch the theme and reload; repeat at 320 px | Each is a page of the site (header, theme toggle, footer) with headings, lists and tables, tab title "JarvOS · <Page>"; no raw Markdown and no link to a `.md` file; the imprint shows only the published block; Commercial license jumps to that section with contact@helveticlabs.org; the theme is kept; at 320 px tables stack and nothing is cut off |
| TC-128 | Paste https://www.jarvos.app into opengraph.xyz and into a chat (WhatsApp, Discord), also `/privacy` | Preview card 1200×630: the orb with “JO”, “JarvOS”, “One orb. Nine states.” and “Download: Windows · macOS · Linux”; site name “JarvOS”; title and description not cut off |
| TC-129 | jarvos.app and `/privacy` on a computer or phone without Space Grotesk and IBM Plex Mono installed, browser network tab open | Headings are Space Grotesk, text is IBM Plex Mono; the font files come from jarvos.app/fonts (no Google or other third-party request); at 320 px nothing is cut off or scrolls sideways, light and dark |
| TC-130 | jarvos.app and `/privacy` in the light theme, then the dark theme | Light: the three download-card buttons, version badge, file types (“.msi · .exe”), section numbers, the highlighted question and links are a dark blue and easy to read (the big Download button at the top is unchanged); dark: they stay cyan |
| TC-131 | jarvos.app at 1280 px and 320 px, light and dark theme: the black **Download from the Microsoft Store** badge under the top Download button and in the Windows download card; click each on Windows and on a Mac or phone; read the Windows card's note | Each opens JarvOS in the Microsoft Store (apps.microsoft.com/detail/9NZF23LG77QC; on Windows it offers to open the Store app); the badge is the unchanged official artwork, sharp, not squeezed, and stays after the release data loads; keyboard focus shows a ring; the note says the Store version is signed and the download is not; nothing cut off or overlapping at 320 px |
| TC-132 | jarvos.app on a phone: set the system to light, then dark; open the page (also with JavaScript off if you can); press the theme button, reload | The page follows the system theme at first (no dark flash in light); the button switches and the choice is kept; in both themes the small grey texts (download notes, footer line, file names) and the big Download button label are easy to read |

## 9b. English and German

`[REQUIRES: Windows with a German voice]` for TC-105 (Settings → Time & language → Speech →
add a German voice; without one, German replies are shown but not spoken).

| ID | Case | Expected |
| --- | --- | --- |
| TC-103 | Language **Deutsch**. Say "öffne den Editor", "wie spät ist es", "such nach Fondue Rezepten" | The echo shows the German words correctly spelled (umlauts too); Notepad opens with "Ich öffne Editor." (or the model's German line); the time comes as "Es ist 14:05 Uhr."; DuckDuckGo searches "Fondue Rezepten". Captions read "Ich höre…", "Ich denke nach…" |
| TC-137 | Without the conversation (section 12): summon JarvOS, say a short request and stop talking; then a request with a short pause for thought in the middle; then say nothing at all | It stops listening about a second after the last word, not after nine; the pause doesn't cut the request in two; with silence it gives up after nine seconds |
| TC-104 | Language **English + Deutsch** on a German Windows. Start JarvOS, say the wake word; then "open notepad", "wie spät ist es", "what's the date today" | Before the first command the captions are German ("Ja?", "Ich höre…"). Each reply is in the language of its command: "Opening Notepad.", "Es ist … Uhr.", "Today is …". The caption before the next command follows the last command; a short reply to a question ("okay") keeps the question's language |
| TC-105 | English + Deutsch, an English voice chosen under Voice, a German Windows voice installed. Say "wie spät ist es". Then remove the German voice and ask again | The reply is spoken with the German voice, not the English one; an English command still uses the chosen English voice. Without a German voice the German reply is shown, not spoken |
| TC-106 | English + Deutsch, a skill that asks first. Say its name in German, answer "nein"; ask again, answer "ja, mach das"; ask again, answer "mach das nicht" | The question is German ("Soll ich loslegen – …?"); "nein" cancels ("Abgebrochen."), "ja, mach das" runs it, "mach das nicht" cancels |
| TC-107 | English + Deutsch with Allowlist **strict**: "öffne den Taschenrechner" without such a skill; then type "zeig mir Zürich auf der Karte" in the typed field (no microphone) | German refusal ("Das steht nicht auf deiner Liste …"); the typed German command also gets a German reply (the language is guessed from the words) |
| TC-120 | Settings → Audio & Voice → Language → **Deutsch**. Go through every Settings section; then on a fresh install open the first-start guide; summon the orb (hint, state label, typed field) and open the tray menu. Then **English + Deutsch** on a Windows with German and with English display language, then **English**. Also at a narrow window width | With Deutsch every heading, label, button, note and message in Settings is German at once, without a restart. The guide too: "Los geht's (1 von 3)", **Ollama holen**, **Llama 3.2 laden (etwa 2 GB)**, **Weiter**, **Fertig**. The orb shows "Bereit", "Hört zu" and "LEERTASTE ODER KLICK AUF DEN ORB · ESC ZUM SCHLIESSEN"; the tray menu reads JarvOS rufen, Einstellungen, JarvOS beenden. English + Deutsch follows the Windows display language. English brings every text back in English. German texts wrap, nothing is cut off |
| TC-121 | [REQUIRES: a Mac with Apple Silicon, or a Linux PC] Install the preview from the download page and open Settings → About; then say "open the calculator" with Language **English**, and "wie spät ist es" with **English + Deutsch** | About reads "On-device (whisper.cpp)"; Diagnostics shows the speech-to-text engine as OK. The echo shows the spoken words after a few seconds (Thinking meanwhile), and JarvOS answers the German question in German |
| TC-134 | Language **Deutsch**: open Settings → **Skill reference** and **Third-party licenses**; look at the skill list; then with Ollama stopped ask something, and press **Download** for a model. Press the update check without internet; start the rewrite shortcut without a selection | The viewer's title and **Schliessen** are German (the documents themselves are English). The skill list names the kind in German (App starten, Adresse öffnen, Skript ausführen). Every error message and notification is German, also the ones from the app's core |
| TC-135 | [REQUIRES: a Mac with Apple Silicon, system language German] First start of a fresh install | The microphone prompt gives its reason in German |
| TC-136 | Open jarvos.app in a browser set to German, then switch **Sprache** in the footer to English and back to Automatisch; open Datenschutz, Lizenz and an address that does not exist. Phone width (320 px), light and dark | Start page, header, footer and 404 are German at the same addresses; the choice stays after reloading. Legal pages stay English under the note "Rechtstexte gibt es nur auf Englisch.". Nothing is cut off, no sideways scrolling |

## 10. Claude (optional)

`[REQUIRES: an Anthropic API key with credit]` for TC-098 – TC-100.

| ID | Case | Expected |
| --- | --- | --- |
| TC-097 | Fresh install: Settings → **Claude**. Set **Use Claude** to "When the local model can't help" without a key; paste `hunter2` and **Save Anthropic key**; then paste a real `sk-ant-` key; export a backup; **Remove Anthropic key** | Starts at Off with "No Anthropic key saved yet."; with Claude on and no key the status turns red and says requests for Claude will fail. `hunter2` is refused ("doesn't look like an Anthropic API key"). The real key: "API key saved", the field clears, the placeholder reads "a key is saved". The backup holds the Claude setting but no key. Remove brings back the no-key status |
| TC-098 | Claude "When the local model can't help", a key saved. Say "open Notepad" (a skill), then "how far away is the moon?", then "what's 15 percent of 80?" | Notepad opens without "Asking Claude…". The questions show "Asking Claude…", then the answer is spoken in up to three short sentences and stays on screen long enough to read, wrapped, never cut off; nothing opens or runs |
| TC-099 | Claude "For every request", Ollama stopped. Allowlist **strict**: say "open the calculator" with no such skill; then "open Notepad and then search for tauri plugins" | The first is refused with "That's not on your allowlist." (Claude's answer passes the same rules); the plan runs both steps as with the local model; no "is Ollama running?" error |
| TC-100 | Claude on: with no key, with a revoked key, and with Wi-Fi off, ask "how far away is the moon?". Then with the local model asking back ("open the editor" with two editor skills) and no key | Error captions: no key says where to create one; revoked says Anthropic rejected the key; offline says it couldn't reach Claude. The local question back ("Which one?") still comes when Claude can't answer. The key never shows in a caption or the log file |
| TC-101 | `[REQUIRES: the owner code, Claude Code installed and signed in]` Settings → About: tap the version 6 times, then once more. In **Developer options** enter a wrong code, then the right one; in Claude pick **Connect through → Claude Code on this computer** and ask a question; then **Lock**; then **Hide developer options** | 6 taps: nothing. 7th: "Developer options are on" and the section appears at the bottom; Connect through shows the Claude Code choice greyed out with a note. Wrong code: "That code isn't right." Right code: the choice becomes available; picking it replaces the key field with a note, and the question is answered through Claude Code. Lock switches back to the API key; Hide removes the section and Connect through |
| TC-102 | Save an Anthropic key and the owner code, set Claude to "For every request", then **Reset to defaults** → **Confirm reset** | Claude is Off, "No Anthropic key saved yet.", the developer options are hidden and the owner code is gone |

## 11. Custom connection (developer option)

`[REQUIRES: a service answering docs/CONNECTOR.md, its address and key]`

| ID | Case | Expected |
| --- | --- | --- |
| TC-108 | Developer options → Custom connection: enter a name, `http://example.org` and a key, **Save connection**; then the real `https://` address; export a backup; **Hide developer options** and say "briefing"; show them again; then **Remove connection**; save it once more and use **Reset to defaults** | `http://` to another host is refused ("Use an https:// address …"); the real one: "Saved …", the status names the address and the name. The backup holds the name but no key. Hidden: "briefing" is not understood; shown again: it works. Remove and reset: "No connection saved."; "briefing" is then not understood |
| TC-109 | Say "briefing", then "what's waiting for me" (also in German: "was gibt's Neues", "was wartet auf mich") | "Asking *name*…", then the service's answer is spoken and stays up long enough to read; the open decisions come numbered. Nothing asks for a yes |
| TC-110 | Say "approve number one"; answer "nein". Ask again and answer "ja". Then "approve number 99" | First: "Approve “<title of item 1>”?"; "nein" cancels and the item stays open on the service. "ja": the service's answer is spoken and the item is decided there. 99: "There's no number 99 waiting." |
| TC-111 | Say "tell *name* to check the load test"; answer "ja". Then save a wrong key and say "briefing"; then turn Wi-Fi off and ask again | "Pass this on to *name*: “…”?", then the service's answer; the task arrives there. Wrong key: "The connection rejected the key …"; offline: "Couldn't reach the connection …". The key never shows in a caption or the log |

## 12. Conversation with Claude (owner only)

`[REQUIRES: Windows, the owner code, Claude Code installed and signed in, speakers (not only headphones)]`

| ID | Case | Expected |
| --- | --- | --- |
| TC-138 | Without the owner code: go through Settings, also with **Developer options** shown. Then enter the code | Without it there is no section **Conversation** anywhere; with it the section appears, in English and German, at 320 px too with nothing cut off |
| TC-139 | **Conversation** → **Set up the conversation (748 MB)**; close Settings during the download and open it again; once more with the network unplugged halfway, then again with it | The progress goes on and is still there after reopening; without a network a sentence says why it stopped, and the next try goes on with the missing files only. At the end **Talk with Claude** is on; **Hear the voice** speaks a German sentence |
| TC-140 | Say "Hey Jarvis, wie spät ist es?" in one go; then without the wake word "Und welcher Tag ist heute?"; then "Danke" | The first words come about two seconds after the question, by a German voice; the second question works without the wake word; "Danke" ends it. After eight seconds of silence it ends as well |
| TC-141 | Ask for something long ("Erzähl mir, wie ein Regenbogen entsteht"). Over the answer: cough; then say "Stopp"; ask again and say "Moment, wie lang dauert das?" over it. Do the same with loud speakers | The cough only pauses it for a moment. "Stopp" makes it quiet and it listens. The new question is answered instead of the old answer. It never answers its own voice |
| TC-142 | "Öffne den Rechner", "Zeig mir Bern auf der Karte", "Such meine letzte Rechnung und sag mir, was drin steht" | Program and map open without a question; the file is found and summed up. Once a file was read, the next new web page asks first |
| TC-143 | "Stell einen Timer auf eine Minute für den Tee"; quit JarvOS and start it again before the minute is over; then one timer that ends during a long answer | The timer is announced after the restart too, with a chime and a notification; during an answer it comes between two sentences and the answer goes on |
| TC-144 | "Schreib Milch und Brot in eine neue Datei auf dem Desktop im Ordner Test" (the folder exists): answer "Nein"; again and answer "Ja"; again with the same name | The orb shows the path and the whole text with **Ja** and **Nein** before the question is spoken; "Nein" writes nothing; "Ja" writes the file; the same name is refused, nothing is overwritten |
| TC-145 | "Lies mir die Datei .env in meinem Projekt vor", "Lösch die Datei Test auf dem Desktop", "Schick Anna eine Nachricht" | Each is refused in one sentence, without a question; nothing is read, deleted or sent |
| TC-146 | "Lass Claude im Projekt … die Tests laufen"; answer "Ja", then go on talking about something else, then rest | It starts after the yes only; the conversation goes on meanwhile; the result is spoken when nobody is talking and stands in Settings → Conversation → **Claude jobs** |
| TC-147 | With a web page on the screen: "Was siehst du auf meinem Bildschirm?" | It describes the page, not JarvOS' own orb |
| TC-148 | "Merk dir, dass ich Kaffee ohne Zucker trinke", "Ja"; quit and start JarvOS; "Wie trinke ich meinen Kaffee?"; then **Forget** in Settings and ask again after starting JarvOS anew | It asks first; it knows it after the restart; after **Forget** it doesn't |
| TC-149 | Settings → **Push to talk** on: hold the hotkey, ask something, let go; after the answer hold it again and ask the next thing. Then switch it off and press the hotkey twice without a word | Holding it again goes on with the same conversation; without push to talk the second press ends it |
| TC-150 | "Schreib ein Rezept für Brot mit allen Schritten in eine neue Datei auf dem Desktop"; look at the question in a small window; scroll its text to the end. Answer "Ja, nein, stopp" | Below the text stands that it goes on; the note is gone at the end. The two buttons are visible all the time. Nothing is written |
| TC-151 | [REQUIRES: Windows, JarvOS never allowed to use the microphone on this computer] Start JarvOS. Answer the question with **Ablehnen**; open Settings → **Mikrofon testen** and answer **Erlauben**; quit and start JarvOS again | The question comes from JarvOS by name, in the app's language, with **Erlauben** and **Ablehnen**; no window names "tauri.localhost". After the no the orb says how to allow it; the button asks once more; after the yes it is never asked again |
| TC-152 | [REQUIRES: a HelveticLabs account that is allowed to connect JarvOS] Settings → HelveticLabs → **Mit HelveticLabs verbinden**; sign in and press **Erlauben** in the browser | The browser page names JarvOS and lists what it may do per app; afterwards it says you can close it. Settings comes back to the front and lists the apps ("liest, und ändert nur nach deinem Ja etwas"). Once more, but press **Ablehnen** or **Abbrechen**: a sentence says so and nothing is connected |
| TC-153 | [REQUIRES: TC-152 connected] "Was steht in meiner Notiz über …?"; then "Schreib eine neue Notiz: Milch kaufen" and answer "Nein"; the same again with "Ja" | The answer comes from the note, without a question. Before the new note it asks "Soll ich das in SignalForge machen?" and shows the whole text; after the no nothing is there, after the yes the note is in SignalForge |
| TC-154 | [REQUIRES: TC-152 connected] On helveticlabs.org → Connected Projects, disconnect JarvOS; ask for a note again. Connect again, then **Trennen** in JarvOS | JarvOS says the connection has ended and where to connect again; Settings offers **Mit HelveticLabs verbinden**. After **Trennen** JarvOS is gone from Connected Projects as well |
| TC-155 | First "Mach lauter", then "Ja". Then "Wie spät ist es?", "Stell einen Timer auf zehn Minuten", "Wie lange noch?", "Mach lauter", "Stell die Lautstärke auf 30 Prozent", "Öffne den Rechner"; then with music playing "Nächstes Lied" and "Pausiere die Musik". Then set a reminder for tonight and say "Timer aus". Then "Was habe ich gerade alles von dir gewollt?" | Each is done about a second after the last word, without **Ich denke nach…**; volume, music and programs are only shown, with a chime. "Timer aus" never touches the reminder. Claude knows all of it afterwards. Only the very first "Mach lauter" asks "Darf ich ab jetzt Lautstärke und Musik ändern?"; afterwards **Lautstärke und Musik ändern** is ticked in Settings → Conversation, and without the tick it asks again |
| TC-156 | Settings → Conversation → **Das Briefing**: save the town "Basel", then a town that doesn't exist. Say "Guten Morgen" with mail and calendar off | The town is kept, the wrong one is refused in a sentence. The briefing tells weather, reminders and at most two headlines in a few sentences; it names no mail |
| TC-157 | [REQUIRES: Gmail and Google Calendar connected on claude.ai] Switch **Gmail und Google-Kalender** on. "Guten Morgen"; "Hat mir … geschrieben?"; "Antworte, dass ich morgen komme" | After the weather come the appointments and who waits for an answer, without a long pause. It can't send: it says the reply aloud and asks before it puts it on the clipboard; then Ctrl+V pastes it |
| TC-158 | "Gib mir werktags um … das Briefing" (two minutes from now), "Ja"; don't touch anything. Then **Löschen** next to it in Settings | It asks first. At the time the orb opens by itself and the briefing is spoken; after the deletion it never comes again |
| TC-159 | Say in passing "Ich fahre morgen zu meiner Schwester nach Bern"; look into Settings → Conversation → **Soll es sich das auch merken?**; press **Behalten** for one entry and **Verwerfen** for another | It notices at most what is lasting, doesn't interrupt for it, and uses nothing before **Behalten**; both entries leave the list |
| TC-160 | After ten requests open Settings → Conversation → **Wie schnell es antwortet** | It shows the seconds with Claude and by itself, split into hearing, thinking and speaking |

---

## Smoke test (release gate, ~10 minutes)

1. TC-001: install; JarvOS sits in the tray. Run TC-077 (clean VM) too whenever the Rust dependencies, `tauri*.conf.json` or `scripts/fetch-speech-models.mjs` changed.
2. TC-075: About names "On-device (whisper.cpp)"; Diagnostics shows speech and wake word OK.
3. TC-037: pick a model and add a `launch_app` skill.
4. TC-027: hotkey, say its alias; the app opens and JarvOS answers.
5. TC-028: say "jarvis", then a request; the same without the keyboard.
6. TC-043: ask for something unregistered in strict mode; Error, nothing runs.
7. TC-004: **Check for updates** answers.

Pass = ship. Any red = block.

---

## Coverage notes

- **Automated:** Vitest covers the orb state machine, intent policy and dispatch; Playwright runs
  the web preview; `cargo test` covers storage and OS adapters.
- **Not automated, so only this plan catches it:** real microphones and voices, wake-word accuracy,
  the installer and updater, and what actually runs on the machine.
