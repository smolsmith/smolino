// The main-process build for test/main-build.test.ts and test/pro/main-build.test.ts: the
// three runs into a fresh folder under app/dist (so the npm packages resolve from
// app/node_modules, as they do for dist/main), and the B1 checks of what is in it.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { build } from "vite";

export const APP = join(import.meta.dirname, "..");

// mainMode: the main process's Vite mode, "main" for the free edition (contract F1; the paid
// edition's test names its own).
export async function buildMain(mainMode: string): Promise<string> {
  // A fresh checkout has no dist/ yet (contract F3: the public tree's own test run).
  mkdirSync(join(APP, "dist"), { recursive: true });
  const out = mkdtempSync(join(APP, "dist", ".test-main-"));
  for (const mode of [mainMode, "hook", "statusline"]) {
    await build({
      root: APP, configFile: join(APP, "vite.main.config.ts"), mode, logLevel: "silent",
      build: { outDir: out, emptyOutDir: mode === mainMode },
    });
  }
  return out;
}

export const files = (out: string): string[] =>
  readdirSync(out, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(out, join(e.parentPath, e.name))).sort();

// B1: exactly `top` entries (and chunks), only .mjs; no home path, node_modules code,
// import.meta.main or source map; imports only those `allowed`, and by the two Claude Code
// scripts node built-ins only; those two are single files.
export function checkBundle(out: string, top: string[], allowed: RegExp): void {
  const all = files(out);
  assert.deepEqual(all.filter((f) => !f.startsWith("chunks/")), top);
  assert.ok(all.every((f) => f.endsWith(".mjs")), `only .mjs: ${all.join(", ")}`);
  // The two Claude Code scripts run from the package's Resources folder, outside app.asar and
  // its node_modules: they may load Node built-ins only, or they would fail with output there
  // (principle 7; 2026-12-01 dist-reviewer note E4).
  const builtinsOnly = /^node:[a-z_/]+$/;
  for (const f of all) {
    const scriptOnly = f === "smolino-hook.mjs" || f === "smolino-statusline.mjs";
    const code = readFileSync(join(out, f), "utf8");
    assert.ok(!code.includes("/" + "Users/"), `${f}: home path`);
    assert.ok(!code.includes(homedir()), `${f}: this machine's home folder`);
    assert.ok(!code.includes("node_modules"), `${f}: node_modules code or path`);
    assert.ok(!code.includes("import.meta.main"), `${f}: import.meta.main`);
    assert.ok(!code.includes("sourceMappingURL"), `${f}: source map link`);
    // from "x", a bare import "x" at a line start, import("x"), require("x"); any quote kind.
    const forms = [/\bfrom\s*(["'])([^"'\n]+)\1/g, /^\s*import\s*(["'])([^"'\n]+)\1/gm,
                   /\bimport\s*\(\s*(["'`])([^"'`\n]+)\1/g, /\brequire\(\s*(["'`])([^"'`\n]+)\1/g];
    for (const m of forms.flatMap((rx) => [...code.matchAll(rx)])) {
      const spec = m[2]!;
      if (spec.startsWith("./") || spec.startsWith("../")) continue;
      assert.match(spec, scriptOnly ? builtinsOnly : allowed, `${f}: imports ${spec}`);
    }
  }
  for (const f of ["smolino-hook.mjs", "smolino-statusline.mjs"]) {
    const code = readFileSync(join(out, f), "utf8");
    assert.ok(!/\bfrom\s*"\.{1,2}\//.test(code) && !/\bimport\s*\(\s*"\.{1,2}\//.test(code), `${f} imports a file of its own`);
  }
}
