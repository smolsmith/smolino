// What may be written, and where (contract U2, 2026-11-27, docs/decisions/0007). Pure functions,
// no port, no esptool-js.
//
// Only the app area is written: app0 at 0x10000, 0x640000 bytes [strong: PlatformIO package
// framework-arduinoespressif32 4.30312.261024 tools/partitions/default_16MB.csv:4, the table
// firmware/platformio.ini:31 selects]. Before that, two regions are only read (their MD5):
//   * the partition table at 0x8000 must be the one this image was built with (the build's
//     partitions.bin; a board with another layout is U3's "first install", not an update);
//     0x8000 [strong: the same package's tools/platformio-build.py:470]. At most 0xC00 bytes
//     [strong: ESP_PARTITION_TABLE_MAX_LEN, framework-arduinoespressif32-esp32s3-libs 3.3.12
//     include/bootloader_support/include/esp_flash_partitions.h:63]; our build's is 3072 [measured];
//   * otadata at 0xe000, 0x2000 bytes [strong: default_16MB.csv:3] must be boot_app0.bin, which
//     PlatformIO writes there on every upload [strong: platformio-build.py:471-474]. Then the
//     bootloader starts app0. The firmware has no OTA code that could change it (no esp_ota_*,
//     Update.begin or ArduinoOTA under firmware/src and lib, measured 2026-11-27).
//
// First install (contract U3, 2026-11-27): a board still on Waveshare's factory firmware has
// another partition layout (factory app at 0x110000, otadata at 0x10d000, SPIFFS "storage" at
// 0xc90000; read from this board's factory backup, ~/factory-backup.bin sha256 76041861...,
// docs/analysis.md:64, with gen_esp32part.py [measured 2026-11-27]). There the four regions a
// PlatformIO upload writes are written (platformio-build.py:465-475): the app, otadata, the
// bootloader and, last, the partition table. Until the table is written the board keeps its
// factory table. Only a board whose table is exactly that factory table is taken
// (FACTORY_PARTITIONS_MD5); after a failed install of this app, on the same port, also ours or
// an erased one (checkInstall `recovering`). Nothing is erased; no other address is written.
//
// Restore (contract R, 2026-11-28): a backup the app read before a first install is written back
// whole (0x0, 16 MB) only onto the same board (boardId, see below).
//
// Log lines: esptool-js prints the chip's MAC address while connecting (lib/esploader.js:1398).
// Nothing that looks like a MAC address is passed on (logLine).

export const APP0_OFFSET = 0x10000;
export const APP0_BYTES = 0x640000;
export const PARTITIONS_OFFSET = 0x8000;
export const PARTITIONS_MAX_BYTES = 0xc00;
export const OTADATA_OFFSET = 0xe000;
export const OTADATA_BYTES = 0x2000;
// md5 of framework-arduinoespressif32 4.30312.261024 tools/partitions/boot_app0.bin, 8192 bytes [measured 2026-11-27].
export const BOOT_APP0_MD5 = "e6327541e2dc394ca2c3b3280ac0f39f";
export const FLASH_SIZE = "16MB";            // N16R8 [strong: firmware/platformio.ini:30 board_upload.flash_size]
export const CHIP_NAME = "ESP32-S3";

// What the app's manifest says about the image it carries (app/tools/fw-manifest.mjs).
export interface ImageExpect {
  sha256: string;                            // 64 lower-case hex
  elf: string;                               // 16 lower-case hex, the image's ELF sha256 start
  size: number;
  partitions: { size: number; md5: string }; // the build's partitions.bin
}

