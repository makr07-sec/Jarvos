# Microsoft Store listing — JarvOS

Copy these into Partner Center → JarvOS → submission → Store listings: English (en-us) and German
(de-de). Keep them in step with README.md, PRIVACY.md and the EULA. Package: the `jarvos-msix`
artifact of the release run (docs/CODE_SIGNING.md → "The Microsoft Store signs it for free").
Screenshots: `docs/store/*.png` (1366 px wide, made from the orb captures in `docs/media/`).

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
(PolyForm Noncommercial 1.0.0). Business use needs a commercial licence:
contact@helveticlabs.org. The bundled wake-word models are for non-commercial use only.

### What's new in this version

First release in the Microsoft Store. Updates now arrive through the Store.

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

### Search terms

voice assistant, local AI, Ollama, offline assistant, wake word, privacy, hotkey

### Additional system requirements

Minimum: Windows 10 64-bit (1809 or later) with the Microsoft Edge WebView2 Runtime (included in
Windows 11), a microphone, 8 GB RAM, Ollama installed with one model. Recommended: 16 GB RAM.

### Category

Productivity

## German (de-de)

### Produktname

JarvOS

### Beschreibung

JarvOS ist ein Sprachassistent, der auf deinem PC läuft, nicht in der Cloud. Die ganze Oberfläche
ist eine einzige lebendige Kugel.

Sag „Jarvis“ oder drück Ctrl+Shift+J, sprich deinen Wunsch, und ein lokales KI-Modell in Ollama
versteht, was du willst: eine App öffnen, eine Website oder ein Dashboard öffnen, eines deiner
eigenen Skripte starten. JarvOS erledigt es und antwortet laut. Spracherkennung, Aktivierungswort,
Modell und Stimme laufen alle auf deinem PC.

Was JarvOS darf, bestimmst du: Einstellungen → Skills listet jede App, jeden Link und jedes Skript,
das es starten darf. Der strenge Modus lehnt alles andere ab, der Nachfrage-Modus fragt dich zuerst.

Privat von Grund auf: kein Konto, keine Telemetrie, kein Chatverlauf. Die Sprachschleife schickt
nichts ins Internet. Optionale Extras schaltest du selbst ein: eine SignalForge-Inbox („merk dir,
dass …“, mit deinem eigenen API-Schlüssel) und Claude als Denkmodell (mit deinem eigenen
Anthropic-Schlüssel).

JarvOS braucht Ollama (gratis, ollama.com) mit einem Modell wie llama3.2. Die Einrichtung prüft das
und hilft beim Laden eines Modells.

Lizenz: gratis für private Nutzung, Studium, Forschung, Hobbyprojekte und nicht-kommerzielle
Organisationen (PolyForm Noncommercial 1.0.0). Für Firmen braucht es eine kommerzielle Lizenz:
contact@helveticlabs.org. Die mitgelieferten Aktivierungswort-Modelle sind nur für nicht-kommerzielle
Nutzung.

### Neuerungen in dieser Version

Erste Version im Microsoft Store. Updates kommen jetzt über den Store.

### Produktfunktionen (eine pro Zeile)

Sprachassistent, der ganz auf deinem PC mit einem lokalen KI-Modell läuft
Aktivierungswort („Jarvis“) oder globale Tastenkombination, Push-to-Talk möglich
Öffnet Apps, Websites und eigene Skripte per Sprache
Du bestimmst, was es starten darf: eine Liste erlaubter Skills
Antwortet laut mit einer Stimme direkt auf dem PC
Eine Kugel mit neun Zuständen zeigt, was gerade passiert
Deutsch und Englisch
Kein Konto, keine Telemetrie, kein Chatverlauf
Startet auf Wunsch mit Windows und wartet im Infobereich

### Suchbegriffe

Sprachassistent, lokale KI, Ollama, offline, Aktivierungswort, Datenschutz, Tastenkombination

### Zusätzliche Systemanforderungen

Mindestens: Windows 10 64-Bit (1809 oder neuer) mit der Microsoft Edge WebView2 Runtime (in
Windows 11 enthalten), ein Mikrofon, 8 GB RAM, Ollama mit einem Modell. Empfohlen: 16 GB RAM.

## URLs and contact (both languages)

- Website: https://www.jarvos.app
- Privacy policy: https://www.jarvos.app/privacy
- Support: contact@helveticlabs.org
- Additional licence terms: https://www.jarvos.app/eula
- Copyright: © HelveticLabs

## Pricing and availability

Free. All markets.

## Notes for certification

JarvOS is a desktop (Win32) voice assistant packaged as MSIX with runFullTrust. Full trust is needed
because it registers a global hotkey, lives in the system tray, starts the apps, links and scripts
the user allowed, and talks to a local model server (Ollama) on http://127.0.0.1:11434. It declares
the microphone for speech input and a startup task the user can switch on in Settings. No account.

To test: install Ollama from https://ollama.com and run `ollama pull llama3.2`. Start JarvOS, finish
the short setup, press Ctrl+Shift+J and say "open Notepad" (Notepad is a default skill), or say
"Jarvis" to wake it. Without Ollama the app opens and setup shows how to install it.
