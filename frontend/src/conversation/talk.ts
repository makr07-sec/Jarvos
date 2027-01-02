// The conversation: listens, passes on what was said, speaks the answer while
// it is still being written, and listens again. Everything it touches is
// handed in, so the whole flow is tested without a microphone or Claude.
//
// closed → listening → thinking → speaking → listening → ... → closed
//
// Small, clear requests (the time, a timer, louder, open a program) are
// answered by JarvOS itself in src-tauri/src/assistant/reflex.rs, without
// waiting for Claude.

import type { OrbState } from "../types";
import type { VoiceLang } from "../i18n/voice";
import { Sentences } from "./sentences";
import type { Speaker } from "./speaker";
import { command, isEcho, isNoise, langOf, withoutWakeWord, yesOrNo } from "./words";

/** Silence for this long ends the conversation; Claude still remembers it. */
export const LISTEN_MS = 8_000;
/** Typing takes longer. */
const TYPE_MS = 60_000;
/** Then the memory of it is dropped and Claude Code ends. */
export const FORGET_MS = 10 * 60_000;
const ERROR_HOLD_MS = 2_600;
/** Somebody has to have started talking this long before `voice()` fires. */
const VOICE_LAG_MS = 300;
/** A spoken yes to a question holds at least this much voice. The recogniser
 *  turns a mere knock into "Yeah.". */
const YES_MS = 190;

export interface Question {
  id: number;
  en: string;
  de: string;
  /** What exactly would be done: the command, the file, the address. */
  detail: string;
}

export type AssistantEvent =
  | { kind: "text"; text: string }
  | { kind: "tool"; name: string }
  | { kind: "done"; error: string | null }
  | { kind: "ask"; id: number; question: Omit<Question, "id"> }
  | { kind: "ask_over"; id: number }
  /** `run`: a routine whose text is a request to carry out now. */
  | { kind: "timer"; text: string; late: boolean; run: boolean }
  | { kind: "job"; job: { title: string; state: string; result: string } }
  /** JarvOS changed the list of timers by itself; only Settings needs it. */
  | { kind: "timers" }
  | { kind: "closed" };

/** What JarvOS did by itself: said aloud, or only shown. */
export interface Reply {
  text: string;
  speak: boolean;
}

/** From the last word to the first sound of the answer, in milliseconds. */
export interface Timing {
  /** Until the words were written down ... */
  hear: number;
  /** ... until the first words of the answer were there ... */
  think: number;
  /** ... and until they could be heard. */
  speak: number;
  /** Answered without Claude. */
  own: boolean;
}

export interface TalkView {
  /** False between conversations. */
  open: boolean;
  orb: OrbState;
  caption: string;
  echo: string;
  question: Question | null;
  lang: VoiceLang;
}

export interface TalkDeps {
  ear: { start(withPast: boolean): void; stop(): void; finish(): void; readonly hearing: boolean; /** No microphone: requests are typed. */ readonly deaf: boolean };
  speaker: Pick<Speaker, "say" | "next" | "pause" | "resume" | "cut" | "busy" | "lately">;
  assistant: {
    open(): Promise<void>;
    say(text: string): Promise<void>;
    /** Null when it takes Claude. */
    reflex(text: string, german: boolean): Promise<Reply | null>;
    interrupt(): void;
    answer(id: number, yes: boolean): void;
    close(): void;
  };
  /** A short sound: JarvOS is listening. */
  chime(): void;
  show(): void;
  hide(): void;
  /** Something went wrong; a toast when the orb is hidden. */
  report(message: string): void;
  changed(view: TalkView): void;
  /** How long the user waited for an answer. */
  measured(timing: Timing): void;
  now(): number;
}

type Mode = "closed" | "listening" | "thinking" | "speaking" | "ending";

const TEXT = {
  listening: { en: "Listening…", de: "Ich höre…" },
  thinking: { en: "Thinking…", de: "Ich denke nach…" },
  done: { en: "Done.", de: "Erledigt." },
  gone: { en: "Claude Code stopped unexpectedly.", de: "Claude Code hat unerwartet aufgehört." },
  failed: { en: "That didn't work.", de: "Das hat nicht geklappt." },
};

