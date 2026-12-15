// Contract RL1 (first free release, docs/decisions/0012 §4-7): makes the release files of the
// free edition from a package already built and checked (npm run dist:mac, npm run check:package):
//   release/v<version>/Smolino-free-<version>-arm64.dmg      the app, an Applications link, the notices
//   release/v<version>/smolino-free-firmware-<version>.zip   the four images the app's First Install
//                                                            writes, manifest.json, the notices, FLASHING.txt
//   release/v<version>/SHA256SUMS.txt
//   node tools/make-release.mjs            (npm run dist:release)
// Uses only macOS's own hdiutil, ditto and codesign (no npm package, no network). Makes and checks
// everything in a temporary folder and copies it to release/v<version>/ only when every check
// passed (a failed run leaves no half-made release folder); refuses when that release folder exists
// (builds are not reproducible, docs/decisions/0007:53: a release is made once, from the build
// that was checked on the board). Refuses a firmware that is not the free build, was built from
// a dirty tree, or differs from the one inside the app.
// Checks before it reports success:
//   R4a hdiutil verify passes on the dmg
//   R4b mounted read-only, the app in the dmg passes codesign --verify --deep --strict
//   R4c the firmware files in the app (in the dmg), in the zip's folder and in dist/firmware are equal
//   R4d no home path, user name or git e-mail in any file or link target of the dmg's folder or
//       the zip's folder, and no link that points out of its folder (but the Applications link)
//       (the app bundle included); no MAC address in their text files
// Not a release step: it does not tag, push or upload anything (the user does, CLAUDE.md).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { APP0_OFFSET, BOOTLOADER_OFFSET, OTADATA_OFFSET, PARTITIONS_OFFSET } from "../../daemon/src/flash/preflight.ts";

export const APP_NAME = "Smolino - free";
export const FREE_ENV = "amoled216-m3";
// The order and places a First Install writes (daemon/src/flash/preflight.ts, CLAUDE.md area 6:
// the partition table last).
export const FLASH_LAYOUT = [
  { file: "firmware.bin", offset: APP0_OFFSET, what: "Smolino (the app image, app0)" },
  { file: "boot_app0.bin", offset: OTADATA_OFFSET, what: "otadata (boot from app0)" },
  { file: "bootloader.bin", offset: BOOTLOADER_OFFSET, what: "ESP-IDF second-stage bootloader" },
  { file: "partitions.bin", offset: PARTITIONS_OFFSET, what: "partition table" },
];
const FW_FILES = [...FLASH_LAYOUT.map((f) => f.file), "manifest.json"];

export const releaseNames = (version) => ({
  dir: `v${version}`,
  dmg: `Smolino-free-${version}-arm64.dmg`,
  zip: `smolino-free-firmware-${version}.zip`,
  volume: `Smolino - free ${version}`,
});

const hex = (n) => `0x${n.toString(16)}`;
export const sha256 = (b) => createHash("sha256").update(b).digest("hex");

export function flashingText(version, manifest, shas) {
  const rows = FLASH_LAYOUT.map((f) => `  ${hex(f.offset).padEnd(8)} ${f.file.padEnd(15)} ${f.what}\n             sha256 ${shas[f.file]}`).join("\n");
  return `Smolino free edition ${version}: board firmware
==============================================

Board: Waveshare ESP32-S3-Touch-AMOLED-2.16 (ESP32-S3, 16 MB flash, 8 MB PSRAM).

The supported way to put this firmware on a board is the app: "Smolino - free"
(Smolino-free-${version}-arm64.dmg) has the same files inside, and its
Firmware -> First Install... saves a backup of the whole board first and can put
it back later. These files are here for people who build and flash boards
themselves. Writing them with other tools makes no backup: the board's factory
firmware is gone unless you saved it yourself.

Build: env ${manifest.env}, commit ${manifest.commit}, elf ${manifest.elf}
Source: https://github.com/smolsmith/smolino (tag v${version})
The source tree's built-in sounds are computed tones; this firmware plays the
licensed sounds named in THIRD_PARTY_NOTICES.txt.

Where each file goes (the order the app writes them, the partition table last):
${rows}

Third-party notices: THIRD_PARTY_NOTICES.txt.
`;
}