// null: the image may be written. Otherwise why not (for the log; the app says it in Korean).
export function checkImage(bin: Uint8Array, want: ImageExpect, sha256: (b: Uint8Array) => string): string | null {
  if (bin.length < 208 || bin.length > APP0_BYTES) return `image size ${bin.length} is out of range`;
  if (bin.length !== want.size) return `image size ${bin.length} is not the manifest's ${want.size}`;
  if (bin[0] !== 0xe9) return "not an ESP image";
  if (!/^[0-9a-f]{64}$/.test(want.sha256) || sha256(bin) !== want.sha256) return "the image's sha256 is not the manifest's";
  // The app description: magic 0xABCD5432 at 32, app_elf_sha256 at 176 (contract U1).
  const magic = (bin[32]! | (bin[33]! << 8) | (bin[34]! << 16) | (bin[35]! << 24)) >>> 0;
  if (magic !== 0xabcd5432) return "no app description at offset 32";
  if (Buffer.from(bin.subarray(176, 184)).toString("hex") !== want.elf) return "the image's build id is not the manifest's";
  const p = want.partitions;
  if (!Number.isInteger(p.size) || p.size < 32 || p.size > PARTITIONS_MAX_BYTES || p.size % 32 !== 0) return "the manifest's partition table size is out of range";
  if (!/^[0-9a-f]{32}$/.test(p.md5)) return "the manifest's partition table md5 is not 32 hex digits";
  return null;
}

// An MD5 as the loader answers it, in 32 lower-case hex digits, or null. The stub answers 16
// bytes (esptool-js turns them into 32 hex digits); the ROM answers 32 ASCII hex digits, which
// esptool-js turns into 64 hex digits (lib/esploader.js:1216-1226; "32 hex-coded ASCII",
// https://docs.espressif.com/projects/esptool/en/latest/esp32s3/advanced-topics/serial-protocol.html).
export function md5Hex(answer: string): string | null {
  const t = answer.toLowerCase();
  if (/^[0-9a-f]{32}$/.test(t)) return t;
  if (/^[0-9a-f]{64}$/.test(t)) {
    const ascii = Buffer.from(t, "hex").toString("latin1").toLowerCase();
    if (/^[0-9a-f]{32}$/.test(ascii)) return ascii;
  }
  return null;
}

export type LayoutVerdict = "ok" | "flash-size" | "partitions" | "otadata";

// The board's layout from read-only answers. Anything but "ok" stops before a write.
export function checkLayout(seen: { flashSize: string | undefined; partitionsMd5: string; otadataMd5: string }, want: ImageExpect): LayoutVerdict {
  if (seen.flashSize !== FLASH_SIZE) return "flash-size";
  if (md5Hex(seen.partitionsMd5) !== want.partitions.md5) return "partitions";
  if (md5Hex(seen.otadataMd5) !== BOOT_APP0_MD5) return "otadata";
  return "ok";
}

// ---------------------------------------------------------------- first install (contract U3)
export const BOOTLOADER_OFFSET = 0x0;
// The bootloader must end before the partition table [strong: CONFIG_PARTITION_TABLE_OFFSET
// 0x8000, framework-arduinoespressif32-esp32s3-libs 3.3.12 qio_opi/include/sdkconfig.h:474].
export const BOOTLOADER_MAX_BYTES = PARTITIONS_OFFSET;
export const BOOT_APP0_BYTES = OTADATA_BYTES;
// The factory table's first 3072 bytes at 0x8000 (Waveshare ESP32-S3-Touch-AMOLED-2.16, factory
// apps built 2026-07-18) [measured 2026-11-27 from the factory backup].
export const FACTORY_PARTITIONS_BYTES = 3072;
export const FACTORY_PARTITIONS_MD5 = "18f96b212fd56bfa95d847963cb74c5f";
// 3072 bytes of 0xFF: a table sector erased by a write that stopped part way [measured].
export const ERASED_PARTITIONS_MD5 = "988a096f6bee866b744ec2be0247ba9e";
export const FLASH_BYTES = 16 * 1024 * 1024;
// esptool-js's ESP32-S3 getPsramCap() code for "Embedded PSRAM 8MB" (lib/targets/esp32s3.js:156-160);
// this board: "Embedded PSRAM 8MB (AP_3v3)" (docs/m1-results.md:378) [measured].
export const PSRAM_CAP_8MB = 1;
// GET_SECURITY_INFO flag bits (esptool-js lib/types/securityInfo.js:2-14).
export const SECURE_BOOT_EN = 1 << 0;
export const SECURE_DOWNLOAD_ENABLE = 1 << 2;

