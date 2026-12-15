# Microsoft Store listing — JarvOS

The Store listing follows this file by itself: `.github/workflows/msstore.yml` runs
`scripts/msstore.py`, which compares the Store with this file, `docs/store/` (screenshots) and
`docs/RELEASE_NOTES.md`, and submits the difference through the Microsoft Store submission API,
with the `jarvos-msix` package of the latest published release (docs/CODE_SIGNING.md → "The
Microsoft Store signs it for free"). It runs on a change to this file, on a published release and
weekly; nothing is submitted before 2026-12-19. A change here reaches the Store once the app it
describes is released: while main holds unreleased features, the Store keeps the text of the
latest published release. Keep the headings: the script reads them. Keep the texts in step with
README.md, PRIVACY.md and the EULA. Screenshots: `docs/store/*.png` (1366 px wide, made from the
orb captures in `docs/media/`), the same five in both languages (a `docs/store/de/` folder would
give German its own).

**Live since 2026-12-06:** https://apps.microsoft.com/detail/9NZF23LG77QC (Store ID 9NZF23LG77QC,
package family `HelveticLabs.JarvOS_cy01t7rbh76ra`). The English listing went in by hand on
2026-12-05; from 2026-12-19 on, the script submits every change.

## English (en-us)

### Product name

JarvOS

### Description

JarvOS is a voice assistant that runs on your PC, not in the cloud. Its whole interface is one
living orb.

Say "Jarvis" or press Ctrl+Shift+J, speak your request, and a local AI model in Ollama works out
what you want: open an app, open a website or dashboard, run one of your own scripts. JarvOS does
it and answers out loud. Speech recognition, the wake word, the model and the voice all run on
your PC.

What JarvOS may do is up to you: Settings → Skills lists every app, link and script it is allowed
to start. Strict mode refuses anything else; prompt mode asks you first.

