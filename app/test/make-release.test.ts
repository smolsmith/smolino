// Contract RL1 (first free release, docs/decisions/0012 §4-7): the release tool's fixed parts.
// Pass: the file names carry the version; FLASHING.txt gives the four places the app's First
// Install writes, the partition table last, and sends people to the app first; the private-text
// scan finds this machine's home, any "/Users/<name>" path, the user name, the git e-mail and (in
// text) a MAC address, also inside binary bytes; Electron's bare "/Users/" constant passes.
// Forbidden: an offset other than the app's own constants; a scan that misses a home path in a
// binary; a MAC finding in a binary file (its bytes are not text).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { APP0_OFFSET, BOOTLOADER_OFFSET, OTADATA_OFFSET, PARTITIONS_OFFSET } from "../../daemon/src/flash/preflight.ts";
import { badLinks, FLASH_LAYOUT, flashingText, privateNeedles, releaseNames, scanBytes, walkFiles, walkTree } from "../tools/make-release.mjs";

test("RL1 release file names carry the version", () => {
  assert.deepEqual(releaseNames("0.1.0"), {
    dir: "v0.1.0", dmg: "Smolino-free-0.1.0-arm64.dmg", zip: "smolino-free-firmware-0.1.0.zip", volume: "Smolino - free 0.1.0",
  });
});

test("RL1 the flash layout is the First Install's, the partition table last", () => {
  assert.deepEqual(FLASH_LAYOUT.map((f) => [f.file, f.offset]), [
    ["firmware.bin", APP0_OFFSET], ["boot_app0.bin", OTADATA_OFFSET], ["bootloader.bin", BOOTLOADER_OFFSET], ["partitions.bin", PARTITIONS_OFFSET],
  ]);
  assert.deepEqual([APP0_OFFSET, OTADATA_OFFSET, BOOTLOADER_OFFSET, PARTITIONS_OFFSET], [0x10000, 0xe000, 0x0, 0x8000]);
});

test("RL1 FLASHING.txt: the app first, each place with its sha256", () => {
  const shas = { "firmware.bin": "a".repeat(64), "boot_app0.bin": "b".repeat(64), "bootloader.bin": "c".repeat(64), "partitions.bin": "d".repeat(64) };
  const t = flashingText("0.1.0", { env: "amoled216-m3", commit: "f".repeat(40), elf: "0123456789abcdef" }, shas);
  assert.match(t, /First Install\.\.\. saves a backup of the whole board first/);
  assert.match(t, /makes no backup/);
  assert.match(t, /tag v0\.1\.0/);
  const order = ["0x10000  firmware.bin", "0xe000   boot_app0.bin", "0x0      bootloader.bin", "0x8000   partitions.bin"].map((s) => t.indexOf(s));
  assert.ok(order.every((i) => i > 0), "each place is listed");
  assert.deepEqual([...order].sort((a, b) => a - b), order, "in the order the app writes them");
  for (const s of Object.values(shas)) assert.ok(t.includes(`sha256 ${s}`));
  assert.doesNotMatch(t, /esptool|write[-_]flash/);
});