// R4d: what must not be in a release file. Plain bytes: also finds them inside binaries.
// This machine's home folder, user name and git e-mail as they are (UTF-8 and UTF-16), and any
// home path in the forms the public export looks for (scripts/harness/export_free.py HOME_RULES): macOS
// "/Users/<name>", Linux "/home/<name>", Windows "<drive>:\Users\<name>", also in UTF-16.
// Two measured exceptions in Electron's own framework binary (2026-12-14, the same bytes in
// node_modules/electron/dist, so not from this machine): a bare "/Users/" followed by a NUL
// (a name character must follow the slash), and the quad9.net DNS privacy page URL, whose path
// starts with "home" (a "/home/" path is not a home path when a name character or "." stands right before it, as
// in a URL's host; the "/Users/" rule has no such exception).
export function privateNeedles({ home = homedir(), user = userInfo().username, email = "" } = {}) {
  return [...new Set([home, user.length >= 4 ? user : null, email || null].filter((x) => typeof x === "string" && x.length > 0))];
}
// On the bytes read as latin1 (one character per byte); the UTF-16 forms have a NUL after each.
const u16 = (s) => s.split("").map((c) => `${c}\x00`).join("");
const NAME = "[A-Za-z0-9._-]";
const BEFORE = "(?<![A-Za-z0-9._-])";
const HOME_PATH_RES = [
  new RegExp(`/Users/${NAME}`), new RegExp(`${BEFORE}/home/${NAME}`), new RegExp(`[A-Za-z]:\\\\{1,2}Users\\\\{1,2}`),
  new RegExp(`${u16("/Users/")}${NAME}\x00`), new RegExp(`${u16("/home/")}${NAME}\x00`), new RegExp(`[A-Za-z]\x00:\x00\\\\\x00(?:\\\\\x00)?${u16("Users")}\\\\\x00`),
];
const MAC_RE = /\b[0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5}\b/;
export function scanBytes(buf, needles, isText) {
  const hits = needles.filter((n) => buf.includes(Buffer.from(n)) || buf.includes(Buffer.from(n, "utf16le")));
  const text = buf.toString("latin1");
  if (HOME_PATH_RES.some((r) => r.test(text))) hits.push("home path");
  if (isText && MAC_RE.test(buf.toString("utf8"))) hits.push("MAC address");
  return hits;
}
const TEXT = /\.(txt|json|md|plist|strings|html|mjs|cjs|js)$/;
// The files and the links under a folder, without following links: the dmg's folder holds an
// "Applications" link to /Applications, and readdirSync({ recursive: true }) follows such links
// (measured 2026-12-14: the first R3 run stopped with EACCES on a path under
// <tmp>/dmg/Applications/<another app>/..., a folder only reachable through that link).
export function walkTree(dir) {
  const files = [], links = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isSymbolicLink()) links.push(p);
    else if (e.isDirectory()) { const sub = walkTree(p); files.push(...sub.files); links.push(...sub.links); }
    else if (e.isFile()) files.push(p);
  }
  return { files, links };
}
export const walkFiles = (dir) => walkTree(dir).files;
// R4d for links (2026-12-14 reviews): a link's target is text that goes into the dmg as it is,
// so it is scanned like a file; and every link must stay inside its folder (relative, resolving
// under the folder), except the dmg's own top-level "Applications" -> "/Applications".
export function badLinks(root, links, needles, allowed = new Map()) {
  const bad = [];
  for (const l of links) {
    const target = readlinkSync(l);
    if (allowed.get(l) === target) continue;
    const why = [];
    if (scanBytes(Buffer.from(target), needles, true).length > 0) why.push("private text in the target");
    const to = resolve(dirname(l), target);
    if (isAbsolute(target) || (to !== root && !to.startsWith(root + sep))) why.push("points outside");
    if (why.length > 0) bad.push(`${relative(root, l)}: ${why.join(", ")}`);
  }
  return bad;
}

function run(cmd, args) { return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }

async function main() {
  const APP = join(import.meta.dirname, "..");
  const version = JSON.parse(readFileSync(join(APP, "package.json"), "utf8")).version;
  const names = releaseNames(version);
  const out = join(APP, "release", names.dir);
  const bundle = join(APP, "release", "mac-arm64", `${APP_NAME}.app`);
  const notices = join(APP, "resources", "THIRD_PARTY_NOTICES.txt");
  const fwDir = join(APP, "dist", "firmware");
  const fail = (why) => { console.error(`make-release: ${why}`); process.exit(1); };
  if (existsSync(out)) fail(`${relative(APP, out)} exists: a release is made once (remove it yourself to make it again)`);
  if (!existsSync(bundle)) fail(`no package at ${relative(APP, bundle)} (npm run dist:mac first)`);
  const manifest = JSON.parse(readFileSync(join(fwDir, "manifest.json"), "utf8"));
  if (manifest.env !== FREE_ENV) fail(`dist/firmware is ${manifest.env}, not the free build ${FREE_ENV}`);
  if (manifest.dirty !== false) fail("dist/firmware was built from a tree with changes (manifest dirty)");
  const inApp = join(bundle, "Contents", "Resources", "firmware");
  const fwSha = Object.fromEntries(FW_FILES.map((f) => [f, sha256(readFileSync(join(fwDir, f)))]));
  const appDiff = FW_FILES.filter((f) => sha256(readFileSync(join(inApp, f))) !== fwSha[f]);
  if (appDiff.length > 0) fail(`the app's firmware differs from dist/firmware: ${appDiff.join(", ")} (package again)`);
  let email = "";
  try { email = run("git", ["-C", APP, "config", "user.email"]).trim(); } catch { /* none set */ }
  const needles = privateNeedles({ email });

  const tmp = mkdtempSync(join(tmpdir(), "smolino-release-"));
  process.on("exit", () => {
    try { run("hdiutil", ["detach", join(tmp, "mnt"), "-quiet"]); } catch { /* not attached */ }
    rmSync(tmp, { recursive: true, force: true });
  });
  // The dmg's folder: ditto keeps the app's signature and attributes as they are.
  const dmgSrc = join(tmp, "dmg");
  mkdirSync(dmgSrc);
  run("ditto", [bundle, join(dmgSrc, `${APP_NAME}.app`)]);
  symlinkSync("/Applications", join(dmgSrc, "Applications"));
  cpSync(notices, join(dmgSrc, "THIRD_PARTY_NOTICES.txt"));
  // The zip's folder.
  const zipSrc = join(tmp, "zip");
  mkdirSync(zipSrc);
  for (const f of FW_FILES) cpSync(join(fwDir, f), join(zipSrc, f));
  cpSync(notices, join(zipSrc, "THIRD_PARTY_NOTICES.txt"));
  writeFileSync(join(zipSrc, "FLASHING.txt"), flashingText(version, manifest, fwSha));

  // R4d before anything is written to release/.
  const hits = [];
  const dmgTree = walkTree(dmgSrc), zipTree = walkTree(zipSrc);
  for (const f of [...dmgTree.files, ...zipTree.files]) {
    const h = scanBytes(readFileSync(f), needles, TEXT.test(f));
    if (h.length > 0) hits.push(`${relative(tmp, f)}: ${h.length} finding(s)`);
  }
  hits.push(...badLinks(dmgSrc, dmgTree.links, needles, new Map([[join(dmgSrc, "Applications"), "/Applications"]])));
  hits.push(...badLinks(zipSrc, zipTree.links, needles));
  if (hits.length > 0) fail(`R4d private text or a link out found:\n  ${hits.slice(0, 10).join("\n  ")}`);
  console.log(`PASS R4d no home path, user name, git e-mail or MAC address (${dmgTree.files.length + zipTree.files.length} files), ${dmgTree.links.length + zipTree.links.length} links all inside but the Applications link`);

  const made = join(tmp, "out");
  mkdirSync(made);
  const dmg = join(made, names.dmg);
  const zip = join(made, names.zip);
  run("hdiutil", ["create", "-volname", names.volume, "-srcfolder", dmgSrc, "-fs", "HFS+", "-format", "UDZO", "-quiet", dmg]);
  run("ditto", ["-c", "-k", "--norsrc", "--noextattr", "--noacl", zipSrc, zip]);
  run("hdiutil", ["verify", "-quiet", dmg]);
  console.log("PASS R4a hdiutil verify");
  const mnt = join(tmp, "mnt");
  mkdirSync(mnt);
  run("hdiutil", ["attach", "-readonly", "-nobrowse", "-noverify", "-mountpoint", mnt, "-quiet", dmg]);
  const mountedApp = join(mnt, `${APP_NAME}.app`);
  run("codesign", ["--verify", "--deep", "--strict", mountedApp]);
  console.log("PASS R4b codesign --verify --deep --strict on the app in the dmg");
  const zipped = join(tmp, "unzipped");
  run("ditto", ["-x", "-k", zip, zipped]);
  const differ = FW_FILES.filter((f) => {
    const a = sha256(readFileSync(join(mountedApp, "Contents", "Resources", "firmware", f)));
    return a !== fwSha[f] || sha256(readFileSync(join(zipped, f))) !== fwSha[f];
  });
  const noticesIn = [join(mnt, "THIRD_PARTY_NOTICES.txt"), join(zipped, "THIRD_PARTY_NOTICES.txt"), join(mountedApp, "Contents", "Resources", "THIRD_PARTY_NOTICES.txt")];
  const noticesSha = sha256(readFileSync(notices));
  const noticesBad = noticesIn.filter((f) => !existsSync(f) || sha256(readFileSync(f)) !== noticesSha);
  run("hdiutil", ["detach", mnt, "-quiet"]);
  if (differ.length > 0 || noticesBad.length > 0) fail(`R4c differs: ${[...differ, ...noticesBad.map((f) => relative(tmp, f))].join(", ")}`);
  console.log("PASS R4c the firmware and the notices are the same in the app, the dmg and the zip");

  const sums = [names.dmg, names.zip].map((n) => `${sha256(readFileSync(join(made, n)))}  ${n}`).join("\n") + "\n";
  writeFileSync(join(made, "SHA256SUMS.txt"), sums);
  // Every check passed: only now the release folder appears.
  mkdirSync(out, { recursive: true });
  for (const n of [names.dmg, names.zip, "SHA256SUMS.txt"]) cpSync(join(made, n), join(out, n));
  const copied = [names.dmg, names.zip].filter((n) => sha256(readFileSync(join(out, n))) !== sha256(readFileSync(join(made, n))));
  if (copied.length > 0) fail(`copy to ${relative(APP, out)} differs: ${copied.join(", ")} (remove that folder and run again)`);
  console.log(`release ${version}: ${relative(APP, out)}\n${sums}firmware: env ${manifest.env}, commit ${manifest.commit}, elf ${manifest.elf}, firmware.bin sha256 ${fwSha["firmware.bin"]}`);
}

if (import.meta.main) await main();
