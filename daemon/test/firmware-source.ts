// The firmware side of the daemon <-> board contract tests (test/contract.test.ts and, in the
// paid tree, test/pro/contract.test.ts): our firmware sources as text and the constants in
// them. Split out of contract.test.ts in contract F1 (docs/decisions/0012), bodies unchanged
// except that sources() also reads the sub-folders (the paid part's pro/).
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const FIRMWARE = join(import.meta.dirname, "..", "..", "firmware");
export const APPS = join(FIRMWARE, "src", "smolino_apps");
export const VECTORS = join(FIRMWARE, "test", "vectors");
export const skip = !existsSync(APPS) || !existsSync(VECTORS);

export const read = (...p: string[]): string => readFileSync(join(...p), "utf8");

// Our firmware sources, by file name. Constants are looked up by name in all of them and
// must be defined exactly once, so moving or renaming a file does not break this test but
// a second definition does. Generated data and the stand-alone M1/M2 test apps are left out.
const LEFT_OUT = new Set(["test_pack.h", "bringup.cpp", "spike_render.cpp", "ble_probe.cpp"]);
export function sources(): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of (readdirSync(APPS, { recursive: true }) as string[]).sort()) {
    const name = f.split(/[\\/]/).pop()!;
    if (/\.(h|cpp)$/.test(name) && !LEFT_OUT.has(name) && !f.includes("third_party") && !f.startsWith("shim")) out.set(name, read(APPS, f));
  }
  out.set("hal_serial.h", read(FIRMWARE, "lib", "smolino_hal", "src", "hal_serial.h"));
  out.set("hal_audio.h", read(FIRMWARE, "lib", "smolino_hal", "src", "hal_audio.h"));
  return out;
}
export function findOnce(what: string, re: RegExp): RegExpExecArray {
  const hits: [string, RegExpExecArray][] = [];
  for (const [file, text] of sources()) {
    const m = new RegExp(re.source, "g");
    for (let x = m.exec(text); x !== null; x = m.exec(text)) hits.push([file, x]);
  }
  assert.equal(hits.length, 1, `${what}: expected one definition in the firmware, found ${hits.length}` +
    (hits.length > 0 ? ` (${hits.map((h) => h[0]).join(", ")})` : ""));
  return hits[0]![1];
}

// `constexpr <type> <name> = <expr>;` -> the expression text.
export function constExpr(name: string): string {
  return findOnce(name, new RegExp(`constexpr\\s+[\\w:]+\\s+${name}(?:\\[\\])?\\s*=\\s*([^;]+);`))[1]!.trim();
}
// A plain integer, or a product of plain integers such as `1024 * 1024`.
export function constInt(name: string): number {
  const expr = constExpr(name);
  assert.match(expr, /^\d+(\s*\*\s*\d+)*$/, `${name} = ${expr} is not a plain number`);
  return expr.split("*").reduce((n, f) => n * Number(f.trim()), 1);
}
// The strings of `<name>[...] = {"a", "b"}`.
export function stringList(name: string): string[] {
  const m = findOnce(name, new RegExp(`\\b${name}\\[[^\\]]*\\]\\s*=\\s*\\{([^}]*)\\}`));
  return [...m[1]!.matchAll(/"([^"]*)"/g)].map((x) => x[1]!);
}

