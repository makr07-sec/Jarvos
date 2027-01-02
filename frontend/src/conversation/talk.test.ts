import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FORGET_MS, LISTEN_MS, Talk, type Reply, type TalkView, type Timing } from "./talk";

function stage(lang: "de" | "en" = "de") {
  const log: string[] = [];
  let view: TalkView | null = null;
  const ear = { on: false, hearing: false, deaf: false };
  /** `slow`: the voice still gets the next sentence ready. */
  const speaker = { queue: [] as string[], lately: "", paused: false, slow: false };
  let openError: string | null = null;
  /** What JarvOS answers by itself; everything else goes to Claude. */
  const own: Record<string, Reply> = {};
  const timings: Timing[] = [];
  const talk = new Talk(
    {
      ear: {
        start: (past) => {
          ear.on = true;
          log.push(past ? "listen+past" : "listen");
        },
        stop: () => {
          ear.on = false;
        },
        finish: () => log.push("finish"),
        get hearing() {
          return ear.hearing;
        },
        get deaf() {
          return ear.deaf;
        },
      },
      speaker: {
        say: (t) => {
          speaker.queue.push(t);
          if (speaker.queue.length === 1 && !speaker.slow) begin();
        },
        next: (t) => {
          speaker.queue.splice(1, 0, t);
          if (speaker.queue.length === 1 && !speaker.slow) begin();
        },
        pause: () => {
          speaker.paused = true;
        },
        resume: () => {
          speaker.paused = false;
        },
        cut: () => {
          speaker.queue = [];
          speaker.paused = false;
        },
        get busy() {
          return speaker.queue.length > 0;
        },
        get lately() {
          return speaker.lately;
        },
      },
      assistant: {
        open: () => (openError ? Promise.reject(new Error(openError)) : Promise.resolve()),
        say: (t) => {
          log.push(`ask ${t}`);
          return Promise.resolve();
        },
        reflex: (t) => Promise.resolve(own[t] ?? null),
        interrupt: () => log.push("interrupt"),
        answer: (id, yes) => log.push(`answer ${id} ${yes ? "yes" : "no"}`),
        close: () => log.push("close"),
      },
      chime: () => log.push("chime"),
      show: () => log.push("show"),
      hide: () => log.push("hide"),
      report: (m) => log.push(`report ${m}`),
      changed: (v) => {
        view = v;
      },
      measured: (t) => timings.push(t),
      now: () => Date.now(),
    },
    lang,
  );
  function begin() {
    speaker.lately = speaker.queue[0];
    talk.sentence(speaker.queue[0]);
  }
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  return {
    talk,
    log,
    ear,
    speaker,
    wait,
    own,
    timings,
    view: () => view as TalkView,
    last: () => log[log.length - 1],
    failToOpen: (m: string) => {
      openError = m;
    },
    /** Somebody says something: the ear notices, then has the text. */
    async says(text: string, ms = 600) {
      ear.hearing = true;
      talk.voice();
      await wait(1000);
      ear.hearing = false;
      talk.heard(text, ms);
      await wait(10);
    },
    /** The current sentence was heard to its end. */
    async spoken() {
      await wait(1000);
      speaker.queue.shift();
      if (speaker.queue.length > 0) begin();
      else talk.idle();
    },
    answers(...texts: string[]) {
      texts.forEach((text) => talk.event({ kind: "text", text }));
      talk.event({ kind: "done", error: null });
    },
  };
}

const QUESTION = { en: "Should I save the file list.txt?", de: "Soll ich die Datei list.txt speichern?", detail: "C:\\list.txt\n\nMilch" };