/** What the orb says while Claude does something. */
const DOING: Record<string, { en: string; de: string }> = {
  WebSearch: { en: "Searching the web…", de: "Ich suche im Web…" },
  WebFetch: { en: "Reading a page…", de: "Ich lese eine Seite…" },
  Read: { en: "Reading a file…", de: "Ich lese eine Datei…" },
  find_files: { en: "Looking for files…", de: "Ich suche nach Dateien…" },
  search_text: { en: "Looking through files…", de: "Ich durchsuche Dateien…" },
  list_folder: { en: "Looking into a folder…", de: "Ich schaue in einen Ordner…" },
  open: { en: "Opening…", de: "Ich öffne…" },
  look_at_screen: { en: "Looking at the screen…", de: "Ich schaue auf den Bildschirm…" },
  set_timer: { en: "Setting the timer…", de: "Ich stelle den Timer…" },
  set_reminder: { en: "Setting the reminder…", de: "Ich stelle die Erinnerung…" },
  run_command: { en: "Running a command…", de: "Ich führe einen Befehl aus…" },
  write_file: { en: "Writing a file…", de: "Ich schreibe eine Datei…" },
  start_job: { en: "Preparing the job…", de: "Ich bereite den Auftrag vor…" },
  search_notes: { en: "Looking through your notes…", de: "Ich schaue in deinen Notizen nach…" },
  briefing: { en: "Looking at your day…", de: "Ich schaue, was heute ansteht…" },
  mail_and_calendar: { en: "Looking at mail and calendar…", de: "Ich schaue in Mails und Kalender…" },
};

export class Talk {
  private mode: Mode = "closed";
  private view: TalkView;
  private sentences = new Sentences();
  /** Claude is still answering. */
  private pending = false;
  /** Something of the current answer was spoken or shown. */
  private answered = false;
  private question: Question | null = null;
  /** When the question began to sound: an earlier "yes" isn't its answer. */
  private askedAt = 0;
  private voiceAt = 0;
  /** When the last answer was over. */
  private spokeUntil = 0;
  /** What Claude is doing right now, for the caption. */
  private doing: { en: string; de: string } | null = null;
  /** Timers and jobs that wait until the current answer is over. */
  private news: string[] = [];
  /** Timers that come right after the current sentence. */
  private urgent: string[] = [];
  /** Routines that wait until this is over. */
  private routines: string[] = [];
  /** When the last word of the request ended, and what has happened since. */
  private clock: { said: number; heard: number; answer: number; own: boolean } | null = null;
  private opening: Promise<void> = Promise.resolve();
  private quiet: ReturnType<typeof setTimeout> | undefined;
  private forget: ReturnType<typeof setTimeout> | undefined;
  /** Counts up with every request and every end: late failures are dropped. */
  private turn = 0;

  constructor(
    private readonly deps: TalkDeps,
    lang: VoiceLang,
  ) {
    this.view = { open: false, orb: "idle", caption: "", echo: "", question: null, lang };
  }

  get open(): boolean {
    return this.mode !== "closed";
  }

  // ---------- what the user does ----------

  /** Wake word, hotkey, space or a click on the orb. `held`: push to talk,
   *  the key stays down while they speak. */
  summon(byVoice: boolean, held = false): void {
    if (this.mode === "listening" && held) {
      this.waitForWords();
      return;
    }
    if (this.mode === "listening") {
      // Pressed again: what was said is all, or it wasn't meant.
      if (this.deps.ear.hearing) this.deps.ear.finish();
      else this.end();
      return;
    }
    if (this.mode === "thinking" || this.mode === "speaking") {
      this.stopAnswer();
      this.listen();
      return;
    }
    this.start(byVoice);
  }

  private start(byVoice: boolean): void {
    clearTimeout(this.forget);
    clearTimeout(this.quiet);
    this.deps.speaker.cut();
    this.opening = this.deps.assistant.open();
    this.opening.catch((e: unknown) => this.fail(e));
    this.deps.chime();
    this.deps.ear.start(byVoice);
    this.listen();
  }

  /** Push to talk: the key was let go. */
  finish(): void {
    if (this.mode === "listening") this.deps.ear.finish();
  }

  /** Esc, a click next to the orb, or "danke". */
  dismiss(): void {
    if (this.mode === "closed") {
      this.deps.speaker.cut();
      this.deps.hide();
      return;
    }
    this.stopAnswer();
    this.end();
  }

