import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { applyPatches } from "./scripts/apply-patches.mjs";

// Apply our patches to the upstream submodule before Vite reads sources.
// The upstream ui/vite.config.ts is bypassed for the app web root: it builds
// for the Go binary embed (outDir ui/build). This config builds the same
// patched sources for the Dopame web root (outDir dist).
applyPatches();

const repoDir = path.dirname(fileURLToPath(import.meta.url));
const uiDir = path.resolve(repoDir, "upstream/ui");

function decoratorPreset(options: Record<string, unknown>) {
  return {
    preset: () => ({
      plugins: [["@babel/plugin-proposal-decorators", options]],
    }),
    rolldown: {
      filter: { code: "@" },
    },
  };
}

export default defineConfig({
  // acdev invokes the Vite build with the project root, so the entry point
  // is the index.html at the repo root, which loads the upstream UI sources.
  // The root config therefore does not set `root`.
  base: "./",
  publicDir: path.join(uiDir, "public"),
  plugins: [
    react(),
    babel({
      presets: [decoratorPreset({ version: "2022-03" })],
    }),
  ],
  define: {
    // Some libraries use the global object, even though it doesn't exist in
    // the browser.
    global: {},
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    assetsDir: "static",
    rollupOptions: {
      // acde:actions is provided by the Dopame runtime, not by npm; keep the
      // dynamic import in the bundle so the page can try it at runtime
      // (and fall back gracefully when the import rejects).
      external: ["acde:actions"],
    },
  },
});
