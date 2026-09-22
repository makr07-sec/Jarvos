// Writes the version semantic-release just decided into every file that
// carries one, so the bundle, the crate and the web build agree with the tag.
//
// Without this, semantic-release committed only CHANGELOG.md: tags read v1.2.x
// while tauri.conf.json still said 0.1.0, so any bundle built from a tag would
// have shipped the wrong version — and for a long time none was built at all,
// which hid it.
//
// Usage: node scripts/set-version.mjs 1.2.4

import { readFileSync, writeFileSync } from "node:fs";

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
  console.error(`set-version: expected a bare x.y.z version, got ${JSON.stringify(version)}`);
  process.exit(1);
}

/** Replace the first match of `pattern`, failing loudly if it is not there. */
function edit(path, pattern, replacement) {
  const before = readFileSync(path, "utf8");
  const after = before.replace(pattern, replacement);
  if (after === before) {
    console.error(`set-version: no version field matched in ${path}`);
    process.exit(1);
  }
  writeFileSync(path, after);
  console.log(`set-version: ${path} -> ${version}`);
}

// JSON manifests: the first "version" key is the package's own.
edit("src-tauri/tauri.conf.json", /("version"\s*:\s*)"[^"]+"/, `$1"${version}"`);
edit("frontend/package.json", /("version"\s*:\s*)"[^"]+"/, `$1"${version}"`);

// Cargo.toml: only the [package] version, which is the first bare `version =`
// at the start of a line — dependency versions are always indented or inline.
edit("src-tauri/Cargo.toml", /^(version\s*=\s*)"[^"]+"/m, `$1"${version}"`);

// Cargo.lock pins this crate by name; leaving it stale makes the next build
// rewrite the lockfile, which then shows up as a dirty tree in CI.
const crate = readFileSync("src-tauri/Cargo.toml", "utf8").match(/^name\s*=\s*"([^"]+)"/m)?.[1];
if (!crate) {
  console.error("set-version: could not read the crate name from src-tauri/Cargo.toml");
  process.exit(1);
}
// \r?\n because a checkout on Windows hands these files back with CRLF.
edit(
  "src-tauri/Cargo.lock",
  new RegExp(`(name = "${crate}"\\r?\\nversion = )"[^"]+"`),
  `$1"${version}"`,
);