Private by design: no account, no telemetry, no chat log, no history. The voice loop sends nothing
over the internet. Optional extras you switch on yourself: a SignalForge inbox ("remember that
...", with your own API key) and Claude as the reasoning model (with your own Anthropic key).

JarvOS needs Ollama (free, ollama.com) with a model such as llama3.2. Setup checks for it and
helps you pull a model.

Licence: free for personal use, study, research, hobby projects and noncommercial organisations
(PolyForm Noncommercial 1.0.0). The bundled wake-word models are for non-commercial use only.
Full terms: https://www.jarvos.app/eula

### What's new in this version

Filled in by the script: the docs/RELEASE_NOTES.md entry of the version in the Store package.

### Product features (one per line)

Voice assistant that runs entirely on your PC with a local AI model
Wake word ("Jarvis") or global hotkey, push-to-talk optional
Opens apps, websites and your own scripts by voice
You decide what it may start: an allowlist of skills
Answers out loud with an on-device voice
One orb with nine states shows what it is doing
English and German
No account, no telemetry, no chat log
Can start with Windows and wait in the tray

### Short description

JarvOS is a voice assistant that runs on your PC, not in the cloud. Its whole interface is one
living orb.

### Screenshot captions (in order)

1. One orb shows what JarvOS is doing
2. Listening: say what you need
3. Thinking: a local AI model works it out
4. Speaking: JarvOS answers out loud
5. Done: the app, site or script is open

### Additional license terms

Free for noncommercial use under the PolyForm Noncommercial License 1.0.0. The bundled wake-word
models are for non-commercial use only. Full terms: https://www.jarvos.app/eula

### Search terms (7 keyword fields, one each)

voice assistant, local AI, Ollama, offline assistant, wake word, privacy, hotkey

### Additional system requirements

Minimum: Windows 10 64-bit (1809 or later) with the Microsoft Edge WebView2 Runtime (included in
Windows 11), a microphone, 8 GB RAM, Ollama installed with one model. Recommended: 16 GB RAM.

### Category

Productivity

## German (de-de)

*Updated 2026-12-10 to the words the app uses (Orb, Weckwort). Not in the Store yet: the script
adds it with the first submission from 2026-12-19 on, once 1.16.0 (the release that brings German)
is published. It starts as a copy of the English listing (website, support, privacy policy) and
then gets the texts and captions below.*

### Produktname

JarvOS

### Beschreibung

JarvOS ist ein Sprachassistent, der auf deinem PC läuft, nicht in der Cloud. Die ganze Oberfläche
ist ein einziger lebendiger Orb.

Sag „Jarvis“ oder drück Ctrl+Shift+J, sag, was du brauchst, und ein lokales KI-Modell in Ollama
versteht, was du willst: eine App öffnen, eine Website oder ein Dashboard öffnen, eines deiner
eigenen Skripte starten. JarvOS erledigt es und antwortet laut. Spracherkennung, Weckwort,
Modell und Stimme laufen alle auf deinem PC.

Was JarvOS darf, bestimmst du: Einstellungen → Skills listet jede App, jeden Link und jedes Skript,
das es starten darf. Der Freigabemodus „strict“ lehnt alles andere ab, „prompt“ fragt dich zuerst.

Privat von Grund auf: kein Konto, keine Telemetrie, kein Chatverlauf. Die Sprachschleife schickt
nichts ins Internet. Optionale Extras schaltest du selbst ein: eine SignalForge-Inbox („merk dir,
dass …“, mit deinem eigenen API-Schlüssel) und Claude als Denkmodell (mit deinem eigenen
Anthropic-Schlüssel).

JarvOS braucht Ollama (gratis, ollama.com) mit einem Modell wie llama3.2. Die Einrichtung prüft das
und hilft beim Laden eines Modells.

Lizenz: gratis für private Nutzung, Studium, Forschung, Hobbyprojekte und nicht-kommerzielle
Organisationen (PolyForm Noncommercial 1.0.0). Die mitgelieferten Weckwort-Modelle sind nur
für nicht-kommerzielle Nutzung. Vollständige Bedingungen: https://www.jarvos.app/eula

### Neuerungen in dieser Version

The script uses the paragraph after a "Für x.y.z:" line for the version in the Store package;
for a version without one, the English text from docs/RELEASE_NOTES.md.

Für 1.16.0:

Mit JarvOS auf Deutsch sind jetzt auch Fehlermeldungen und Mitteilungen deutsch, ebenso die Titel
der Anleitungen und die Art jedes Skills.

### Produktfunktionen (eine pro Zeile)

Sprachassistent, der ganz auf deinem PC mit einem lokalen KI-Modell läuft
Weckwort („Jarvis“) oder globales Tastenkürzel, Push-to-Talk möglich
Öffnet Apps, Websites und eigene Skripte per Sprache
Du bestimmst, was es starten darf: eine Liste erlaubter Skills
Antwortet laut mit einer Stimme direkt auf dem PC
Ein Orb mit neun Zuständen zeigt, was gerade passiert
Deutsch und Englisch
Kein Konto, keine Telemetrie, kein Chatverlauf
Startet auf Wunsch mit Windows und wartet im Infobereich

### Kurzbeschreibung (Short description)

JarvOS ist ein Sprachassistent, der auf deinem PC läuft, nicht in der Cloud. Die ganze Oberfläche
ist ein einziger lebendiger Orb.

### Screenshot-Untertitel (in dieser Reihenfolge)

1. Ein Orb zeigt, was JarvOS gerade tut
2. Hört zu: sag, was du brauchst
3. Denkt nach: ein lokales KI-Modell versteht die Bitte
4. Spricht: JarvOS antwortet laut
5. Fertig: App, Website oder Skript ist offen

### Zusätzliche Lizenzbedingungen (Additional license terms)

Gratis für nicht-kommerzielle Nutzung unter der PolyForm Noncommercial License 1.0.0. Die
mitgelieferten Weckwort-Modelle sind nur für nicht-kommerzielle Nutzung. Vollständige
Bedingungen: https://www.jarvos.app/eula

### Suchbegriffe (7 Felder, je einer)

Sprachassistent, lokale KI, Ollama, offline, Weckwort, Datenschutz, Tastenkürzel

### Zusätzliche Systemanforderungen

Mindestens: Windows 10 64-Bit (1809 oder neuer) mit der Microsoft Edge WebView2 Runtime (in
Windows 11 enthalten), ein Mikrofon, 8 GB RAM, Ollama mit einem Modell. Empfohlen: 16 GB RAM.

## URLs and contact (both languages)

- Website: https://www.jarvos.app
- Privacy policy: https://www.jarvos.app/privacy
- Support: contact@helveticlabs.org
- Copyright and trademark info: © HelveticLabs
- Developed by: HelveticLabs
- Additional license terms: the sentence in each language above (it links https://www.jarvos.app/eula)

## Pricing and availability

Free. All markets.

## Age rating

IARC questionnaire, app type "All Other App Types", every answer No. Global Rating ID
25b83cf2-5989-8060-85c0-3fd2da094a8e (reuse it in another store that has licensed IARC).

## Notes for certification

Supplemental info → Additional Testing Information → Description (Credentials stay empty: no
account):

To test: install Ollama from https://ollama.com and run "ollama pull llama3.2". Start JarvOS, finish
the short setup, press Ctrl+Shift+J and say "open Notepad" (Notepad is a default skill), or say
"Jarvis" to wake it. Without Ollama the app opens and setup shows how to install it. No account is
needed.

Submission options → Restricted capabilities → why runFullTrust:

JarvOS is a desktop (Win32) voice assistant packaged as MSIX. Full trust is needed because it
registers a global hotkey, lives in the system tray, starts the apps, links and scripts the user
allowed in its settings, and talks to a local model server (Ollama) on http://127.0.0.1:11434. It
declares the microphone for speech input and a startup task the user can switch on in Settings. No
account.

Publishing hold: publish as soon as it passes certification.
