import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OLLAMA_CHAT_TIMEOUT_MS } from "../platform/platform";
import { useJarvos } from "./useJarvos";

/** Ollama takes the request and never answers: like the real fetch, it ends only when aborted. */
const hungFetch = (_url: unknown, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
  });

/** Ollama understands a question for the time, but needs `ms` for it. */
const slowFetch = (ms: number) => () =>
  new Promise<Response>((resolve) => {
    const content = JSON.stringify({ kind: "info", params: { topic: "time" }, confidence: 0.9 });
    const response = { ok: true, json: () => Promise.resolve({ message: { content } }) } as Response;
    setTimeout(() => resolve(response), ms);
  });

const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

beforeEach(() => {
  // Only the timers the app uses: React's act() needs the real setImmediate.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  window.localStorage.setItem(
    "jarvos.config",
    JSON.stringify({ language: "en", model_id: "test-model", tts_enabled: false, wake_word_enabled: false }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("a local model that hangs", () => {
  it("ends in Error with the reason, and the next request works", async () => {
    const { result } = renderHook(() => useJarvos());
    await wait(0); // the saved settings are loaded
    const ask = async (text: string) => {
      act(() => result.current.summon());
      await wait(1000); // Wake settles into Listening
      act(() => result.current.submitTyped(text));
    };

    vi.stubGlobal("fetch", hungFetch);
    await ask("what time is it");
    await wait(OLLAMA_CHAT_TIMEOUT_MS - 1000);
    expect(result.current.orb).toBe("thinking");
    await wait(1000);
    expect(result.current.orb).toBe("error");
    expect(result.current.caption).toBe("The local model took too long to answer.");
    await wait(3000);
    expect(result.current.orb).toBe("idle");

    // Slow, but within the limit: a cold model load must still succeed.
    vi.stubGlobal("fetch", slowFetch(OLLAMA_CHAT_TIMEOUT_MS - 1000));
    await ask("what time is it");
    await wait(OLLAMA_CHAT_TIMEOUT_MS - 1000);
    expect(result.current.orb).toBe("success");
  });
});
