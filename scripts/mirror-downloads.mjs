#!/usr/bin/env node
// Prepares one release for the public downloads repository.
//
// The app repository is private, and release assets on a private repo cannot be
// downloaded anonymously on any GitHub plan. Visitors and the in-app updater
// therefore fetch from <owner>/<repo>-downloads instead (publish-downloads.yml).
// Given the assets of one release in <in>, this writes to <out>:
//
//   - each installer, and the macOS updater bundle, under a stable per-platform
//     name (JarvOS-windows-x64.msi, ...). The landing page links to
//     releases/latest/download/<that name>, so no link ever needs a version.
//   - latest.json, with every platform URL pointing at the renamed copy. The
//     updater signatures cover the bytes, not the file name, so renaming is safe.
//   - SHA256SUMS over the files in <out>.
//
// If the release ships a SHA256SUMS, every mirrored file is verified against it
// first: the copies are about to become public, and a mismatch means something
// changed between the build and here.
//
// Usage:
//   node scripts/mirror-downloads.mjs <in> <out> <owner/downloads-repo> <tag> <productName>

import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [inDir, outDir, repo, tag, product] = process.argv.slice(2);
if (!inDir || !outDir || !repo || !tag || !product) {
  console.error("usage: mirror-downloads.mjs <in> <out> <owner/downloads-repo> <tag> <productName>");
  process.exit(2);
}

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(1);
}

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

const MAC_ARCH = { universal: "universal", aarch64: "arm64", x64: "x64" };

// Stable name for each bundle type Tauri emits. Everything else (signatures,
// SBOMs, per-file checksums) stays out of the mirror.
const RULES = [
  [/_x64(?:_[A-Za-z-]+)?\.msi$/, () => `${product}-windows-x64.msi`],
  [/_x64-setup\.exe$/, () => `${product}-windows-x64-setup.exe`],
  [/_(universal|aarch64|x64)\.dmg$/, (m) => `${product}-macos-${MAC_ARCH[m[1]]}.dmg`],
  [/_(universal|aarch64|x64)\.app\.tar\.gz$/, (m) => `${product}-macos-${MAC_ARCH[m[1]]}.app.tar.gz`],
  [/_amd64\.AppImage$/, () => `${product}-linux-x86_64.AppImage`],
  [/_amd64\.deb$/, () => `${product}-linux-amd64.deb`],
  [/\.x86_64\.rpm$/, () => `${product}-linux-x86_64.rpm`],
  // The same bundles when the build names them through tauri-action's
  // releaseAssetNamePattern, "[name]-[platform]-[arch](-preview).[ext]".
  [/-windows-x64\.msi$/, () => `${product}-windows-x64.msi`],
  [/-windows-x64\.exe$/, () => `${product}-windows-x64-setup.exe`],
  [/-darwin-(universal|aarch64|x64)(?:-preview)?\.dmg$/, (m) => `${product}-macos-${MAC_ARCH[m[1]]}.dmg`],
  [/-darwin-(universal|aarch64|x64)(?:-preview)?\.app\.tar\.gz$/, (m) => `${product}-macos-${MAC_ARCH[m[1]]}.app.tar.gz`],
  [/-linux-amd64(?:-preview)?\.AppImage$/, () => `${product}-linux-x86_64.AppImage`],
  [/-linux-amd64(?:-preview)?\.deb$/, () => `${product}-linux-amd64.deb`],
  [/-linux-x86_64(?:-preview)?\.rpm$/, () => `${product}-linux-x86_64.rpm`],
];

const files = readdirSync(inDir);

const stable = new Map(); // release asset name -> mirror name
const claimedBy = new Map(); // mirror name -> release asset name
for (const name of files) {
  for (const [pattern, build] of RULES) {
    const match = name.match(pattern);
    if (!match) continue;
    const target = build(match);
    if (claimedBy.has(target)) fail(`${claimedBy.get(target)} and ${name} both map to ${target}`);
    claimedBy.set(target, name);
    stable.set(name, target);
    break;
  }
}
if (stable.size === 0) fail(`no installers found in ${inDir}`);

const manifest = join(inDir, "SHA256SUMS");
if (existsSync(manifest)) {
  const listed = new Map();
  for (const line of readFileSync(manifest, "utf8").split("\n")) {
    const match = line.match(/^([0-9a-f]{64}) [ *](.+)$/);
    if (match) listed.set(match[2], match[1]);
  }
  for (const name of stable.keys()) {
    if (!listed.has(name)) fail(`${name} is not covered by the release's SHA256SUMS`);
    if (sha256(join(inDir, name)) !== listed.get(name)) fail(`checksum mismatch for ${name}`);
  }
  console.log(`verified ${stable.size} files against the release's SHA256SUMS`);
} else {
  console.log("the release ships no SHA256SUMS, so there is nothing to verify against");
}

mkdirSync(outDir, { recursive: true });
for (const [name, target] of stable) copyFileSync(join(inDir, name), join(outDir, target));

const latestPath = join(inDir, "latest.json");
if (!existsSync(latestPath)) fail("latest.json is missing from the release, so the updater would be stranded");
const latest = JSON.parse(readFileSync(latestPath, "utf8"));
const base = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}`;

// For a private repository tauri-action points latest.json at API asset URLs
// (…/releases/assets/<id>), which carry no file name. The signature does: it
// is the content of <bundle>.sig, so it names the bundle an entry belongs to.
const bySignature = new Map();
for (const name of files) {
  if (!name.endsWith(".sig")) continue;
  bySignature.set(readFileSync(join(inDir, name), "utf8").trim(), name.slice(0, -".sig".length));
}

for (const [platform, entry] of Object.entries(latest.platforms ?? {})) {
  const fromUrl = decodeURIComponent(new URL(entry.url).pathname.split("/").pop());
  const original = stable.has(fromUrl) ? fromUrl : bySignature.get((entry.signature ?? "").trim());
  const target = stable.get(original);
  if (!target) fail(`latest.json sends ${platform} to ${original ?? fromUrl}, which is not mirrored`);
  entry.url = `${base}/${encodeURIComponent(target)}`;
}
writeFileSync(join(outDir, "latest.json"), `${JSON.stringify(latest, null, 2)}\n`);

const served = readdirSync(outDir).filter((f) => f !== "SHA256SUMS").sort();
writeFileSync(join(outDir, "SHA256SUMS"), served.map((f) => `${sha256(join(outDir, f))}  ${f}\n`).join(""));

for (const f of [...served, "SHA256SUMS"]) console.log(`  ${f}`);