describe("Talk", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("asks, answers and listens again", async () => {
    const s = stage();
    s.talk.summon(true);
    expect(s.log).toEqual(["chime", "listen+past"]);
    expect(s.view()).toMatchObject({ open: true, orb: "listening", caption: "Ich höre…" });
    await s.says("Hey Jarvis, wie wird das Wetter?");
    expect(s.log).toContain("ask Wie wird das Wetter?");
    expect(s.view()).toMatchObject({ orb: "thinking", echo: "“Wie wird das Wetter?”" });
    s.talk.event({ kind: "text", text: "Sonnig. Am" });
    expect(s.view()).toMatchObject({ orb: "speaking", caption: "Sonnig." });
    s.answers(" Abend Regen.");
    expect(s.speaker.queue).toEqual(["Sonnig.", "Am Abend Regen."]);
    await s.spoken();
    expect(s.view().caption).toBe("Am Abend Regen.");
    await s.spoken();
    expect(s.view()).toMatchObject({ orb: "listening", caption: "Ich höre…" });
    await s.says("Und am Sonntag?");
    expect(s.log).toContain("ask Und am Sonntag?");
    expect(s.log).not.toContain("interrupt");
  });

  it("answers small things itself, without Claude", async () => {
    const s = stage();
    s.own["Wie spät ist es?"] = { text: "Es ist 9 Uhr 51.", speak: true };
    s.own["Mach lauter."] = { text: "Lautstärke 40 %", speak: false };
    s.talk.summon(false);
    await s.says("Wie spät ist es?");
    expect(s.view()).toMatchObject({ orb: "speaking", caption: "Es ist 9 Uhr 51." });
    await s.spoken();
    expect(s.view().orb).toBe("listening");
    await s.says("Mach lauter.");
    expect(s.view()).toMatchObject({ orb: "listening", caption: "Lautstärke 40 %" });
    expect(s.log.filter((l) => l.startsWith("ask") || l === "interrupt")).toEqual([]);
    await s.says("Und jetzt etwas Schweres.");
    expect(s.log).toContain("ask Und jetzt etwas Schweres.");
  });

  it("drops its own answer when somebody goes on talking", async () => {
    const s = stage();
    s.own["Öffne Spotify"] = { text: "Spotify geht auf", speak: true };
    s.talk.summon(false);
    s.talk.heard("Öffne Spotify", 600);
    s.talk.heard("Nein, lieber die Zeitung", 600);
    await s.wait(10);
    expect(s.speaker.queue).toEqual([]);
    expect(s.log).toContain("ask Nein, lieber die Zeitung");
  });

  it("measures how long the user waited", async () => {
    const s = stage();
    s.talk.summon(false);
    s.talk.heard("Erzähl etwas", 600, 900);
    await s.wait(800);
    s.talk.event({ kind: "text", text: "Es war" });
    await s.wait(300);
    s.talk.event({ kind: "text", text: " einmal. Und" });
    expect(s.timings).toEqual([{ hear: 900, think: 800, speak: 300, own: false }]);
    s.answers(" dann.");
    await s.spoken();
    await s.spoken();
    s.own.Uhrzeit = { text: "9 Uhr.", speak: true };
    s.talk.typed("Uhrzeit");
    await s.wait(10);
    expect(s.timings).toHaveLength(1);
    await s.spoken();
    s.talk.heard("Uhrzeit", 600, 700);
    await s.wait(10);
    expect(s.timings[1]).toMatchObject({ hear: 700, own: true });
  });

  it("carries out a routine by itself, and waits with it while somebody talks", async () => {
    const s = stage();
    s.talk.event({ kind: "timer", text: "Gib mir das Briefing", late: false, run: true });
    await s.wait(10);
    expect(s.log).toEqual(["show", "chime", "listen", "ask Gib mir das Briefing"]);
    s.answers("Guten Morgen.");
    await s.spoken();
    expect(s.view().orb).toBe("listening");
    await s.says("Wie ist das Wetter?");
    s.talk.event({ kind: "timer", text: "Zeig die Termine", late: false, run: true });
    await s.wait(10);
    expect(s.log).not.toContain("ask Zeig die Termine");
    s.answers("Schön.");
    await s.spoken();
    await s.wait(10);
    expect(s.log).toContain("ask Zeig die Termine");
    s.talk.event({ kind: "timer", text: "Noch etwas", late: false, run: true });
    s.talk.dismiss();
    await s.wait(10);
    expect(s.last()).toBe("ask Noch etwas");
  });

  it("says a reminder before a routine that is due at the same moment", async () => {
    const s = stage();
    s.talk.summon(false);
    s.speaker.slow = true;
    s.talk.event({ kind: "timer", text: "Tabletten", late: false, run: false });
    s.talk.event({ kind: "timer", text: "Gib mir das Briefing", late: false, run: true });
    await s.wait(10);
    expect(s.speaker.queue).toEqual(["Es ist so weit: Tabletten."]);
    expect(s.log).not.toContain("ask Gib mir das Briefing");
    s.talk.sentence(s.speaker.queue[0]);
    await s.spoken();
    await s.wait(10);
    expect(s.last()).toBe("ask Gib mir das Briefing");
  });

  it("begins no waiting routine once it is replaced", async () => {
    const s = stage();
    s.talk.summon(false);
    await s.says("Wie ist das Wetter?");
    s.talk.event({ kind: "timer", text: "Gib mir das Briefing", late: false, run: true });
    s.talk.dispose();
    s.talk.dismiss();
    s.talk.idle();
    await s.wait(10);
    expect(s.last()).toBe("hide");
    expect(s.log).not.toContain("ask Gib mir das Briefing");
  });

  it("rests after silence and forgets much later", async () => {
    const s = stage();
    s.talk.summon(false);
    await s.wait(LISTEN_MS + 10);
    expect(s.view()).toMatchObject({ open: false, orb: "idle", caption: "" });
    expect(s.last()).toBe("hide");
    expect(s.ear.on).toBe(false);
    await s.wait(FORGET_MS - 100);
    expect(s.log).not.toContain("close");
    await s.wait(200);
    expect(s.log).toContain("close");
  });

  it("keeps the conversation when it is called again in time", async () => {
    const s = stage();
    s.talk.summon(false);
    await s.says("Danke");
    expect(s.view().open).toBe(false);
    await s.wait(FORGET_MS / 2);
    s.talk.summon(false);
    await s.says("Wie spät ist es?");
    await s.wait(FORGET_MS);
    expect(s.log).not.toContain("close");
  });

  it("can be interrupted while it speaks", async () => {
    const s = stage();
    s.talk.summon(false);
    await s.says("Erzähl mir etwas");
    s.talk.event({ kind: "text", text: "Es war einmal. Und dann. Und" });
    s.talk.voice();
    expect(s.speaker.paused).toBe(true);
    expect(s.view().orb).toBe("listening");
    s.talk.heard("Nein, etwas anderes bitte.", 600);
    await s.wait(10);
    expect(s.log.slice(-2)).toEqual(["interrupt", "ask Nein, etwas anderes bitte."]);
    expect(s.speaker.queue).toEqual([]);
    expect(s.view().orb).toBe("thinking");
  });

  it("goes on when it only heard a noise or itself", async () => {
    const s = stage();
    s.talk.summon(false);
    await s.says("Erzähl mir etwas");
    s.answers("Es war einmal ein König. Der hatte drei Söhne.");
    for (const noise of ["", "Ähm.", "war einmal ein König"]) {
      await s.says(noise);
      expect(s.speaker.paused).toBe(false);
      expect(s.view().orb).toBe("speaking");
    }
    expect(s.speaker.queue).toHaveLength(2);
    expect(s.log.filter((l) => l.startsWith("ask"))).toHaveLength(1);
  });

  it("drops the end of its own voice heard after the answer", async () => {
    const s = stage();
    s.talk.summon(false);
    await s.says("Wie spät ist es?");
    s.answers("Es ist halb acht.");
    s.talk.voice();
    s.speaker.paused = false;
    await s.spoken();
    s.talk.heard("halb acht", 600);
    expect(s.log.filter((l) => l.startsWith("ask"))).toHaveLength(1);
  });

  it("stops on stopp and ends on danke", async () => {
    const s = stage();
    s.talk.summon(false);
    await s.says("Erzähl mir etwas");
    s.talk.event({ kind: "text", text: "Es war einmal. Und" });
    await s.says("Stopp!");
    expect(s.log).toContain("interrupt");
    expect(s.view()).toMatchObject({ open: true, orb: "listening" });
    await s.says("Danke.");
    expect(s.view().open).toBe(false);
    expect(s.log.filter((l) => l.startsWith("ask"))).toHaveLength(1);
  });

  describe("a question", () => {
    async function asked() {
      const s = stage();
      s.talk.summon(true);
      await s.says("Schreib Milch in eine Liste");
      s.talk.event({ kind: "text", text: "Ich lege sie an." });
      s.talk.event({ kind: "tool", name: "write_file" });
      s.talk.event({ kind: "ask", id: 7, question: QUESTION });
      return s;
    }

    it("shows what would be done and waits for the yes", async () => {
      const s = await asked();
      expect(s.log).toContain("show");
      expect(s.view().question).toMatchObject({ id: 7, detail: QUESTION.detail });
      await s.spoken();
      expect(s.view()).toMatchObject({ orb: "awaiting", caption: QUESTION.de });
      await s.spoken();
      expect(s.view().orb).toBe("awaiting");
      await s.says("Ja, mach das.");
      expect(s.last()).toBe("answer 7 yes");
      expect(s.view()).toMatchObject({ orb: "thinking", caption: "Ich schreibe eine Datei…", question: null });
      s.talk.event({ kind: "ask_over", id: 7 });
      s.answers("Ist gespeichert.");
      expect(s.view().caption).toBe("Ist gespeichert.");
    });

    it("is on the screen before the voice is ready", async () => {
      const s = stage();
      s.talk.summon(true);
      await s.says("Schreib Milch in eine Liste");
      s.speaker.slow = true;
      s.talk.event({ kind: "ask", id: 7, question: QUESTION });
      expect(s.view()).toMatchObject({ orb: "awaiting", caption: QUESTION.de, question: { id: 7 } });
    });

    it("doesn't take a knock for a yes", async () => {
      const s = await asked();
      await s.spoken();
      await s.spoken();
      await s.says("Yeah.", 130);
      expect(s.log).not.toContain("answer 7 yes");
      expect(s.view()).toMatchObject({ orb: "awaiting", question: { id: 7 } });
      await s.says("Yeah.", 320);
      expect(s.last()).toBe("answer 7 yes");
    });

    it("takes no yes that came before the question", async () => {
      const s = await asked();
      // Said over "Ich lege sie an.": the question hasn't sounded yet.
      await s.says("Ja.");
      expect(s.log).not.toContain("answer 7 yes");
    });

    it("counts anything else as a no and passes it on", async () => {
      const s = await asked();
      await s.spoken();
      await s.says("Ja, aber auf den Desktop.");
      expect(s.log.slice(-2)).toEqual(["interrupt", "ask Ja, aber auf den Desktop."]);
      expect(s.view().question).toBeNull();
    });

    it("can be answered with the buttons and by typing", async () => {
      const s = await asked();
      s.talk.answer(false);
      expect(s.last()).toBe("answer 7 no");
      s.talk.answer(true);
      expect(s.last()).toBe("answer 7 no");
      s.talk.event({ kind: "ask", id: 8, question: QUESTION });
      s.talk.typed("ja");
      expect(s.last()).toBe("answer 8 yes");
    });

    it("closes when nobody answers, and is a no after the end", async () => {
      const s = await asked();
      await s.spoken();
      await s.spoken();
      s.talk.event({ kind: "ask_over", id: 7 });
      expect(s.view()).toMatchObject({ orb: "thinking", question: null });
      s.talk.dismiss();
      s.talk.event({ kind: "ask", id: 9, question: QUESTION });
      expect(s.last()).toBe("answer 9 no");
      expect(s.view().question).toBeNull();
    });
  });

  it("says what went wrong and rests", async () => {
    const s = stage();
    s.failToOpen("Claude Code wurde nicht gefunden.");
    s.talk.summon(false);
    await s.wait(10);
    expect(s.view()).toMatchObject({ orb: "error", caption: "Claude Code wurde nicht gefunden." });
    expect(s.log).toContain("report Claude Code wurde nicht gefunden.");
    await s.spoken();
    await s.wait(3000);
    expect(s.view().open).toBe(false);
    const t = stage("en");
    t.talk.summon(false);
    await t.says("What time is it?");
    t.talk.event({ kind: "closed" });
    expect(t.view()).toMatchObject({ orb: "error", caption: "Claude Code stopped unexpectedly." });
    t.talk.earFailed(new Error("later"));
    expect(t.log.filter((l) => l.startsWith("report"))).toHaveLength(1);
  });

  it("shows a done without words", async () => {
    const s = stage();
    s.talk.summon(false);
    await s.says("Öffne den Rechner");
    s.talk.event({ kind: "tool", name: "open" });
    expect(s.view().caption).toBe("Ich öffne…");
    s.talk.event({ kind: "done", error: null });
    expect(s.view()).toMatchObject({ orb: "listening", caption: "Erledigt." });
  });

  it("announces timers and jobs, but doesn't talk over an answer", async () => {
    const s = stage();
    s.talk.event({ kind: "timer", text: "Pasta", late: false, run: false });
    expect(s.speaker.queue).toEqual(["Es ist so weit: Pasta."]);
    s.talk.event({ kind: "timer", text: "", late: true, run: false });
    expect(s.speaker.queue).toHaveLength(1);
    await s.spoken();
    expect(s.speaker.queue[0]).toContain("Während JarvOS aus war");
    await s.spoken();
    expect(s.log).toEqual([]);

    s.talk.summon(false);
    await s.says("Wie spät ist es?");
    s.talk.event({ kind: "job", job: { title: "Tests", state: "done", result: "Alles grün." } });
    s.answers("Es ist halb acht.");
    expect(s.speaker.queue).toEqual(["Es ist halb acht."]);
    await s.spoken();
    expect(s.speaker.queue).toEqual(["Der Auftrag Tests ist fertig.", "Alles grün."]);
    await s.spoken();
    await s.spoken();
    expect(s.view().orb).toBe("listening");
  });

  it("lets a timer in between two sentences", async () => {
    const s = stage();
    s.talk.summon(false);
    await s.says("Erzähl mir etwas");
    s.answers("Es war einmal. Und dann. Ende.");
    s.talk.event({ kind: "timer", text: "Tee", late: false, run: false });
    expect(s.speaker.queue).toEqual(["Es war einmal.", "Es ist so weit: Tee.", "Und dann.", "Ende."]);
    s.talk.event({ kind: "timer", text: "Ei", late: false, run: false });
    await s.says("Etwas anderes bitte");
    expect(s.speaker.queue).toEqual([]);
    s.answers("Gut.");
    // Nobody has heard either of them yet.
    await s.spoken();
    expect(s.speaker.queue).toEqual(["Es ist so weit: Tee."]);
    await s.spoken();
    expect(s.speaker.queue).toEqual(["Es ist so weit: Ei."]);
  });

  it("keeps a timer that came while a question is answered with a button", async () => {
    const s = stage();
    s.talk.summon(false);
    await s.says("Schreib Milch in eine Liste");
    s.talk.event({ kind: "text", text: "Ich lege sie an. Moment. Und" });
    s.talk.event({ kind: "timer", text: "Tee", late: false, run: false });
    s.talk.event({ kind: "ask", id: 7, question: QUESTION });
    s.talk.answer(true);
    expect(s.speaker.queue).toEqual([]);
    s.answers("Gespeichert.");
    await s.spoken();
    expect(s.speaker.queue).toEqual(["Es ist so weit: Tee."]);
    await s.spoken();
    expect(s.view().orb).toBe("listening");
  });

  it("push to talk again goes on with the conversation", async () => {
    const s = stage();
    s.talk.summon(false, true);
    s.talk.finish();
    s.ear.hearing = false;
    s.talk.summon(false, true);
    expect(s.view()).toMatchObject({ open: true, orb: "listening" });
    await s.wait(LISTEN_MS + 10);
    expect(s.view().open).toBe(false);
  });

  it("does nothing any more once it was replaced", async () => {
    const s = stage();
    s.talk.summon(false);
    s.talk.dismiss();
    s.talk.dispose();
    const before = [...s.log];
    await s.wait(FORGET_MS * 2);
    expect(s.log).toEqual(before);
  });

  it("the key ends a sentence, an answer or the silence", async () => {
    const s = stage();
    s.talk.summon(false);
    s.ear.hearing = true;
    s.talk.summon(false);
    expect(s.last()).toBe("finish");
    s.ear.hearing = false;
    s.talk.heard("Erzähl mir etwas", 600);
    await s.wait(10);
    s.talk.event({ kind: "text", text: "Es war einmal. Und" });
    s.talk.summon(false);
    expect(s.last()).toBe("interrupt");
    expect(s.view().orb).toBe("listening");
    s.talk.summon(false);
    expect(s.view().open).toBe(false);
    s.talk.dismiss();
    expect(s.last()).toBe("hide");
  });

  it("gives time to type without a microphone", async () => {
    const s = stage("en");
    s.ear.deaf = true;
    s.talk.summon(false);
    await s.wait(LISTEN_MS * 2);
    expect(s.view().open).toBe(true);
    s.talk.typed("  What time is it? ");
    await s.wait(10);
    expect(s.last()).toBe("ask What time is it?");
  });
});
