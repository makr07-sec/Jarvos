# The conversation (owner only)

A spoken conversation with the owner's own Claude: it answers aloud from the first sentence on,
can be interrupted, remembers what was said, and helps on the computer. It is a **developer
option behind the owner code** (`claude.rs`), like the Claude Code path it builds on, and never
offered to other users: it uses the signed-in Claude Code of whoever runs it. Everybody else has
the one-command loop described in [`ARCHITECTURE.md`](ARCHITECTURE.md); there Claude gets no
access to the computer.

It takes over the orb, the wake word and the hotkey while all of this holds: developer options on,
owner code entered, Claude Code signed in, *Talk with Claude* on (Settings → Conversation), voice
and speech recognition downloaded. If one of them is missing, the old loop runs unchanged.
Windows only so far.

## What it may do

Decided by the owner. The rules are code (`src-tauri/src/assistant/guard.rs`), not a prompt.

| | |
| --- | --- |
| **Without asking** | read, search, open programs and web pages, set timers and reminders; read in the connected apps |
| **After a spoken yes** | write a new file, run a command, start a Claude job, remember a fact, save a note; create something or tick it off in a connected app |
| **Never** | delete, pay, send messages, read passwords and keys; change an account or its settings |

- **Every tool call passes `guard.rs` first**, through a hook that Claude Code asks before each
  call, allowed or not. Claude's reasons don't count, only what would happen: a web page or a file
  it read can have put words in its mouth.
- **A yes counts only for what is on the screen.** The exact command, path or text is shown before
  the question is spoken, and nothing said before the question is taken for an answer. No answer
  within a minute is a no. A knock is no yes either: it takes about 0.2 s of voice. Whatever
  takes a yes back in the same breath ("ja, nein, stopp") is a no.
- **Secrets**: every `.env`, key and password files, `AppData`, and every dot-folder in the user
  folder are off limits, under any name or link. Environment variables that sound like a key are
  taken away from Claude and from every command. Whatever still looks like a key is cut out of a
  command's output.
