#!/usr/bin/env node
// Puts the speech models the installers bundle into src-tauri/resources/, so
// JarvOS can listen right after install without downloading anything at
// runtime (zero network egress — PRIVACY.md). tauri.conf.json's `resources`
// map carries resources/whisper/* and resources/wakeword/* into the bundle.
//
//   every platform  openWakeWord v0.5.1 models -> resources/wakeword/
//                   (docs/WAKEWORD.md; read by src-tauri/src/wakeword.rs)
//   every platform  the ggml-base.en-q5_1 (English) and ggml-base-q5_1
//                   (multilingual: German, English + German) models
//                   -> resources/whisper/ (docs/STT.md; src-tauri/src/stt.rs)
//   Windows         whisper.cpp v1.9.4 CLI + DLLs from upstream's release and
//                   the Visual C++ runtime the CLI links against -> resources/whisper/
//   macOS, Linux    whisper.cpp v1.9.4 built here from its pinned source (upstream
//                   publishes no CLI for them): one static whisper-cli -> resources/whisper/.
//                   Needs cmake and a C++ compiler. If the build or its test
//                   fails, the bundle goes out without speech-to-text, as before,
//                   with a warning: these bundles are previews.
//   Windows only    the Visual C++ runtime jarvos.exe itself imports
//                   -> resources/vcruntime/, which tauri.windows.conf.json
//                   installs next to jarvos.exe (see VC_RUNTIME below).
//
// Every download is pinned to an upstream release or commit and checked
// against a SHA-256 before anything is written; a mismatch fails the run.
// desktop-release.yml runs this before `tauri build`. Run it locally to get
// the same files for `tauri dev` / `tauri build`.
//
// Usage:
//   node scripts/fetch-speech-models.mjs [--platform windows|macos|linux] [--smoke-test]
//
// --smoke-test transcribes a second of silence with the bundled CLI and both
// models, proving the binary, its libraries and the models all load.
//
// To move a pin: change the URL, download the file once, and put its
// `sha256sum` here. Keep docs/STT.md, docs/WAKEWORD.md and NOTICE.md in step.

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, inflateRawSync } from "node:zlib";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RESOURCES = join(ROOT, "src-tauri", "resources");
const WHISPER_DIR = join(RESOURCES, "whisper");
const WAKEWORD_DIR = join(RESOURCES, "wakeword");
const VCRUNTIME_DIR = join(RESOURCES, "vcruntime");

// whisper.cpp v1.9.4. Upstream attaches the binaries to the build tag of the
// same commit (b5130 = v1.9.4 = 927cfce34f31707e17f2bff35c349632fb9e2c3a).
const WHISPER_CPP_ZIP = {
  url: "https://github.com/ggml-org/whisper.cpp/releases/download/b5130/whisper-bin-x64.zip",
  sha256: "f9ec6c52a2e949b62ab51fa21d0d497958f9e41c3010c157c4e42932d5316f3c",
  // From the archive's Release/ folder: the CLI, the libraries it links, and
  // every CPU backend variant (ggml picks the best one for the CPU at runtime).
  // The other tools and SDL2.dll are left out.
  keep: /^Release\/(whisper-cli\.exe|whisper\.dll|ggml\.dll|ggml-base\.dll|ggml-cpu-[a-z0-9]+\.dll)$/,
};

// The same commit's source, for the macOS and Linux bundles.
const WHISPER_CPP_SOURCE = {
  url: "https://github.com/ggml-org/whisper.cpp/archive/927cfce34f31707e17f2bff35c349632fb9e2c3a.tar.gz",
  sha256: "41b664fee09e79176ac277b5237debec34f8d74af3c7d71f333f1ec67989ecde",
  dir: "whisper.cpp-927cfce34f31707e17f2bff35c349632fb9e2c3a",
};

// Model files in ggerganov/whisper.cpp on Hugging Face, pinned to a commit.
const WHISPER_MODEL = {
  name: "ggml-base.en-q5_1.bin",
  url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.en-q5_1.bin",
  sha256: "4baf70dd0d7c4247ba2b81fafd9c01005ac77c2f9ef064e00dcf195d0e2fdd2f",
};
// The multilingual model for German and "English + Deutsch" (docs/STT.md has
// the measurement behind base over small: small is more accurate in German
// but about three times slower). Same commit as above.
const WHISPER_MULTILINGUAL_MODEL = {
  name: "ggml-base-q5_1.bin",
  url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base-q5_1.bin",
  sha256: "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898",
};