// The three extra files of an install, as the app carries them (app/tools/fw-manifest.mjs).
export interface InstallFiles { bootloader: Uint8Array; partitions: Uint8Array; bootApp0: Uint8Array }
export interface InstallExpect extends ImageExpect { bootloader: { size: number; md5: string } }

// null: the files may be written. Otherwise why not. The app image itself: checkImage.
export function checkInstallFiles(f: InstallFiles, want: InstallExpect, md5: (b: Uint8Array) => string): string | null {
  const b = want.bootloader;
  if (!Number.isInteger(b.size) || b.size < 32 || b.size > BOOTLOADER_MAX_BYTES) return "the manifest's bootloader size is out of range";
  if (!/^[0-9a-f]{32}$/.test(b.md5)) return "the manifest's bootloader md5 is not 32 hex digits";
  if (f.bootloader.length !== b.size) return `bootloader size ${f.bootloader.length} is not the manifest's ${b.size}`;
  if (f.bootloader[0] !== 0xe9) return "the bootloader is not an ESP image";
  if (md5(f.bootloader) !== b.md5) return "the bootloader's md5 is not the manifest's";
  if (f.partitions.length !== want.partitions.size) return `partition table size ${f.partitions.length} is not the manifest's ${want.partitions.size}`;
  if (f.partitions[0] !== 0xaa || f.partitions[1] !== 0x50) return "the partition table does not start with an entry";
  if (md5(f.partitions) !== want.partitions.md5) return "the partition table's md5 is not the manifest's";
  if (f.bootApp0.length !== BOOT_APP0_BYTES || md5(f.bootApp0) !== BOOT_APP0_MD5) return "boot_app0 is not the known one";
  return null;
}

export type SecurityVerdict = "ok" | "secure-boot" | "encryption" | "secure-download" | "unknown";

// Secure boot would refuse our unsigned bootloader, for good; encrypted flash would hold
// unreadable data. Either: no write. flashCryptCnt: any bit set counts (stricter than "odd").
export function checkSecurity(s: { flags: number; flashCryptCnt: number } | null): SecurityVerdict {
  if (s === null || !Number.isInteger(s.flags) || !Number.isInteger(s.flashCryptCnt)) return "unknown";
  if (s.flags & SECURE_BOOT_EN) return "secure-boot";
  if (s.flashCryptCnt !== 0) return "encryption";
  if (s.flags & SECURE_DOWNLOAD_ENABLE) return "secure-download";
  return "ok";
}

export type InstallVerdict = "ok" | "flash-size" | "psram" | "partitions" | Exclude<SecurityVerdict, "ok">;

// The board as an install target, from read-only answers. Anything but "ok" stops before a write.
// factoryTableMd5: md5 of FACTORY_PARTITIONS_BYTES at 0x8000; ourTableMd5: of want.partitions.size there.
export function checkInstall(seen: {
  flashSize: string | undefined; psramCap: number | null; security: SecurityVerdict;
  factoryTableMd5: string; ourTableMd5: string;
}, want: InstallExpect, recovering: boolean): InstallVerdict {
  if (seen.security !== "ok") return seen.security;
  if (seen.flashSize !== FLASH_SIZE) return "flash-size";
  if (seen.psramCap !== PSRAM_CAP_8MB) return "psram";
  if (md5Hex(seen.factoryTableMd5) === FACTORY_PARTITIONS_MD5) return "ok";
  if (recovering) {
    const t = md5Hex(seen.ourTableMd5);
    if (t === want.partitions.md5) return "ok";
    if (md5Hex(seen.factoryTableMd5) === ERASED_PARTITIONS_MD5) return "ok";
  }
  return "partitions";
}

// The install's writes, in order: the table last (see the header).
export function installPlan(app: Uint8Array, f: InstallFiles): { data: Uint8Array; address: number }[] {
  return [
    { data: app, address: APP0_OFFSET },
    { data: f.bootApp0, address: OTADATA_OFFSET },
    { data: f.bootloader, address: BOOTLOADER_OFFSET },
    { data: f.partitions, address: PARTITIONS_OFFSET },
  ];
}

