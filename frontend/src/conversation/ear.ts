// Decides when the user speaks and when they have finished, from how likely
// each 32 ms step holds speech (src-tauri/src/speech/vad.rs), and hands over
// what was said as text.
//
// Writing down a sentence takes up to a second, so it starts at the first short
// pause. If not a word follows, the text is ready when the pause has become
// long enough. If they go on, a longer piece is kept and only what comes after
// it is still written down, so a long sentence takes no longer than a short
// one; a short piece is thrown away and heard again as a whole.

import { soundsUnfinished } from "./words";

export const RATE = 16_000;
/** Samples per step. */
export const STEP = 512;
const STEP_MS = (STEP * 1000) / RATE;
const steps = (ms: number) => Math.round(ms / STEP_MS);

const SPEECH = 0.5;
/** Going on needs less than starting, so soft word endings aren't cut. */
const STILL_SPEECH = 0.35;
/** A short, soft "Stopp" holds 3 to 5 steps of speech; a click, a knock or a cough none. */
const VOICE = 3;
/** Kept from before the first sound. */
const BEFORE = steps(480);
const PAUSE = steps(380);
/** The first short pause: writing down starts here. */
const BREATH = steps(250);
/** From this length on a piece is understood well enough on its own. */
const PIECE = steps(2_600);
/** This much silence ends a sentence that sounds complete ... */
const DONE = steps(650);
/** ... and this much one that breaks off. */
const DONE_UNFINISHED = steps(1500);
/** Nobody dictates longer than this; speech/mod.rs takes 120 s. */
const LONGEST = steps(45_000);

export interface EarDeps {
  /** One probability per STEP samples; `fresh` forgets the sound before. */
  feed(sound: Float32Array, fresh: boolean): Promise<number[]>;
  transcribe(sound: Float32Array): Promise<string>;
}

export interface EarEvents {
  /** Somebody has been talking for a moment. */
  voice(): void;
  /** They finished; "" when it held no words. `ms`: how long there was a voice,
   *  `silent`: how long ago the last of it was. */
  heard(text: string, ms: number, silent: number): void;
  /** Listening doesn't work. */
  failed(reason: unknown): void;
}

function join(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A piece that is being written down: `text` is null until it is there. */
interface Draft {
  text: string | null;
  /** How many steps of the sound it holds. */
  steps: number;
}

export class Ear {
  private listening = false;
  private fresh = true;
  private feeding = false;
  /** Sound that wasn't looked at yet. */
  private waiting: Float32Array[] = [];
  /** The steps of the current sentence, or the last ones before it. */
  private sound: Float32Array[] = [];
  private speaking = false;
  private voiced = 0;
  private told = false;
  private silent = 0;
  /** Nothing is added any more; only the text is still missing. */
  private full = false;
  /** The user said that this is all. */
  private over = false;
  /** The transcript belonging to the current pause. */
  private draft: Draft | null = null;
  /** The pieces of this sentence from before, and how many steps they hold. */
  private before: Draft[] = [];
  private taken = 0;

  constructor(
    private readonly deps: EarDeps,
    private readonly on: EarEvents,
  ) {}

  get open(): boolean {
    return this.listening;
  }

  /** True while a sentence is being spoken. */
  get hearing(): boolean {
    return this.listening && this.told;
  }

  /** `past`: sound from just before, so nothing said right after the wake
   *  word is lost. */
  start(past: Float32Array[] = []): void {
    this.listening = true;
    this.fresh = true;
    this.waiting = [];
    this.reset();
    past.forEach((p) => this.push(p));
  }

  stop(): void {
    this.listening = false;
    this.waiting = [];
    this.reset();
  }

  /** The key was pressed again: what was said so far is all. */
  finish(): void {
    if (!this.hearing || this.full) return;
    this.full = true;
    this.over = true;
    if (this.draft) this.settle();
    else this.write();
  }

  /** STEP samples from the microphone. */
  push(step: Float32Array): void {
    if (!this.listening) return;
    this.waiting.push(step);
    void this.work();
  }

  private reset(): void {
    this.sound = [];
    this.speaking = false;
    this.told = false;
    this.voiced = 0;
    this.silent = 0;
    this.full = false;
    this.over = false;
    this.draft = null;
    this.before = [];
    this.taken = 0;
  }

  private async work(): Promise<void> {
    if (this.feeding) return;
    this.feeding = true;
    try {
      while (this.listening && this.waiting.length > 0) {
        const batch = this.waiting;
        this.waiting = [];
        const fresh = this.fresh;
        this.fresh = false;
        const speech = await this.deps.feed(join(batch), fresh);
        // Started anew while this was away: the answer belongs to the old sound.
        if (!this.listening || this.fresh) continue;
        batch.forEach((step, i) => this.step(step, speech[i] ?? 0));
      }
    } catch (e) {
      this.stop();
      this.on.failed(e);
    } finally {
      this.feeding = false;
    }
  }

  private step(step: Float32Array, speech: number): void {
    if (!this.listening || this.full) return;
    this.sound.push(step);
    if (speech >= (this.speaking ? STILL_SPEECH : SPEECH)) {
      this.speaking = true;
      this.voiced++;
      this.silent = 0;
      this.goOn();
      if (!this.told && this.voiced >= VOICE) {
        this.told = true;
        this.on.voice();
      }
    } else {
      this.silent++;
      if (!this.told) {
        if (this.silent >= PAUSE) {
          this.speaking = false;
          this.voiced = 0;
        }
        if (!this.speaking && this.sound.length > BEFORE) this.sound = this.sound.slice(-BEFORE);
        return;
      }
      this.speaking = false;
      if (this.silent >= BREATH && !this.draft) this.write();
    }
    if (this.told && this.taken + this.sound.length >= LONGEST) this.finish();
    else this.settle();
  }

  /** They talk on after a pause: what was written down for it stays when it is
   *  long enough, and the sound starts anew behind it. */
  private goOn(): void {
    const draft = this.draft;
    this.draft = null;
    if (!draft || draft.steps < PIECE) return;
    this.before.push(draft);
    this.taken += draft.steps;
    this.sound = this.sound.slice(draft.steps);
  }

  /** Starts writing down what was said since the last piece. */
  private write(): void {
    const draft: Draft = { text: null, steps: this.sound.length };
    this.draft = draft;
    this.deps.transcribe(join(this.sound)).then(
      (text) => {
        draft.text = text.trim();
        // An earlier piece may be the last one that was missing.
        if (this.draft === draft || this.before.includes(draft)) this.settle();
      },
      (e: unknown) => {
        if (this.draft !== draft && !this.before.includes(draft)) return;
        this.stop();
        this.on.failed(e);
      },
    );
  }

  /** Is the sentence over? */
  private settle(): void {
    if (!this.draft) return;
    const pieces = [...this.before, this.draft].map((d) => d.text);
    if (pieces.includes(null)) return;
    // A full stop in the middle only marks where they took a breath.
    const last = pieces.length - 1;
    const text = pieces.map((t, i) => (i < last ? (t ?? "").replace(/[.…]+$/, "") : t)).filter(Boolean).join(" ");
    if (!this.over && this.silent < (soundsUnfinished(text) ? DONE_UNFINISHED : DONE)) return;
    const ms = this.voiced * STEP_MS;
    const silent = this.silent * STEP_MS;
    this.reset();
    this.on.heard(text, ms, silent);
  }
}