  /** This conversation is replaced by another one; nothing of it may happen
   *  later. */
  dispose(): void {
    this.mode = "closed";
    this.pending = false;
    this.news = [];
    this.urgent = [];
    this.routines = [];
    this.turn++;
    clearTimeout(this.quiet);
    clearTimeout(this.forget);
  }

  /** A typed request, or an answer to the question. */
  typed(text: string): void {
    if (this.mode === "closed" || this.mode === "ending") return;
    // The question is on the screen, whether it was spoken yet or not.
    this.voiceAt = Number.POSITIVE_INFINITY;
    if (this.question) this.askedAt = this.deps.now();
    this.clock = null;
    this.take(text.trim());
  }

  /** The buttons below the question. */
  answer(yes: boolean): void {
    const q = this.question;
    if (!q) return;
    this.question = null;
    this.deps.assistant.answer(q.id, yes);
    this.deps.speaker.cut();
    this.keepTimers();
    this.think();
  }

  // ---------- what the ear says ----------

  /** Somebody is talking: hold the answer, they may want to say something. */
  voice(): void {
    this.voiceAt = this.deps.now() - VOICE_LAG_MS;
    clearTimeout(this.quiet);
    if (this.mode === "speaking") {
      this.deps.speaker.pause();
      this.show({ orb: "listening" });
    }
  }

  heard(raw: string, ms: number, silent = 0): void {
    if (this.mode === "closed" || this.mode === "ending") return;
    const text = withoutWakeWord(raw);
    const during = this.mode === "speaking" || this.voiceAt < this.spokeUntil;
    const own = during && command(text) === null && yesOrNo(text) === null && isEcho(text, this.deps.speaker.lately);
    const doubtful = this.question !== null && ms < YES_MS && yesOrNo(text) === "yes";
    if (isNoise(text) || own || doubtful) {
      this.goOn();
      return;
    }
    const now = this.deps.now();
    this.clock = { said: now - silent, heard: now, answer: 0, own: false };
    this.take(text);
  }

  earFailed(reason: unknown): void {
    if (this.open) this.fail(reason);
  }

  // ---------- what the assistant says ----------

  event(e: AssistantEvent): void {
    switch (e.kind) {
      case "text":
        if (!this.pending) break;
        this.firstWords();
        this.doing = null;
        this.sentences.push(e.text).forEach((s) => this.speak(s));
        break;
      case "tool":
        if (!this.pending) break;
        this.sentences.flush().forEach((s) => this.speak(s));
        this.doing = DOING[e.name] ?? null;
        if (this.mode === "thinking") this.think();
        break;
      case "ask":
        this.ask({ id: e.id, ...e.question });
        break;
      case "ask_over":
        if (this.question?.id !== e.id) break;
        this.question = null;
        if (this.deps.speaker.busy) this.show({ question: null });
        else this.think();
        break;
      case "done":
        this.done(e.error);
        break;
      case "timer":
        if (e.run) this.carryOut(e.text);
        else this.tell(this.timerText(e.text, e.late), true);
        break;
      case "job":
        this.tell(this.jobText(e.job));
        break;
      case "closed":
        if (this.pending) this.done(TEXT.gone[this.view.lang]);
        break;
    }
  }

  // ---------- what the speaker says ----------

  /** This sentence starts now: its text is the caption. */
  sentence(text: string): void {
    this.urgent = this.urgent.filter((t) => t !== text);
    if (this.question && this.askedAt === 0 && text === this.question[this.view.lang]) this.askedAt = this.deps.now();
    if (this.mode === "closed") return;
    const c = this.clock;
    if (c && c.answer > 0) {
      this.clock = null;
      this.deps.measured({ hear: c.heard - c.said, think: c.answer - c.heard, speak: this.deps.now() - c.answer, own: c.own });
    }
    if (this.mode !== "ending") this.mode = "speaking";
    this.show({ orb: this.question ? "awaiting" : this.mode === "ending" ? "error" : "speaking", caption: text });
  }

  /** Everything was spoken. */
  idle(): void {
    if (this.mode === "ending") {
      this.quiet = setTimeout(() => this.end(), ERROR_HOLD_MS);
      return;
    }
    if (this.mode === "closed") {
      const news = this.news.shift();
      if (news !== undefined) this.say(news);
      else this.nextRoutine();
      return;
    }
    this.spokeUntil = this.deps.now();
    if (this.question) this.show({ orb: "awaiting" });
    else if (this.pending) this.think();
    else this.next();
  }