// openWakeWord's pretrained models live on its v0.5.1 release (later releases
// carry no model assets; the Python package downloads these same URLs).
const WAKEWORD_BASE = "https://github.com/dscripka/openWakeWord/releases/download/v0.5.1/";
const WAKEWORD_MODELS = [
  ["melspectrogram.onnx", "ba2b0e0f8b7b875369a2c89cb13360ff53bac436f2895cced9f479fa65eb176f"],
  ["embedding_model.onnx", "70d164290c1d095d1d4ee149bc5e00543250a7316b59f31d056cff7bd3075c1f"],
  // One classifier per phrase in SUPPORTED_PHRASES (src-tauri/src/wakeword.rs).
  ["hey_jarvis_v0.1.onnx", "94a13cfe60075b132f6a472e7e462e8123ee70861bc3fb58434a73712ee0d2cb"],
  ["alexa_v0.1.onnx", "6ff566a01d12670e8d9e3c59da32651db1575d17272a601b7f8a39283dfbae3e"],
  ["hey_mycroft_v0.1.onnx", "c2a311e8fa1338de89c31b3b46dc4dffd4af2f9a8d6ddead48893c2d301b1f18"],
  ["hey_rhasspy_v0.1.onnx", "5a9b3ed3be2910e35780e097905aa9f35a9c10038df47914cf2b3ec4d670f6ea"],
];

