# JarvOS release notes

What changed in each version of JarvOS, newest first. Each download on the public download page carries its entry.

## 1.17.0 (2027-01-02)

### New

- Settings → World Monitor: **Open World Monitor** opens the World Monitor website in your browser. It is a third-party service, free for personal use only, and its own privacy rules apply.

## 1.16.1 (2026-12-27)

### Fixed

- When Ollama hangs, JarvOS no longer keeps thinking forever: after five minutes it says that the local model took too long, and you can ask again.

## 1.16.0 (2026-12-14)

### New

- jarvos.app speaks German too. It follows your browser's language, and you can switch at the bottom of the page. Legal texts stay in English.
- On a Mac set to German, the microphone question explains itself in German.

### Changed

- With JarvOS in German, error messages and notifications are now German as well, as are the document titles and the kind of each skill. Before, many of them still appeared in English.

## 1.15.0 (2026-12-03)

### New

- JarvOS is getting ready for the Microsoft Store. A copy installed from the Store opens without the Windows security warning, gets its updates from the Store and can still start when you sign in. The downloads on jarvos.app keep updating themselves as before.

## 1.14.2 (2026-12-02)

### Changed

- Settings → About: the EULA now opens on the JarvOS website, formatted like the other pages, instead of showing plain text on GitHub.

## 1.14.1 (2026-11-28)

### Changed

- New licence: JarvOS is free for personal use, study, research, hobby projects and noncommercial organisations (PolyForm Noncommercial License 1.0.0). Using it for a business needs a commercial license: contact@helveticlabs.org. Settings → About shows it. The wake word stays for noncommercial use only, also with a commercial license.

## 1.14.0 (2026-11-27)

### New

- A gear at the top right of the orb opens **Settings** straight away, without going through the tray icon.

## 1.13.0 (2026-11-14)

### New

- JarvOS in German: choose **Deutsch** under **Settings → Audio & Voice → Language**, and Settings, the first-start guide, the orb and the tray menu are in German too. With **English + Deutsch** they follow your system language.
- The first start sets up Ollama with you: **Get Ollama** opens the download page, JarvOS notices when Ollama is running, and **Download Llama 3.2** loads a model with one click and shows how far it is. Settings → Model has the same buttons.
- The macOS and Linux previews now listen on your computer too, in English and German, with nothing to install.

### Fixed

- Uninstalling JarvOS also removes its start at sign-in; updates keep it.
- A skill alias with a comma in it is now split the same way when you import a skill pack as in the skill form.
- Security improvements.

## 1.12.0 (2026-11-13)

### New

- JarvOS can start when you sign in to Windows: tick **Settings → Activation → Start JarvOS when I sign in to Windows**. It starts quietly in the tray, so the wake word and hotkey work right away. Off by default.

## 1.11.0 (2026-11-13)

### New

- Skill packs: under **Settings → Skills → Skill packs** add ready-made sets with one click: Wikipedia and translation, Spotify and YouTube Music, Gmail, Calendar and Drive, and Windows tools.
- **Export skills** saves your skills to a file, and **Import skill pack** adds skills from one, on another computer or from someone else. You see what a pack adds before anything is saved; imported skills ask before they run, and imported apps and scripts stay off until you switch them on.

## 1.10.0 (2026-11-13)

### New

- Ask what your notes say: "what do my notes say about the pricing?" or "search my notes for Anna" (also in German: "was steht in meinen Notizen zu …"). JarvOS reads out your best matching SignalForge note with a short excerpt and names up to two more. Switch it on under **Settings → SignalForge inbox → Search and read out my notes** (off by default, since anyone nearby hears the notes); it uses the SignalForge key you already saved there. Only the topic words are sent, and a note locked with a PIN is never read out or named.

## 1.9.0 (2026-11-12)

### Improved

- Behind-the-scenes improvements.

## 1.8.0 (2026-11-12)

### New

- JarvOS speaks German. Under **Settings → Audio & Voice → Language** pick *Deutsch*, or *English + Deutsch*: then JarvOS hears which language you speak and answers in the same one, for every command anew. German replies use a German Windows voice if one is installed.
- "Ja", "klar", "nein" and "lieber nicht" work as answers when JarvOS asks.
- The installer now includes a speech model for German, so it is about 60 MB larger.

