// @vitest-environment node
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), "utf8");

describe("PRIVACY.md", () => {
  it("names the speech engine and models every installer bundles", () => {
    // fetch-speech-models.mjs builds whisper-cli into the macOS and Linux
    // bundles and puts the English and the multilingual model into every one.
    const fetchScript = read("scripts/fetch-speech-models.mjs");
    expect(fetchScript).toContain("await buildWhisperCli(platform)");
    expect(fetchScript).toContain('name: "ggml-base-q5_1.bin"');

    const privacy = read("PRIVACY.md").replace(/\s+/g, " ");
    expect(privacy).toContain("Every installer (Windows, and the macOS and Linux previews) includes the binary");
    expect(privacy).toContain("an English model and a multilingual one for German");
    expect(privacy).not.toContain("don't bundle the local engine");
    expect(privacy).not.toContain("that the Windows installer includes");
  });
});
