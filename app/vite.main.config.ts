// Main-process build (contract U4 S3, 2026-12-01). Three runs, picked by --mode:
//   main        src/main/index.ts (with the daemon sources it imports) -> dist/main/index.mjs
//   main-pro    contract F1 (docs/decisions/0012): the paid edition's index.mjs instead, with the
//               "smolino-pro" condition (#app-extras, daemon #extras -> their pro/entry.ts), and
//               daemon/src/pro/pet/worker.ts -> dist/main/pet-worker.mjs (PetJobs' worker,
//               src/main/pro/entry.ts)
//   main-pro-sandbox  contract F2 (0012 §4-5): the same, but its license is Polar's sandbox
//               (development and test packages only; tools/check-package.mjs --pro refuses it
//               without --allow-sandbox). main-pro is production. The choice is made here, at
//               build time: the app has no run-time switch (a sandbox key is free to anyone).
//   hook        daemon/src/hook.ts       -> dist/main/smolino-hook.mjs
//   statusline  daemon/src/statusline.ts -> dist/main/smolino-statusline.mjs
// The two scripts Claude Code runs are built alone, so each is one file with no shared chunk
// (step S4 puts them outside the asar archive). "main" or "main-pro" runs first and empties
// dist/main. The two scripts are the same in both editions.
//
// npm packages are not bundled: they load from app/node_modules at run time, at the versions
// app/package.json pins (the daemon's). Node built-ins and electron are not bundled either.
// No source maps (they would carry the sources and the build machine's paths).
//
// import.meta.main is set to false: daemon/src/main.ts starts a daemon of its own when it is
// the entry module, and bundled into index.mjs it would be (the app starts one already).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { builtinModules } from "node:module";
import { defaultServerConditions, defineConfig } from "vite";

const PACKAGES = ["electron", "serialport", "esptool-js", "@jsquash/webp", "pngjs"];
const external = (id: string): boolean =>
  id.startsWith("node:") || builtinModules.includes(id) || PACKAGES.some((p) => id === p || id.startsWith(`${p}/`));

const PARTS: Record<string, Record<string, string>> = {
  "main": { "index": "src/main/index.ts" },
  "main-pro": { "index": "src/main/index.ts", "pet-worker": "../daemon/src/pro/pet/worker.ts" },
  "main-pro-sandbox": { "index": "src/main/index.ts", "pet-worker": "../daemon/src/pro/pet/worker.ts" },
  hook: { "smolino-hook": "../daemon/src/hook.ts" },
  statusline: { "smolino-statusline": "../daemon/src/statusline.ts" },
};

export default defineConfig(({ mode }) => {
  const input = PARTS[mode];
  if (input === undefined) throw new Error(`vite.main.config.ts: --mode must be one of ${Object.keys(PARTS).join(", ")}`);
  // Contract F1: the paid edition's seams ("imports" in app/ and daemon/package.json).
  const pro = mode === "main-pro" || mode === "main-pro-sandbox";
  const conditions = pro ? [...defaultServerConditions, "smolino-pro"] : [...defaultServerConditions];
  // Contract F2: the paid edition's license settings (src/main/pro/license.ts LicenseConfig).
  const define: Record<string, string> = { "import.meta.main": "false" };
  if (pro) {
    const env = mode === "main-pro-sandbox" ? "sandbox" : "production";
    const all = JSON.parse(readFileSync(join(import.meta.dirname, "src", "main", "pro", "license-config.json"), "utf8"));
    define.__SMOLINO_LICENSE__ = JSON.stringify({ env, ...all[env] });
  }
  return {
    publicDir: false,
    define,
    resolve: { conditions },
    ssr: { resolve: { conditions, externalConditions: conditions } },
    build: {
      ssr: true,
      target: "node24",
      outDir: "dist/main",
      emptyOutDir: mode === "main" || pro,
      sourcemap: false,
      minify: false,
      copyPublicDir: false,
      rolldownOptions: {
        input,
        external,
        output: { format: "es", entryFileNames: "[name].mjs", chunkFileNames: "chunks/[name]-[hash].mjs" },
      },
    },
  };
});
