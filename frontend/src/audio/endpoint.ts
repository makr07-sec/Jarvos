// Notices that somebody has finished talking, from the loudness alone, so a
// command runs right after the last word instead of after the full recording
// time. When a room is too loud for that, the time limit still ends it.

/** Quieter than this is never speech (RMS, 0..1). */
const QUIET = 0.01;
/** Speech is at least this much louder than the room. */
const LOUDER = 3;
/** The room counts as at most this loud: a command that starts at once would
 *  otherwise be taken for its noise. */
const LOUDEST_ROOM = 0.012;
/** No room is quieter: a microphone that starts up, or noise suppression. */
const NO_SOUND = 0.0002;
/** A short "ja" counts, a click doesn't. */
const SPOKEN_MS = 200;
const PAUSE_MS = 1_100;

export class Endpoint {
  private room = LOUDEST_ROOM;
  private spoken = 0;
  private silent = 0;

  /** True once speech was heard and has been over for a moment. */
  feed(sound: Float32Array, rate: number): boolean {
    if (sound.length === 0) return false;
    const ms = (sound.length / rate) * 1000;
    const level = Math.sqrt(sound.reduce((sum, s) => sum + s * s, 0) / sound.length);
    // Follows a quieter room at once, a louder one within seconds.
    if (level > NO_SOUND) this.room = Math.min(level, this.room * (1 + ms / 3000), LOUDEST_ROOM);
    if (level > Math.max(QUIET, this.room * LOUDER)) {
      this.spoken += ms;
      this.silent = 0;
    } else {
      this.silent += ms;
    }
    return this.spoken >= SPOKEN_MS && this.silent >= PAUSE_MS;
  }
}
