// Applies patches/*.patch to the upstream submodule, idempotently.
// Fails loudly if a patch neither applies cleanly nor is already applied.
// Run automatically by vite.config.ts before Vite reads the sources, so it
// also runs in CI (acdev build loads the Vite config). It can also be run
// standalone (bun scripts/apply-patches.mjs) before building the UI for the
// Go binary embed.
import { execFileSync } from "node:child_process";
import { readdirSync, existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const upstreamDir = path.join(repoRoot, "upstream");
const patchesDir = path.join(repoRoot, "patches");

function gitApply(args) {
  try {
    execFileSync("git", ["-C", upstreamDir, "apply", ...args], {
      stdio: "pipe",
    });
    return true;
  } catch {
    return false;
  }
}

export function applyPatches() {
  if (!existsSync(upstreamDir) || !existsSync(patchesDir)) {
    return;
  }
  // Always start from the pristine pinned tree: patches are the only source
  // of upstream changes, so resetting first makes application deterministic
  // (a reverse-apply check would fail once a later patch touches the same
  // file).
  execFileSync("git", ["-C", upstreamDir, "checkout", "--", "."], {
    stdio: "pipe",
  });
  const patches = readdirSync(patchesDir)
    .filter((f) => f.endsWith(".patch"))
    .sort();
  // Patches may create new files (e.g. src/managerActions.ts); `git
  // checkout -- .` does not remove those, so a second run would fail to
  // re-apply such a patch ("already exists in working directory"). Remove
  // every file a patch creates before applying.
  for (const patch of patches) {
    const lines = readFileSync(path.join(patchesDir, patch), "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (lines[i] === "--- /dev/null" && lines[i + 1]?.startsWith("+++ b/")) {
        rmSync(path.join(upstreamDir, lines[i + 1].slice("+++ b/".length)), {
          force: true,
        });
      }
    }
  }
  for (const patch of patches) {
    const patchPath = path.join(patchesDir, patch);
    if (gitApply(["--check", patchPath])) {
      gitApply([patchPath]);
      console.log(`[gotify] applied patch ${patch}`);
      continue;
    }
    throw new Error(`[gotify] patch ${patch} does not apply to upstream`);
  }
}

// Standalone use: bun scripts/apply-patches.mjs
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  applyPatches();
}
