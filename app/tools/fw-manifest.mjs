// Contract U1: describes a firmware build for the app's firmware page.
// Reads firmware/.pio/build/<env>/firmware.bin, partitions.bin, bootloader.bin and three firmware
// headers, writes app/dist/firmware/manifest.json and a copy of the image, app/dist/firmware/
// firmware.bin, the one the app writes to the board (contract U2). Contract U3 (first install):
// also copies of bootloader.bin and partitions.bin there and boot_app0.bin, the other three
// files a first install writes. app/dist/ is not committed. Writes nothing under firmware/.
// Contract L stage C (docs/decisions/0008 §7, 2026-11-30): amoled216-m3 is the ESP-IDF build,
// so bootloader.bin is the one ESP-IDF v5.5.5 built for it, and boot_app0.bin is made here
// (see "otadata" below) instead of being read from the Arduino package.
//
//   node tools/fw-manifest.mjs [--env amoled216-m3]      (npm run fw-manifest)
//   node tools/fw-manifest.mjs --pro                     (npm run fw-manifest:pro)
// Contract F1 (docs/decisions/0012): amoled216-m3 is the free edition's firmware, whose hello
// answers pet=0 snd=0 sfx=0 (src/smolino_apps/extras_none.cpp caps()); --pro describes the paid
// edition's amoled216-m3-pro build instead, with the numbers its headers give, into
// app/dist/firmware-pro (electron-builder.pro.mjs packs it as Resources/firmware).
//
// From the image (esp_app_desc_t, PlatformIO package framework-espidf 4.50505.0 = ESP-IDF
// v5.5.5 as pinned in firmware/platformio.ini, components/esp_app_format/include/esp_app_desc.h:26-41):
// the image header (24 bytes) and the
// first segment header (8) come first, then the app description: magic 0xABCD5432 at 32,
// app_elf_sha256 at 32 + 144 = 176. Its first 8 bytes in lower-case hex are what the board
// answers as "elf=" (status_cmds.cpp cmdHello reads the same bytes, heartbeat.h formatHello). Checked on the amoled216-m3 build of 2026-11-24
// (Arduino) and the ESP-IDF amoled216-m3 build of 2026-11-30 (stage C): equal to sha256(firmware.elf).
//
// From the headers: each number the hello answer carries, found exactly once, or the tool stops.
// It also stops when a header is newer than the image (built before the last edit).
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { crc32 } from "node:zlib";
import { BOOT_APP0_BYTES, BOOT_APP0_MD5, BOOTLOADER_MAX_BYTES } from "../../daemon/src/flash/preflight.ts";
import { APP_SLOT_BYTES, parseManifest } from "../src/shared/fw-compare.ts";

const md5 = (b) => createHash("md5").update(b).digest("hex");

const APP = join(import.meta.dirname, "..");
const FW = join(APP, "..", "firmware");

const { values } = parseArgs({ options: { env: { type: "string" }, pro: { type: "boolean", default: false } } });
const pro = values.pro;
const env = values.env ?? (pro ? "amoled216-m3-pro" : "amoled216-m3");
// Each edition's own folder, so packaging one does not change the other's files.
const OUT_NAME = pro ? "firmware-pro" : "firmware";
const OUT_DIR = join(APP, "dist", OUT_NAME);
if (!/^[a-z0-9-]{1,32}$/.test(env)) fail(`bad --env: ${env}`);

function fail(msg) {
  process.stderr.write(`fw-manifest: ${msg}\n`);
  process.exit(1);
}

// ---- the image
const binFile = join(FW, ".pio", "build", env, "firmware.bin");
let bin;
try { bin = readFileSync(binFile); } catch { fail(`no image: firmware/.pio/build/${env}/firmware.bin (build it first)`); }
if (bin.length < 208 || bin.length > APP_SLOT_BYTES) fail(`image size ${bin.length} is out of range`);
if (bin[0] !== 0xe9) fail(`not an ESP image (first byte 0x${bin[0].toString(16)})`);
if (bin.readUInt32LE(32) !== 0xabcd5432) fail("no app description at offset 32");
const elfBytes = bin.subarray(176, 184);
if (elfBytes.every((b) => b === 0)) fail("the image's ELF sha256 is empty");
const elf = elfBytes.toString("hex");
const binTime = statSync(binFile).mtime;

// ---- the partition table (contract U2): the board's must match before the app writes
const partFile = join(FW, ".pio", "build", env, "partitions.bin");
let part;
try { part = readFileSync(partFile); } catch { fail(`no partition table: firmware/.pio/build/${env}/partitions.bin`); }
if (part.length < 32 || part.length > 0xc00 || part.length % 32 !== 0) fail(`partition table size ${part.length} is out of range`);
// ESP_PARTITION_MAGIC 0x50AA, little-endian (framework-espidf 4.50505.0
// components/bootloader_support/include/esp_flash_partitions.h:16); the size limit is :63 there.
if (part[0] !== 0xaa || part[1] !== 0x50) fail("partitions.bin does not start with a partition entry (0xAA 0x50)");

