// Speaks sentences one after the other. The next one is prepared while the
// current one plays, so an answer sounds in one piece. It can pause (somebody
// is talking) and go on, or stop for good.

export interface Clip {
  /** 0..1, read every frame for the orb. */
  readonly level: number;
  /** Resolves when it has been heard or was stopped. */
  done: Promise<void>;
  pause(): void;
  resume(): void;
  stop(): void;
}

/** Prepares a sentence; the returned function starts it. */
export type MakeClip = (sentence: string) => Promise<() => Clip>;

interface Item {
  text: string;
  ready: Promise<(() => Clip) | null> | null;
}

/** How many sentences are prepared ahead. */
const AHEAD = 2;

export class Speaker {
  private queue: Item[] = [];
  private clip: Clip | null = null;
  private running = false;
  private paused = false;
  private wake: (() => void) | null = null;
  /** Counts up with every cut(): older work then ends by itself. */
  private era = 0;
  /** The last sentences, to recognise the own voice in the microphone. */
  private said: string[] = [];

  constructor(
    private readonly make: MakeClip,
    private readonly on: { sentence: (text: string) => void; idle: () => void },
  ) {}

  get busy(): boolean {
    return this.running;
  }

  get level(): number {
    return this.paused ? 0 : (this.clip?.level ?? 0);
  }

  get lately(): string {
    return this.said.join(" ");
  }

  say(text: string): void {
    this.queue.push({ text, ready: null });
    this.prepare();
    if (!this.running) void this.run();
  }

  /** Right after the current sentence, before everything else. */
  next(text: string): void {
    this.queue.splice(this.clip ? 0 : 1, 0, { text, ready: null });
    this.prepare();
    if (!this.running) void this.run();
  }

  pause(): void {
    if (!this.running || this.paused) return;
    this.paused = true;
    this.clip?.pause();
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.clip?.resume();
    this.wake?.();
    this.wake = null;
  }

  /** Stops at once and forgets what was still to come. */
  cut(): void {
    this.era++;
    this.queue = [];
    this.running = false;
    this.paused = false;
    this.clip?.stop();
    this.clip = null;
    this.wake?.();
    this.wake = null;
  }

  private prepare(): void {
    for (const item of this.queue.slice(0, AHEAD)) {
      item.ready ??= this.make(item.text).catch(() => null);
    }
  }

  private async run(): Promise<void> {
    const era = this.era;
    this.running = true;
    while (this.queue.length > 0) {
      const item = this.queue[0];
      const start = await item.ready;
      if (era !== this.era) return;
      this.queue.shift();
      this.prepare();
      if (this.paused) {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
        if (era !== this.era) return;
      }
      if (!start) continue;
      this.said = [...this.said.slice(-3), item.text];
      this.on.sentence(item.text);
      this.clip = start();
      await this.clip.done;
      if (era !== this.era) return;
      this.clip = null;
    }
    this.running = false;
    // Somebody spoke just as the last sentence ended: nothing is left to hold.
    this.paused = false;
    this.on.idle();
  }
}