- **Web addresses**: only public ones. Once something private was read in a conversation (a file,
  the screen, a command's output), a new address asks first, because the address itself could carry
  something out. A few services that only answer (weather, Wikipedia, public transport) stay free.
- **Files** are only ever created, never overwritten, and never as something that runs.
- **Commands** that delete, overwrite, send, hide what they do or change the system are refused
  before there is a question. That is a list of known words, not a sandbox, which is why every
  command is shown in full and needs a yes. It has to be short enough to read (600 characters,
  8 lines); when a text goes on below, the orb says so.
- **Jobs** are a second Claude Code working in one project folder in the background, at most two
  at once and 45 minutes each. The yes covers changing files and running commands in that folder;
  deleting, pushing, sending and secrets stay off, and so do the folders whose files run later by
  themselves (`.git`, `.husky`, `.claude`). The project's own Claude settings and hooks are not
  used. The result is announced.
- **What it remembers** (`assistant-memory.json` in the app data folder) is listed in Settings and
  is forgotten there with one click.

- **Connected apps** (below): an app's tool that only reads runs at once, one that creates or
  ticks off asks first and shows everything it is about to send. A tool that may delete or
  overwrite, or doesn't say what it does, is never offered to Claude.

What goes where: the sound from the microphone stays on the computer and is never written to disk
(JarvOS's own sentences pass through a temporary file that is deleted at once). The recognised text, and whatever Claude reads or looks at for it, goes to Anthropic through Claude Code.

[`THREAT_MODEL.md`](THREAT_MODEL.md) has the attacks this was built against and what is left.

## How it works

```
microphone (webview, echo cancellation, always 16 kHz)
  │ 32 ms steps
  ▼
speech/vad.rs         is somebody talking?                 Silero
conversation/ear.ts   when does the sentence end?
  │ at the first short pause
  ▼
speech/recognizer.rs  sound → text                         Parakeet
conversation/talk.ts  the course of the conversation: stop, yes/no, bye, interrupting
  │
  ▼
assistant/process.rs  one Claude Code process that stays open (stream-json both ways)
assistant/tools.rs    its tools ── assistant/guard.rs decides
  │ text, piece by piece
  ▼
conversation/sentences.ts, speaker.ts   whole sentences, the next two prepared ahead
speech/voice.rs       text → sound                         Piper
```

- **The end of a sentence.** After 380 ms of silence the text is already being written down; after
  650 ms the sentence counts as finished, after 1.5 s if it breaks off ("and then the …"). Whoever
  goes on talking in between loses nothing.
- **Interrupting.** The microphone stays open while JarvOS speaks. Any voice pauses it at once; a
  noise or its own echo lets it go on, words are the next request, "stop" makes it quiet.
- **The microphone stays open between conversations** and keeps two seconds in memory, so what is
  said right after the wake word isn't lost. The wake word itself is still found by `wakeword.rs`.
- **Eight seconds without a word** end the conversation, "thanks" at once. Claude keeps what was
  said for ten minutes, then the process ends and the speech models give their memory back.
- **Languages.** It answers in the language it was spoken to. German has its own voice; English
  uses the Windows voice from Settings.
- **Timers** survive a restart (`assistant-timers.json`). One that ends while JarvOS talks is
  announced between two sentences. After a start they wait until the orb window can tell them.

## Connected apps

Settings → HelveticLabs connects JarvOS with the owner's HelveticLabs account
(`src-tauri/src/helveticlabs`). Claude can then use the apps they sign in to with it.

```
Settings            "Connect"  → the browser: sign in, see what JarvOS may do, "Allow"
helveticlabs/callback.rs       ← a one-time code at 127.0.0.1, a free port
helveticlabs/mod.rs            code + PKCE verifier → refresh token (helveticlabs.json, owner-only)
                               refresh token → one short-lived token per app
helveticlabs/mcp.rs            the app's tools and calls, over its own MCP address
assistant/tools.rs             offers them to Claude as <app>__<tool>, asks before a change
```

- **No app is named in the code.** HelveticLabs says which apps there are, where they are and what
  JarvOS may ask for. A new app appears by itself, once the owner allowed it.
- **A refresh token works once** and using it twice ends the connection, so there is one request
  at a time and the new one is on disk before anything else happens. If the answer gets lost,
  HelveticLabs takes the old one again for ten minutes, so JarvOS tries again soon by itself.
- **It ends** with *Disconnect* in Settings, on helveticlabs.org under Connected Projects, with a
  changed password, and when the owner code is removed or JarvOS is reset.
- The apps are looked up when JarvOS starts, when a conversation begins and when Settings opens,
  at most every ten minutes while none of them has a problem. A conversation keeps the list it began
  with; if an app was connected or disconnected since, the next one starts afresh.
- While SignalForge is connected this way, the key from Settings → SignalForge inbox is not used in
  the conversation.

## Speech files

About 750 MB, too big for the installer. Settings → Conversation downloads them once into the
local app data folder, from pinned addresses, each checked against its SHA-256 (`ASSETS` in
`speech/mod.rs`). They are not part of any JarvOS download.

| What | Size | Licence |
| --- | --- | --- |
| [Parakeet TDT 0.6b v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) by NVIDIA, as [ONNX int8](https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx) | 660 MB | CC-BY-4.0 |
| [Silero VAD](https://github.com/snakers4/silero-vad) | 2 MB | MIT |
| [Piper](https://github.com/rhasspy/piper) 2023.11.14-2 for Windows, started as its own program | 22 MB | MIT; it contains espeak-ng, GPL-3.0 |
| Voice [`de_DE-thorsten-medium`](https://huggingface.co/rhasspy/piper-voices) | 63 MB | CC0 |

## Why these

Measured 2026-12-26 on a laptop with an i7-1355U and no graphics card.

- **Recognition.** Parakeet writes down 3.5 to 5.4 s of German in 0.8 to 1.3 s, and gets
  "Öffne bitte Spotify und stell die Lautstärke auf 30 %." right to the letter; only made-up
  names come out wrong. The bundled Whisper base model misses every fourth word of clean German,
  the more accurate small one needs about 13 s ([`STT.md`](STT.md)). Synthetic voices, so the
  ranking counts, not the numbers.
- **Claude.** First words after 0.75 to 1.05 s with Sonnet and 0.7 to 1.2 s with Haiku when the
  process stays open; a new process adds about 0.6 s. Sonnet costs no noticeable time and is the
  better one with tools, so it is the one in use (`MODEL` in `assistant/mod.rs`).
- **All together** about three seconds from the last word to the first spoken one, on a computer
  busy with other work.
- **The list of programs** comes from the shell's own Apps folder. PowerShell's `Get-StartApps`
  gives the same list but took 16 to 25 s here.

## Checking it

Unit tests sit next to the code; `conversation/useTalk.test.tsx` runs the whole way through the orb
window with a pretend shell. With the real speech files:

```bash
JARVOS_SPEECH_DIR=<folder with the files and a few .wav> cargo test hears -- --nocapture
```

Echo cancellation, the wake word next to the open microphone, the picture of the screen and
starting programs need a real Windows computer: `ManualTestPlans.md`, section 12.