  // ---------- inside ----------

  private take(text: string): void {
    const q = this.question;
    if (q && this.askedAt > 0 && this.voiceAt >= this.askedAt) {
      const answer = yesOrNo(text);
      if (answer) {
        this.show({ echo: `“${text}”` });
        this.answer(answer === "yes");
        return;
      }
    }
    switch (command(text)) {
      case "stop":
        if (this.mode === "listening") {
          this.end();
        } else {
          this.stopAnswer();
          this.listen();
        }
        return;
      case "bye":
        this.stopAnswer();
        this.end();
        return;
      default:
        this.request(text);
    }
  }

  private request(text: string): void {
    if (!text) return;
    this.stopAnswer();
    clearTimeout(this.quiet);
    this.show({ lang: langOf(text, this.view.lang), echo: `“${text}”` });
    this.sentences = new Sentences();
    this.doing = null;
    this.pending = true;
    this.answered = false;
    this.think();
    const turn = ++this.turn;
    this.deps.assistant
      .reflex(text, this.view.lang === "de")
      .catch(() => null)
      .then((reply) => {
        if (this.turn !== turn) return;
        if (reply) this.didIt(reply);
        else this.askClaude(text, turn);
      });
  }

  /** JarvOS did it by itself. */
  private didIt(reply: Reply): void {
    this.pending = false;
    if (this.clock) this.clock.own = true;
    this.firstWords();
    if (reply.speak) {
      this.speak(reply.text);
      return;
    }
    this.clock = null;
    this.deps.chime();
    this.show({ caption: reply.text });
    this.next(true);
  }

  private firstWords(): void {
    if (this.clock && this.clock.answer === 0) this.clock.answer = this.deps.now();
  }

  private askClaude(text: string, turn: number): void {
    // Starts Claude Code anew if it ended since.
    this.opening = this.opening.then(() => this.deps.assistant.open());
    this.opening
      .then(() => {
        if (this.turn === turn) return this.deps.assistant.say(text);
      })
      .catch((e: unknown) => {
        if (this.turn === turn) this.fail(e);
      });
  }

  private speak(sentence: string): void {
    this.answered = true;
    this.deps.speaker.say(sentence);
  }

  private done(error: string | null): void {
    if (!this.pending) return;
    this.pending = false;
    if (error) {
      this.fail(error);
      return;
    }
    this.sentences.flush().forEach((s) => this.speak(s));
    if (this.deps.speaker.busy) return;
    if (!this.answered) this.show({ caption: TEXT.done[this.view.lang] });
    this.next(!this.answered);
  }

  private ask(question: Question): void {
    if (!this.pending) {
      this.deps.assistant.answer(question.id, false);
      return;
    }
    this.sentences.flush().forEach((s) => this.speak(s));
    this.question = question;
    this.askedAt = 0;
    const words = question[this.view.lang];
    // The voice needs a moment; the question and its details are there at once.
    this.show(this.deps.speaker.busy ? { question } : { question, orb: "awaiting", caption: words });
    this.deps.show();
    this.speak(words);
  }

  /** Drops the current answer, spoken and unspoken. An open question is a no. */
  private stopAnswer(): void {
    this.deps.speaker.cut();
    this.keepTimers();
    this.turn++;
    if (this.pending) this.deps.assistant.interrupt();
    this.pending = false;
    this.question = null;
    this.show({ question: null });
  }

  /** Timers nobody has heard yet come after the next answer. */
  private keepTimers(): void {
    this.news.unshift(...this.urgent);
    this.urgent = [];
  }

  /** The sound was nothing: go on where we were. */
  private goOn(): void {
    if (this.mode === "speaking") {
      this.show({ orb: this.question ? "awaiting" : "speaking" });
      this.deps.speaker.resume();
      // Between two sentences nothing was left to resume.
      if (!this.deps.speaker.busy) this.idle();
    } else if (this.mode === "listening") {
      this.waitForWords();
    }
  }