// ---------------------------------------------------------------- restore (contract R, 2026-11-28)
// Writing a whole-board backup back, 16 MB from 0x0, only onto the board it was read from. That
// board is told by its factory MAC, which lives in eFuse, not in flash: the ROM loader answers it
// even when the flash holds nothing that boots (esptool-js 0.7.1 lib/targets/esp32s3.js:186-209
// reads it with register reads at EFUSE_BASE + 0x044, :9). Only a hash of it is kept or compared
// (boardId); the MAC itself is never stored or logged. The hash has no secret in it, and the
// MAC's first three bytes (the maker) are known, so the MAC can be found again from the id with
// about 2^24 tries: the id is treated like the MAC (kept only in the user's own 0600 note, never
// logged, committed or shared). It guards against a mistake (another board's backup), not
// against someone who edits the note. No partition table check: whatever the board holds now is
// replaced.

export const BOARD_ID_PREFIX = "smolino-board-v1:";

// The board id of a MAC as esptool-js gives it (six hex pairs joined by ":"), or null for anything else.
export function boardId(mac: string, sha256: (b: Uint8Array) => string): string | null {
  const t = mac.trim().toLowerCase();
  if (!/^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/.test(t)) return null;
  return sha256(new TextEncoder().encode(BOARD_ID_PREFIX + t.replace(/:/g, "")));
}

// null: the backup may be written. Otherwise why not. It must be a whole board that boots far
// enough to be worth writing: an image header at 0x0 (byte 0xE9, ESP_IMAGE_HEADER_MAGIC) and a
// partition table entry at 0x8000 (bytes 0xAA 0x50: ESP_PARTITION_MAGIC 0x50AA, little-endian)
// [strong: framework-arduinoespressif32-esp32s3-libs 3.3.12 include/bootloader_support/include/
// esp_app_format.h:76 and esp_flash_partitions.h:16]. checkInstallFiles checks the same bytes.
export function checkRestoreImage(bin: Uint8Array, board: string): string | null {
  if (bin.length !== FLASH_BYTES) return `backup size ${bin.length} is not ${FLASH_BYTES}`;
  if (bin[BOOTLOADER_OFFSET] !== 0xe9) return "the backup has no bootloader at 0x0";
  if (bin[PARTITIONS_OFFSET] !== 0xaa || bin[PARTITIONS_OFFSET + 1] !== 0x50) return "the backup has no partition table at 0x8000";
  if (!/^[0-9a-f]{64}$/.test(board)) return "the backup's board id is not 64 hex digits";
  return null;
}

export type RestoreVerdict = "ok" | "flash-size" | "psram" | "board" | Exclude<SecurityVerdict, "ok">;

// The board as a restore target, from read-only answers. boardId: of the MAC read now (null when
// it could not be read or understood). Anything but "ok" stops before a write.
export function checkRestore(seen: {
  flashSize: string | undefined; psramCap: number | null; security: SecurityVerdict; boardId: string | null;
}, board: string): RestoreVerdict {
  if (seen.security !== "ok") return seen.security;
  if (seen.flashSize !== FLASH_SIZE) return "flash-size";
  if (seen.psramCap !== PSRAM_CAP_8MB) return "psram";
  if (seen.boardId === null || seen.boardId !== board) return "board";
  return "ok";
}

const MAC_LIKE = /\b[0-9a-f]{2}(?:[:-][0-9a-f]{2}){5}\b/i;

// A loader line as it may be logged, or null when it is dropped: anything with a MAC-like
// value or the MAC line itself, and the per-block "Writing at" lines (progress goes elsewhere).
export function logLine(line: string): string | null {
  const t = line.replace(/[\r\n]+/g, " ").trim();
  if (t === "") return null;
  if (MAC_LIKE.test(t) || /\bMAC\b/i.test(t)) return null;
  if (/^Writing at 0x/.test(t)) return null;
  return t.slice(0, 200);
}

// An error's message as it may be logged (same rule as logLine; a dropped one becomes "?").
export function errorText(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return logLine(m) ?? "?";
}
