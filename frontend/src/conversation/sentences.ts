// Cuts Claude's answer into sentences while it is still being written, so the
// voice can start with the first one.

/** A dot after one of these doesn't end a sentence. */
const SHORT = new Set(
  "ca bzw usw nr dr prof hr fr st mr mrs ms evtl inkl exkl max min std sek mio mrd tel str vgl vs etc approx no".split(" "),
);
/** From this length on, the first part may end at a comma: the voice starts sooner. */
const FIRST_PART = 28;
/** ... but only when enough follows: "für den Tee," + "läuft." sounds torn. */
const SECOND_PART = 30;
/** A sentence this long is spoken in parts. */
const LONG = 240;

function endsSentence(text: string, i: number): boolean {
  if (text[i] !== ".") return true;
  const word = /([\p{L}\p{N}]+)$/u.exec(text.slice(0, i))?.[1] ?? "";
  // "z. B.", "3. Januar"
  if (/^\p{L}$/u.test(word) || /^\d{1,2}$/.test(word)) return false;
  return !SHORT.has(word.toLowerCase());
}

export class Sentences {
  private rest = "";
  private first = true;

  /** The sentences that are complete now. */
  push(text: string): string[] {
    this.rest += text;
    const out: string[] = [];
    for (let cut = this.next(); cut > 0; cut = this.next()) {
      this.add(out, this.rest.slice(0, cut));
      this.rest = this.rest.slice(cut);
    }
    return out;
  }

  /** What is left, at the end of the answer or before Claude does something. */
  flush(): string[] {
    const out: string[] = [];
    this.add(out, this.rest);
    this.rest = "";
    return out;
  }

  private add(out: string[], part: string): void {
    const sentence = part.replace(/\s+/g, " ").trim();
    if (!/[\p{L}\p{N}]/u.test(sentence)) return;
    out.push(sentence);
    this.first = false;
  }

  /** Where the next sentence ends in `rest`; 0 = not yet. */
  private next(): number {
    const text = this.rest;
    let comma = 0;
    let early = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === "\n") return i + 1;
      // The character after it decides ("3.5", "?!"), so wait for one.
      const gap = i + 1 < text.length && /\s/.test(text[i + 1]);
      if (!gap) continue;
      if (".!?…".includes(c) && endsSentence(text, i)) return early > 0 && i - early >= SECOND_PART ? early : i + 1;
      if (",;:–".includes(c)) {
        if (this.first && early === 0 && i >= FIRST_PART) early = i + 1;
        if (i >= LONG / 2) comma = i + 1;
      }
    }
    if (early > 0 && text.length - early >= SECOND_PART) return early;
    return text.length > LONG ? comma : 0;
  }
}