## 1.7.0 (2026-11-12)

### New

- Claude, if you want it: under **Settings → Claude** JarvOS can hand Claude the requests the local model can't handle, or every request. Off by default. It uses your own Anthropic API key, and what you said and your skill names go to Anthropic only while it is on. Claude never runs anything itself: every action still goes through your skills and permissions.
- With Claude on, you can ask questions ("how far away is the moon?"). The answer is spoken and stays on screen long enough to read.

## 1.6.0 (2026-11-12)

### New

- Ask for several things at once: "open Notepad and then the calculator" runs up to four steps in the order you said them. If one step isn't allowed, nothing runs and JarvOS tells you which one; if a step needs your yes, it asks once for all of them.
- Ready-made skills for every computer: web search, maps, YouTube, and a search for the text on your clipboard. Older installs add them under **Settings → Skills → Add ready-made skills**.
- "What time is it?" and "what's today's date?" are answered from your computer's clock.
- Each skill has a **When asked** choice: ask me first, do it and say so, or do it quietly without a spoken reply.
- Skills can use `{date}` for today's date and, in web addresses, `{clipboard}` for the text on the clipboard.

### Fixed

- Words you say for a search arrive in full, also with "&" or "?" in them.
- Security improvements.

## 1.5.0 (2026-11-07)

### New

- Settings opens the user guide, the skill reference and the third-party licenses inside the app.

## 1.4.1 (2026-11-06)

### Fixed

- About and **Copy diagnostics** show the real version number.
- **Report an issue** and the EULA link in About open pages that work.
- Security improvements.

## 1.4.0 (2026-11-05)

### New

- Rewrite selected text: select text anywhere, press your hotkey, and the on-device model rewrites it in place. Off by default; switch it on under **Settings → Activation**.
- "Remember …" and "Remind me …" can save a note to your SignalForge inbox. Optional, with your own SignalForge API key; nothing is sent unless you set it up.

## 1.3.1 (2026-10-05)

### Fixed

- The installers include the speech models, so JarvOS can hear you right after installing, without going online.
- The wake word responds.

## 1.3.0 (2026-10-01)

### Fixed

- Long text wraps instead of being cut off.
- JarvOS finds new versions on the public download page.
- The jarvos.app header fits a small phone screen, and a missing page shows a proper "not found" page.

### Improved

- Security improvements on jarvos.app.

## 1.2.9 (2026-09-22)

### Fixed

- Links on jarvos.app point to the public download page.

## 1.2.8 (2026-09-22)

### Changes

- First version on the public download page. The macOS download is for Macs with Apple silicon.

## 1.2.7 (2026-09-22)

### Fixed

- Automatic updates can be verified and installed.

## 1.2.6 (2026-09-22)

### Changes

- Behind-the-scenes improvements; nothing changes for you.

## 1.2.5 (2026-09-22)

### Changes

- Behind-the-scenes improvements; nothing changes for you.

## 1.2.4 (2026-09-22)

### Changes

- Behind-the-scenes improvements; nothing changes for you.

## 1.2.3 (2026-09-22)

### Changes

- Behind-the-scenes improvements to updates.

## 1.2.2 (2026-09-22)

### Changes

- Behind-the-scenes improvements; nothing changes for you.

## 1.2.1 (2026-09-22)

### Changes

- Behind-the-scenes improvements; nothing changes for you.

## 1.2.0 (2026-09-21)

### Improved

- Without a microphone, JarvOS keeps running in a limited mode instead of failing.
- The macOS build is notarized.
- JarvOS has its website at jarvos.app.

## 1.1.3 (2026-09-19)

### Changes

- Behind-the-scenes improvements; nothing changes for you.

## 1.1.2 (2026-09-19)

### Changes

- Behind-the-scenes improvements; nothing changes for you.

## 1.1.1 (2026-09-19)

### Changes

- Behind-the-scenes improvements; nothing changes for you.

## 1.1.0 (2026-08-06)

### Improved

- More reliable voice input and replies.

## 1.0.0 (2026-07-06)

### New

- First version. JarvOS is a voice assistant that runs on your machine: no cloud, no account, no history log.
- Summon it with the wake word or a hotkey from anywhere; the orb shows what it is doing.
- Permission modes decide which apps and links it may open and whether it may run scripts.