// The upstream Windows binaries are built with MSVC against the dynamic
// Visual C++ runtime (the whisper.cpp 1.9.4 ones with the 14.51 toolset).
// Shipping the runtime next to whisper-cli.exe (Microsoft's "app-local"
// deployment) means the CLI never depends on which runtime, if any, the user
// has installed. Below 14.40 the runtime predates the std::mutex change that
// makes newer binaries crash on older runtimes; ONNX Runtime (below) is built
// with the 14.44 toolset, so that is the floor.
//
// jarvos.exe needs the runtime too. ort links ONNX Runtime statically, and the
// only prebuilt ONNX Runtime it offers for Windows is compiled with /MD, so
// jarvos.exe imports MSVCP140.dll and MSVCP140_1.dll (which load
// VCRUNTIME140.dll and VCRUNTIME140_1.dll). Static CRT (+crt-static) can't link
// against /MD objects, so those four go app-local next to jarvos.exe:
// tauri.windows.conf.json installs resources/vcruntime/* into the install
// folder itself. Without them JarvOS doesn't start on a PC that lacks the
// Visual C++ Redistributable. desktop-release.yml checks the installers with
// scripts/check-windows-runtime.mjs.
const VC_RUNTIME = {
  crt: ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"],
  openmp: ["vcomp140.dll"],
  appLocal: ["msvcp140.dll", "msvcp140_1.dll", "vcruntime140.dll", "vcruntime140_1.dll"],
  minVersion: [14, 44],
};

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(1);
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const mib = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MiB`;

async function download(url, expectedSha256) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { redirect: "follow" });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const actual = sha256(buf);
      if (actual !== expectedSha256) {
        // Not retried: a different file is not a transient error.
        fail(`SHA-256 mismatch for ${url}\n  expected ${expectedSha256}\n  got      ${actual}`);
      }
      return buf;
    } catch (e) {
      lastError = e;
      if (attempt < 3) {
        console.warn(`  download failed (${e.message}), retrying…`);
        await new Promise((r) => setTimeout(r, attempt * 5000));
      }
    }
  }
  fail(`could not download ${url}: ${lastError.message}`);
}

/** Writes `name` into `dir` unless a file with the expected hash is already there. */
async function fetchFile(dir, name, url, expectedSha256) {
  const dest = join(dir, name);
  if (existsSync(dest) && sha256(readFileSync(dest)) === expectedSha256) {
    console.log(`  ${name} (already present, verified)`);
    return;
  }
  const buf = await download(url, expectedSha256);
  writeFileSync(dest, buf);
  console.log(`  ${name} ${mib(buf.length)} (verified)`);
}

/**
 * Minimal ZIP reader: walks the central directory and inflates the entries
 * `want` matches. Enough for upstream's plain (non-ZIP64, stored/deflated)
 * archives, and keeps this script free of dependencies and of differences
 * between the `tar`/`unzip` builds on the runners.
 */
function unzip(buf, want) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) fail("not a ZIP archive (no end of central directory)");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) fail("corrupt ZIP central directory");
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compressedSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen).replaceAll("\\", "/");
    p += 46 + nameLen + extraLen + commentLen;
    if (!want.test(name)) continue;
    if (buf.readUInt32LE(local) !== 0x04034b50) fail(`corrupt ZIP entry ${name}`);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + compressedSize);
    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = inflateRawSync(raw);
    else fail(`unsupported ZIP compression method ${method} for ${name}`);
    if (data.length !== size || crc32(data) !== crc) fail(`ZIP entry ${name} failed its CRC check`);
    files.set(name, data);
  }
  return files;
}

function parseVersion(text) {
  return text.split(".").map((n) => Number.parseInt(n, 10));
}

function versionAtLeast(version, floor) {
  for (let i = 0; i < floor.length; i++) {
    if ((version[i] ?? 0) !== floor[i]) return (version[i] ?? 0) > floor[i];
  }
  return true;
}

/** The newest x64 Visual C++ redistributable folder of any installed Visual Studio. */
function findVcRedist() {
  const vswhere = join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft Visual Studio", "Installer", "vswhere.exe");
  if (!existsSync(vswhere)) fail(`vswhere.exe not found at ${vswhere} — Visual Studio (or its Build Tools) is needed for the Visual C++ runtime`);
  const installs = execFileSync(vswhere, ["-all", "-prerelease", "-products", "*", "-property", "installationPath"], { encoding: "utf8" })
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const found = [];
  for (const install of installs) {
    const base = join(install, "VC", "Redist", "MSVC");
    if (!existsSync(base)) continue;
    for (const ver of readdirSync(base)) {
      if (!/^\d+\.\d+\.\d+$/.test(ver)) continue;
      const x64 = join(base, ver, "x64");
      if (!existsSync(x64)) continue;
      const crt = readdirSync(x64).find((d) => /^Microsoft\.VC\d+\.CRT$/.test(d));
      const openmp = readdirSync(x64).find((d) => /^Microsoft\.VC\d+\.OpenMP$/.test(d));
      if (crt && openmp) found.push({ version: parseVersion(ver), label: ver, crt: join(x64, crt), openmp: join(x64, openmp) });
    }
  }
  if (found.length === 0) fail("no x64 Visual C++ redistributable found in any Visual Studio installation");
  found.sort((a, b) => {
    for (let i = 0; i < 3; i++) if (a.version[i] !== b.version[i]) return b.version[i] - a.version[i];
    return 0;
  });
  const best = found[0];
  if (!versionAtLeast(best.version, VC_RUNTIME.minVersion)) {
    fail(`newest Visual C++ runtime found is ${best.label}; need ${VC_RUNTIME.minVersion.join(".")} or newer`);
  }
  return best;
}

/** A 16kHz mono 16-bit WAV of `seconds` of silence. */
function silentWav(seconds) {
  const data = Buffer.alloc(16000 * 2 * seconds);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(16000, 24);
  h.writeUInt32LE(32000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/** Runs `cmd`, showing its output; throws, naming `stage`, when it fails. */
function run(stage, cmd, cmdArgs) {
  const res = spawnSync(cmd, cmdArgs, { stdio: "inherit" });
  if (res.error) throw new Error(`${stage}: ${cmd} did not start (${res.error.message})`);
  if (res.status !== 0) throw new Error(`${stage}: ${cmd} exited with ${res.status} (its output is above in the log)`);
}

/**
 * Builds whisper-cli for macOS or Linux from the pinned source: static, so
 * it is one file that needs nothing but the system's C and C++ libraries.
 */
async function buildWhisperCli(target) {
  const tmp = mkdtempSync(join(tmpdir(), "jarvos-whisper-src-"));
  try {
    const tarball = join(tmp, "source.tar.gz");
    writeFileSync(tarball, await download(WHISPER_CPP_SOURCE.url, WHISPER_CPP_SOURCE.sha256));
    console.log("  whisper.cpp source (archive verified)");
    run("unpacking the source", "tar", ["-xzf", tarball, "-C", tmp]);
    const src = join(tmp, WHISPER_CPP_SOURCE.dir);
    const build = join(tmp, "build");
    const flags = [
      "-DCMAKE_BUILD_TYPE=Release",
      "-DBUILD_SHARED_LIBS=OFF",
      // The runner's processor is not the user's: no -march=native.
      "-DGGML_NATIVE=OFF",
      // ggml's own thread pool, so there is no libgomp to depend on.
      "-DGGML_OPENMP=OFF",
      "-DWHISPER_BUILD_TESTS=OFF",
      "-DWHISPER_BUILD_SERVER=OFF",
      "-DWHISPER_SDL2=OFF",
    ];
    if (target === "macos") {
      // Apple Silicon, like the app (desktop-release.yml); CPU with Accelerate.
      flags.push("-DCMAKE_OSX_ARCHITECTURES=arm64", "-DCMAKE_OSX_DEPLOYMENT_TARGET=11.0", "-DGGML_METAL=OFF");
    } else {
      // x86-64 with AVX2 (every Intel since 2013, AMD since 2015), named
      // explicitly: with SOURCE_DATE_EPOCH set, ggml would turn them all off.
      flags.push("-DGGML_SSE42=ON", "-DGGML_AVX=ON", "-DGGML_AVX2=ON", "-DGGML_BMI2=ON", "-DGGML_FMA=ON", "-DGGML_F16C=ON");
    }
    run("configuring the build", "cmake", ["-S", src, "-B", build, ...flags]);
    run("building whisper-cli", "cmake", ["--build", build, "--config", "Release", "--target", "whisper-cli", "-j", String(availableParallelism())]);
    const bin = join(build, "bin", "whisper-cli");
    if (!existsSync(bin)) throw new Error("the build wrote no bin/whisper-cli");
    const dest = join(WHISPER_DIR, "whisper-cli");
    copyFileSync(bin, dest);
    chmodSync(dest, 0o755);
    console.log(`  whisper-cli ${mib(statSync(dest).size)} (built from source)`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Runs the bundled CLI the way src-tauri/src/stt.rs does; throws when it fails. */
function smokeTest(binaryName) {
  const tmp = mkdtempSync(join(tmpdir(), "jarvos-stt-smoke-"));
  try {
    const wav = join(tmp, "silence.wav");
    writeFileSync(wav, silentWav(1));
    for (const [model, lang] of [
      [WHISPER_MODEL.name, "en"],
      [WHISPER_MULTILINGUAL_MODEL.name, "auto"],
    ]) {
      const out = join(tmp, model.replace(/\.bin$/, ""));
      const res = spawnSync(join(WHISPER_DIR, binaryName), ["-m", join(WHISPER_DIR, model), "-f", wav, "-l", lang, "-nt", "-np", "-oj", "-of", out], {
        encoding: "utf8",
        timeout: 120_000,
      });
      if (res.error) throw new Error(`smoke test: whisper-cli did not start: ${res.error.message}`);
      if (res.status !== 0) throw new Error(`smoke test: whisper-cli exited with ${res.status} (${model})\n${res.stderr}`);
      if (!existsSync(`${out}.json`)) throw new Error(`smoke test: whisper-cli wrote no JSON transcript (${model})`);
      console.log(`  smoke test: whisper-cli transcribed a test clip with ${model}`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
const platformArg = args.includes("--platform") ? args[args.indexOf("--platform") + 1] : undefined;
const platform = platformArg ?? { win32: "windows", darwin: "macos", linux: "linux" }[process.platform];
if (!["windows", "macos", "linux"].includes(platform)) fail(`unknown platform "${platformArg ?? process.platform}"`);
const unknown = args.filter((a, i) => !["--platform", "--smoke-test"].includes(a) && args[i - 1] !== "--platform");
if (unknown.length) fail(`unknown argument(s): ${unknown.join(" ")}`);

mkdirSync(WAKEWORD_DIR, { recursive: true });
mkdirSync(WHISPER_DIR, { recursive: true });

console.log(`Wake word models (openWakeWord v0.5.1) -> ${WAKEWORD_DIR}`);
for (const [name, hash] of WAKEWORD_MODELS) {
  await fetchFile(WAKEWORD_DIR, name, WAKEWORD_BASE + name, hash);
}

if (platform === "windows") {
  // The Visual C++ runtime comes from the local Visual Studio installation and
  // the smoke test runs the Windows binary, so this half needs Windows.
  if (process.platform !== "win32") fail("the Windows speech-to-text bundle has to be prepared on Windows");
  console.log(`Speech-to-text (whisper.cpp v1.9.4, ${WHISPER_MODEL.name} + ${WHISPER_MULTILINGUAL_MODEL.name}) -> ${WHISPER_DIR}`);
  const zip = await download(WHISPER_CPP_ZIP.url, WHISPER_CPP_ZIP.sha256);
  const entries = unzip(zip, WHISPER_CPP_ZIP.keep);
  if (![...entries.keys()].includes("Release/whisper-cli.exe")) fail("whisper-cli.exe missing from the whisper.cpp archive");
  for (const [name, data] of entries) {
    writeFileSync(join(WHISPER_DIR, name.slice("Release/".length)), data);
  }
  console.log(`  ${entries.size} files from whisper-bin-x64.zip (archive verified)`);
  await fetchFile(WHISPER_DIR, WHISPER_MODEL.name, WHISPER_MODEL.url, WHISPER_MODEL.sha256);
  await fetchFile(
    WHISPER_DIR,
    WHISPER_MULTILINGUAL_MODEL.name,
    WHISPER_MULTILINGUAL_MODEL.url,
    WHISPER_MULTILINGUAL_MODEL.sha256,
  );

  const vc = findVcRedist();
  for (const name of VC_RUNTIME.crt) copyFileSync(join(vc.crt, name), join(WHISPER_DIR, name));
  for (const name of VC_RUNTIME.openmp) copyFileSync(join(vc.openmp, name), join(WHISPER_DIR, name));
  console.log(`  Visual C++ runtime ${vc.label} (${[...VC_RUNTIME.crt, ...VC_RUNTIME.openmp].join(", ")})`);

  console.log(`Visual C++ runtime for jarvos.exe -> ${VCRUNTIME_DIR}`);
  mkdirSync(VCRUNTIME_DIR, { recursive: true });
  for (const name of VC_RUNTIME.appLocal) copyFileSync(join(vc.crt, name), join(VCRUNTIME_DIR, name));
  console.log(`  ${vc.label} (${VC_RUNTIME.appLocal.join(", ")})`);

  if (args.includes("--smoke-test")) {
    try {
      smokeTest("whisper-cli.exe");
    } catch (e) {
      fail(e.message);
    }
  }
} else {
  // Built for the machine it runs on: a Linux binary in a macOS bundle would never start.
  const host = { macos: "darwin", linux: "linux" }[platform];
  if (process.platform !== host) fail(`the ${platform} speech-to-text engine has to be built on ${platform}`);
  console.log(`Speech-to-text (whisper.cpp v1.9.4 from source, ${WHISPER_MODEL.name} + ${WHISPER_MULTILINGUAL_MODEL.name}) -> ${WHISPER_DIR}`);
  let built = false;
  try {
    // Build first: if it fails, nothing here was written, and a whisper-cli
    // someone put in by hand stays as it was.
    await buildWhisperCli(platform);
    built = true;
    await fetchFile(WHISPER_DIR, WHISPER_MODEL.name, WHISPER_MODEL.url, WHISPER_MODEL.sha256);
    await fetchFile(
      WHISPER_DIR,
      WHISPER_MULTILINGUAL_MODEL.name,
      WHISPER_MULTILINGUAL_MODEL.url,
      WHISPER_MULTILINGUAL_MODEL.sha256,
    );
    if (args.includes("--smoke-test")) smokeTest("whisper-cli");
  } catch (e) {
    // A preview bundle without the engine still works (typed commands); one
    // with a broken engine would not. Hash mismatches and failed downloads
    // never get here: fail() exits.
    if (built) {
      rmSync(join(WHISPER_DIR, "whisper-cli"), { force: true });
      for (const m of [WHISPER_MODEL.name, WHISPER_MULTILINGUAL_MODEL.name]) rmSync(join(WHISPER_DIR, m), { force: true });
    }
    console.log(`::warning::Speech-to-text left out of the ${platform} bundle: ${e.message}`);
  }
}

const total = [WHISPER_DIR, WAKEWORD_DIR, VCRUNTIME_DIR]
  .filter((d) => existsSync(d))
  .flatMap((d) => readdirSync(d).map((f) => statSync(join(d, f)).size))
  .reduce((a, b) => a + b, 0);
console.log(`Done — ${mib(total)} in src-tauri/resources/{whisper,wakeword,vcruntime}`);
