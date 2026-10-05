#!/usr/bin/env node
// Checks that unpacked Windows installers carry the Visual C++ runtime their
// binaries need, so JarvOS starts on a PC without the Visual C++
// Redistributable. For every .exe/.dll under each folder it reads the PE
// import tables (normal and delay-load), and every Visual C++ runtime DLL a
// binary imports has to sit in that binary's own folder, which is where
// Windows looks first. Other imports (kernel32, api-ms-win-crt-*, d3d12, ...)
// are part of Windows and are not checked.
//
// Why: jarvos.exe imports MSVCP140.dll and MSVCP140_1.dll through the ONNX
// Runtime that ort links statically, and whisper/whisper-cli.exe imports the
// runtime as well. scripts/fetch-speech-models.mjs stages both sets; this
// proves they reached the installers. desktop-release.yml runs it on the
// unpacked NSIS and MSI payloads before the draft release can be published.
//
// Usage:
//   node scripts/check-windows-runtime.mjs <unpacked-installer-dir>...
//
// Each folder must contain jarvos.exe somewhere below it.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";

const VC_RUNTIME_DLL = /^(msvcp\d+(_\w+)?|vcruntime\d+(_\d+)?|vcomp\d+|concrt\d+|vccorlib\d+|msvcr\d+|mfc\d+\w*)\.dll$/i;

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(1);
}

/** Every file below `dir`, recursively. */
function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

/** The DLL names a PE file imports, normal and delay-loaded. */
function peImports(path) {
  const buf = readFileSync(path);
  if (buf.length < 0x40 || buf.toString("latin1", 0, 2) !== "MZ") throw new Error("not a PE file (no MZ header)");
  const pe = buf.readUInt32LE(0x3c);
  if (buf.toString("latin1", pe, pe + 4) !== "PE\0\0") throw new Error("not a PE file (no PE signature)");
  const coff = pe + 4;
  const sectionCount = buf.readUInt16LE(coff + 2);
  const optionalSize = buf.readUInt16LE(coff + 16);
  const optional = coff + 20;
  const magic = buf.readUInt16LE(optional);
  const dataDirs = optional + (magic === 0x20b ? 112 : 96);
  const dirCount = buf.readUInt32LE(dataDirs - 4);

  const sections = [];
  for (let i = 0, s = optional + optionalSize; i < sectionCount; i++, s += 40) {
    sections.push({
      va: buf.readUInt32LE(s + 12),
      size: Math.max(buf.readUInt32LE(s + 8), buf.readUInt32LE(s + 16)),
      raw: buf.readUInt32LE(s + 20),
    });
  }
  const offset = (rva) => {
    const sec = sections.find((x) => rva >= x.va && rva < x.va + x.size);
    if (!sec) throw new Error(`RVA 0x${rva.toString(16)} is outside every section`);
    return rva - sec.va + sec.raw;
  };
  const cString = (rva) => {
    const start = offset(rva);
    return buf.toString("latin1", start, buf.indexOf(0, start));
  };

  const names = [];
  // Data directory 1: import table, 20-byte descriptors, the name RVA at +12.
  if (dirCount > 1 && buf.readUInt32LE(dataDirs + 8)) {
    for (let d = offset(buf.readUInt32LE(dataDirs + 8)); buf.readUInt32LE(d + 12) !== 0; d += 20) {
      names.push(cString(buf.readUInt32LE(d + 12)));
    }
  }
  // Data directory 13: delay-load imports, 32-byte descriptors, the name RVA at +4.
  if (dirCount > 13 && buf.readUInt32LE(dataDirs + 13 * 8)) {
    for (let d = offset(buf.readUInt32LE(dataDirs + 13 * 8)); buf.readUInt32LE(d + 4) !== 0; d += 32) {
      names.push(cString(buf.readUInt32LE(d + 4)));
    }
  }
  return names;
}

const roots = process.argv.slice(2);
if (roots.length === 0) fail("usage: node scripts/check-windows-runtime.mjs <unpacked-installer-dir>...");

let problems = 0;
for (const root of roots) {
  if (!existsSync(root)) fail(`${root} does not exist`);
  const files = walk(root);
  const binaries = files.filter((f) => /\.(exe|dll)$/i.test(f));
  if (!binaries.some((f) => basename(f).toLowerCase() === "jarvos.exe")) fail(`no jarvos.exe below ${root}`);

  console.log(`${root}`);
  for (const binary of binaries) {
    let imports;
    try {
      imports = peImports(binary);
    } catch (e) {
      fail(`${binary}: ${e.message}`);
    }
    const runtime = [...new Set(imports.filter((n) => VC_RUNTIME_DLL.test(n)).map((n) => n.toLowerCase()))];
    if (runtime.length === 0) continue;
    const here = new Set(readdirSync(dirname(binary)).map((n) => n.toLowerCase()));
    const missing = runtime.filter((n) => !here.has(n));
    const name = relative(root, binary);
    if (missing.length) {
      problems++;
      console.log(`  MISSING  ${name}: ${missing.join(", ")} not next to it`);
    } else {
      console.log(`  ok       ${name}: ${runtime.join(", ")}`);
    }
  }
}

if (problems) fail(`${problems} binaries import Visual C++ runtime DLLs the installer doesn't put next to them`);
console.log("Every Visual C++ runtime DLL a binary imports sits next to it.");