// ---- the first install's other files (contract U3)
const bootFile = join(FW, ".pio", "build", env, "bootloader.bin");
let boot;
try { boot = readFileSync(bootFile); } catch { fail(`no bootloader: firmware/.pio/build/${env}/bootloader.bin`); }
if (boot.length < 32 || boot.length > BOOTLOADER_MAX_BYTES) fail(`bootloader size ${boot.length} is out of range`);
if (boot[0] !== 0xe9) fail("bootloader.bin is not an ESP image");
// otadata (0xe000, 8 KB): the bytes of the boot_app0.bin a first install has always written
// and the update check expects on the board (BOOT_APP0_MD5, daemon/src/flash/preflight.ts),
// made from the ESP-IDF structure instead of read from the Arduino package (contract L
// stage C). Two esp_ota_select_entry_t, one per 4 KB sector (framework-espidf 4.50505.0
// components/bootloader_support/include/esp_flash_partitions.h:76-83: ota_seq u32,
// seq_label[20], ota_state u32, crc u32 = CRC of ota_seq only), all other bytes 0xFF:
//   sector 0: ota_seq 1 (boot the first OTA slot, app0 at 0x10000), seq_label and ota_state
//             0xFF, crc = esp_rom_crc32_le(UINT32_MAX, &ota_seq, 4)
//             (bootloader_support/src/bootloader_common_loader.c:69-71), which is
//             zlib crc32 with 0xFFFFFFFF as the running value;
//   sector 1: ota_seq 0, the rest 0xFF (not a valid entry: its crc does not match).
// Read from the old boot_app0.bin with xxd (2026-11-30). The md5 check below is the proof.
const bootApp0 = Buffer.alloc(BOOT_APP0_BYTES, 0xff);
bootApp0.writeUInt32LE(1, 0);
bootApp0.writeUInt32LE(crc32(bootApp0.subarray(0, 4), 0xffffffff), 28);
bootApp0.writeUInt32LE(0, 0x1000);
if (md5(bootApp0) !== BOOT_APP0_MD5) fail("internal: the made otadata is not the known boot_app0 bytes");

// ---- the numbers
const HEADERS = {
  config: "src/smolino_apps/app_config.h",
  pack: "src/smolino_apps/pet_pack.h",
  ...(pro ? { xfer: "src/smolino_apps/pro/pet_xfer.h" } : {}),
};
const text = {};
for (const [k, rel] of Object.entries(HEADERS)) {
  const f = join(FW, rel);
  text[k] = readFileSync(f, "utf8");
  if (statSync(f).mtime > binTime) fail(`${rel} is newer than the image: build again`);
}
function once(src, re, what) {
  const all = [...text[src].matchAll(re)];
  if (all.length !== 1) fail(`${what}: found ${all.length} times in ${HEADERS[src]}, expected exactly once`);
  return all[0][1];
}
const num = (src, name) => Number(once(src, new RegExp(`^constexpr\\s+int\\s+${name}\\s*=\\s*(\\d{1,6})\\s*;`, "gm"), name));
const tag = once("config", /^constexpr\s+char\s+kFirmwareTag\[\]\s*=\s*"([a-z0-9.-]{1,16})"\s*;/gm, "kFirmwareTag");
// The free edition's board answers 0 for the paid features (contract F1).
const numbers = {
  protocol: num("config", "kLineProtocol"),
  pet: pro ? num("xfer", "kProtocol") : 0,
  pack: num("pack", "kPackVersionMax"),
  snd: pro ? num("config", "kSoundVersion") : 0,
  sfx: pro ? num("config", "kSfxVersion") : 0,
  use: num("config", "kUsageScreenVersion"),
};

// ---- the commit
let commit = "", dirty = true;
try {
  commit = execFileSync("git", ["-C", FW, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  dirty = execFileSync("git", ["-C", FW, "status", "--porcelain", "--", "src", "lib", "platformio.ini"], { encoding: "utf8" }).trim() !== "";
} catch { /* not a git checkout: commit "" and dirty */ }
if (!/^[0-9a-f]{40}$/.test(commit)) commit = "";

const manifest = {
  schema: 3, env, tag, numbers, elf, size: bin.length,
  sha256: createHash("sha256").update(bin).digest("hex"), commit, dirty, built: binTime.toISOString(),
  partitions: { size: part.length, md5: md5(part) },
  install: { bootloader: { size: boot.length, md5: md5(boot) } },
};
const body = JSON.stringify(manifest, null, 2) + "\n";
if (parseManifest(body) === null) fail("internal: the manifest does not pass its own check");

mkdirSync(OUT_DIR, { recursive: true });
// The files first: a manifest never names a file that is not there yet. The bytes are the
// ones hashed above.
for (const [name, bytes] of [["firmware.bin", bin], ["bootloader.bin", boot], ["partitions.bin", part], ["boot_app0.bin", bootApp0]]) {
  const f = join(OUT_DIR, name);
  writeFileSync(f + ".tmp", bytes);
  renameSync(f + ".tmp", f);
}
const out = join(OUT_DIR, "manifest.json");
writeFileSync(out + ".tmp", body);
renameSync(out + ".tmp", out);
process.stdout.write(
  `fw-manifest: ${env} ${tag} elf=${elf} ${bin.length} bytes` +
  ` commit ${commit === "" ? "?" : commit.slice(0, 7)}${dirty ? " (dirty)" : ""}` +
  ` numbers ${Object.entries(numbers).map(([k, v]) => `${k}=${v}`).join(" ")}\n` +
  `  -> app/dist/${OUT_NAME}/manifest.json, firmware.bin, bootloader.bin, partitions.bin, boot_app0.bin\n`,
);