  /** A routine is due: JarvOS does it as if the user had just said it, as
   *  soon as nothing else is going on. A reminder that is about to be spoken
   *  comes first. */
  private carryOut(text: string): void {
    const free = !this.deps.speaker.busy && (this.mode === "closed" || (this.mode === "listening" && !this.deps.ear.hearing));
    if (!free) {
      this.routines.push(text);
      return;
    }
    this.clock = null;
    if (this.mode === "closed") {
      this.deps.show();
      this.start(false);
    }
    this.request(text);
  }

  /** After an answer: news and routines that came meanwhile, else listen again. */
  private next(keepCaption = false): void {
    const news = this.news.shift();
    if (news !== undefined) {
      this.say(news);
      return;
    }
    const routine = this.routines.shift();
    if (routine !== undefined) {
      this.clock = null;
      this.request(routine);
      return;
    }
    this.listen(keepCaption);
  }

  private listen(keepCaption = false): void {
    this.mode = "listening";
    this.show(keepCaption ? { orb: "listening" } : { orb: "listening", caption: TEXT.listening[this.view.lang] });
    this.waitForWords();
  }

  private waitForWords(): void {
    clearTimeout(this.quiet);
    if (this.deps.ear.hearing) return;
    this.quiet = setTimeout(() => this.end(), this.deps.ear.deaf ? TYPE_MS : LISTEN_MS);
  }

  private think(): void {
    this.mode = "thinking";
    this.show({ orb: "thinking", caption: (this.doing ?? TEXT.thinking)[this.view.lang], question: this.question });
  }

  private fail(reason: unknown): void {
    if (this.mode === "closed" || this.mode === "ending") return;
    const message = (reason instanceof Error ? reason.message : String(reason ?? "")) || TEXT.failed[this.view.lang];
    this.stopAnswer();
    this.deps.ear.stop();
    clearTimeout(this.quiet);
    this.mode = "ending";
    this.show({ orb: "error", caption: message, echo: "" });
    this.deps.report(message);
    this.deps.speaker.say(message);
  }

  /** Back to rest. Claude keeps the conversation for a while. */
  private end(): void {
    clearTimeout(this.quiet);
    this.deps.ear.stop();
    this.mode = "closed";
    this.show({ open: false, orb: "idle", caption: "", echo: "", question: null });
    this.deps.hide();
    clearTimeout(this.forget);
    this.forget = setTimeout(() => this.deps.assistant.close(), FORGET_MS);
    const news = this.news.shift();
    if (news !== undefined) this.say(news);
    else this.nextRoutine();
  }

  /** Nothing is open: a routine that waited may begin. */
  private nextRoutine(): void {
    const routine = this.routines.shift();
    if (routine !== undefined) this.carryOut(routine);
  }

  /** A job is announced as soon as nobody else is talking, a timer already
   *  between two sentences of an answer. */
  private tell(text: string, now = false): void {
    if (now && !this.question && (this.mode === "speaking" || this.mode === "thinking")) {
      this.urgent.push(text);
      this.deps.speaker.next(text);
      return;
    }
    if (this.mode === "closed" ? this.deps.speaker.busy : this.mode !== "listening" || this.deps.ear.hearing) {
      this.news.push(text);
      return;
    }
    this.say(text);
  }

  private say(text: string): void {
    clearTimeout(this.quiet);
    const parts = new Sentences();
    [...parts.push(text), ...parts.flush()].forEach((s) => this.deps.speaker.say(s));
  }

  private timerText(text: string, late: boolean): string {
    if (this.view.lang === "de") {
      return `${late ? "Während JarvOS aus war, ist etwas abgelaufen" : "Es ist so weit"}: ${text || "dein Timer ist abgelaufen"}.`;
    }
    return `${late ? "While JarvOS was off, this came up" : "It's time"}: ${text || "your timer is over"}.`;
  }

  private jobText(job: { title: string; state: string; result: string }): string {
    const ok = job.state === "done";
    const head =
      this.view.lang === "de"
        ? `Der Auftrag ${job.title} ist ${ok ? "fertig" : "nicht fertig geworden"}.`
        : `The job ${job.title} ${ok ? "is done" : "didn't finish"}.`;
    return `${head} ${job.result}`;
  }

  private show(change: Partial<TalkView>): void {
    this.view = { ...this.view, open: this.mode !== "closed", ...change };
    this.deps.changed(this.view);
  }
}