test("RL1 private-text scan", () => {
  // Assembled from pieces, so the repository's own scans (pre-commit B1/B2, the public export)
  // do not see a home path, an e-mail address or a MAC address in this file.
  const home = "/" + "Users/" + "Kim";
  const mail = "kim" + "@" + "example.org";
  const mac = ["AA", "bb", "01", "23", "45", "67"].join(":");
  const needles = privateNeedles({ home, user: "Kimchi", email: mail });
  assert.deepEqual(needles, [home, "Kimchi", mail]);
  const bin = Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(home + "/x"), Buffer.from([0xff])]);
  assert.ok(scanBytes(bin, needles, false).includes(home), "this machine's home inside binary bytes");
  const other = Buffer.concat([Buffer.from([0]), Buffer.from("/" + "Users/" + "Lee/build/x.c"), Buffer.from([0])]);
  assert.deepEqual(scanBytes(other, needles, false), ["home path"], "another person's home path inside binary bytes");
  const electron = Buffer.concat([Buffer.from("version"), Buffer.from([0]), Buffer.from("/" + "Users/"), Buffer.from([0]), Buffer.from("N6icu")]);
  assert.deepEqual(scanBytes(electron, needles, false), [], "Electron's bare \"/Users/\" constant is not a home path");
  const none: string[] = [];
  const L = (s: string, enc: BufferEncoding = "latin1") => scanBytes(Buffer.from(s, enc), none, false);
  const users = "/" + "Users/", homeDir = "/" + "home/", win = "C:" + "\\" + "Users" + "\\";
  assert.deepEqual(L(`"${homeDir}Lee/x"`), ["home path"], "a Linux home path");
  assert.deepEqual(L(`${win}Lee`), ["home path"], "a Windows home path");
  assert.deepEqual(L(`${users}Lee`, "utf16le"), ["home path"], "a macOS home path in UTF-16");
  assert.deepEqual(L(`${win}Lee`, "utf16le"), ["home path"], "a Windows home path in UTF-16");
  assert.deepEqual(L("https://www.quad9.net" + homeDir + "privacy/"), [], "Electron's quad9 URL is not a home path");
  assert.deepEqual(L(`file://${users}Lee/x`), ["home path"], "a file URL to a macOS home");
  assert.deepEqual(L(`/System/Volumes/Data${users}Lee`), ["home path"], "a macOS home under the data volume");
  assert.deepEqual(L(`/mnt/c${users}Lee`), ["home path"], "a Windows home seen from WSL");
  assert.deepEqual(L(`file://${homeDir}Lee/x`), ["home path"], "a file URL to a Linux home");
  assert.deepEqual(L("C:" + "\\" + "Users" + "\\"), ["home path"], "a Windows Users folder with no name");
  assert.deepEqual(scanBytes(Buffer.from("Kimchi", "utf16le"), needles, false), ["Kimchi"], "the user name in UTF-16");
  assert.deepEqual(scanBytes(Buffer.from(`by ${mail}`), needles, true), [mail]);
  assert.deepEqual(scanBytes(Buffer.from(`board ${mac}`), needles, true), ["MAC address"]);
  assert.deepEqual(scanBytes(Buffer.from(`board ${mac}`), needles, false), [], "binary files: no MAC rule");
  assert.deepEqual(scanBytes(Buffer.from("plain text, 12:34 o'clock"), needles, true), []);
  assert.deepEqual(privateNeedles({ home: "/h", user: "ab", email: "" }), ["/h"], "short user names and no e-mail are left out");
});

test("RL1 the file walk does not follow links (the dmg's Applications link)", () => {
  const d = mkdtempSync(join(tmpdir(), "rl1-walk-"));
  try {
    mkdirSync(join(d, "src", "A.app", "Contents"), { recursive: true });
    writeFileSync(join(d, "src", "A.app", "Contents", "x.bin"), "x");
    mkdirSync(join(d, "elsewhere"));
    writeFileSync(join(d, "elsewhere", "not-mine.txt"), "y");
    symlinkSync(join(d, "elsewhere"), join(d, "src", "Applications"));
    symlinkSync(join(d, "elsewhere", "not-mine.txt"), join(d, "src", "file-link.txt"));
    assert.deepEqual(walkFiles(join(d, "src")), [join(d, "src", "A.app", "Contents", "x.bin")]);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("RL1 links: target scanned, none may point out but the Applications link", () => {
  const d = mkdtempSync(join(tmpdir(), "rl1-links-"));
  try {
    const root = join(d, "dmg");
    mkdirSync(join(root, "A.app", "Contents", "Versions", "A"), { recursive: true });
    symlinkSync("A", join(root, "A.app", "Contents", "Versions", "Current"));       // inside: fine
    symlinkSync("/Applications", join(root, "Applications"));
    const needles = privateNeedles({ home: "/" + "Users/" + "Kim", user: "Kimchi", email: "" });
    const allowed = new Map([[join(root, "Applications"), "/Applications"]]);
    assert.deepEqual(badLinks(root, walkTree(root).links, needles, allowed), []);
    symlinkSync("../../../outside", join(root, "A.app", "Contents", "up"));
    symlinkSync("/" + "Users/" + "Kim/secret", join(root, "A.app", "Contents", "home"));
    const bad = badLinks(root, walkTree(root).links, needles, allowed);
    assert.deepEqual(bad.sort(), [
      "A.app/Contents/home: private text in the target, points outside",
      "A.app/Contents/up: points outside",
    ]);
    assert.equal(badLinks(root, walkTree(root).links, needles).some((b) => b.startsWith("Applications:")), true, "the Applications link only when allowed");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("RL1 the temporary folder's removal does not follow links (the dmg's Applications link)", () => {
  const d = mkdtempSync(join(tmpdir(), "rl1-rm-"));
  try {
    mkdirSync(join(d, "keep"));
    writeFileSync(join(d, "keep", "file.txt"), "kept");
    mkdirSync(join(d, "tmp"));
    symlinkSync(join(d, "keep"), join(d, "tmp", "Applications"));
    rmSync(join(d, "tmp"), { recursive: true, force: true });       // as make-release.mjs does on exit
    assert.equal(existsSync(join(d, "tmp")), false);
    assert.equal(existsSync(join(d, "keep", "file.txt")), true, "the link's target is left alone");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});
