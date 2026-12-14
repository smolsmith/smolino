#!/usr/bin/env python3
"""smolino: the ESP-IDF build fits the boards in the field (contract L, docs/decisions/0008 T7).

App updates write 0x10000 only, so the new app image has to boot with the bootloader,
partition table, NVS and LittleFS the boards already carry (built by the Arduino env
from IDF v5.5.5). Checks, on .pio/build/<env>/:

I1  partitions.bin md5 = 118cbdbfce82eb12bbdeb7c59af2fce8 (the table on the boards;
    the app's update pre-check compares it with the board, 0008 §1.5);
I2  firmware.bin image header and app description: chip ESP32-S3 (id 9), chip revision
    range and eFuse block revision range as the Arduino image, MMU page 64 KB, flash
    16 MB / 80 MHz, IDF 5.5.5, size below the app partition (0x640000);
I3  the generated sdkconfig.h has the reference value for every key in
    tools/smolino/idf/reference_sdkconfig.txt, except the listed deliberate differences;
I4  the link map pulls in no member of the legacy ESP-IDF "driver" component
    (libdriver.a): its legacy drivers (i2c, i2s, adc, rmt, timer, ...; `grep -rl CONFLICT!`
    under framework-espidf 4.50505.0 components/driver/ lists 15 files) abort at startup
    when the new driver for
    the same peripheral is linked too, a boot loop before app code. Seen on the board
    2026-11-30 with i2c ("i2c: CONFLICT! driver_ng ...", driver/i2c/i2c.c:1738), fixed by
    CONFIG_SENSORLIB_ESP_IDF_NEW_API in platformio.ini;
I5  the bootloader was configured from the same sdkconfig as the app: every bootloader
    related key (BOOT_PREFIXES) of bootloader/config/sdkconfig.h equals the app's
    config/sdkconfig.h, both ways. A relative board_build.esp-idf.sdkconfig_path made the
    bootloader subproject resolve the path against its own source folder
    (framework-espidf tools/cmake/project.cmake:6-7), find no file and build on defaults:
    log INFO, no rollback, no QIO, no 16 MB (board 2026-11-30, docs/decisions/0008 §8).
I6  (contract BL1, docs/decisions/0009) when the build has the NimBLE host
    (CONFIG_BT_NIMBLE_ENABLED), its security and role keys in config/sdkconfig.h are the
    approved ones (BLE_SECURITY below): LE Secure Connections only (SM_SC on, SM_LEGACY off,
    SM_LVL 3, SM_SC_ONLY 1), security on, bonds kept in NVS (at most 3), one connection,
    peripheral and broadcaster only, no Bluedroid. The generated sdkconfig.<env> keeps a
    value it already has over sdkconfig.ble.defaults (BL0, 0009 §3.1), so the built header
    is what is checked. A build without NimBLE passes I6 (no Bluetooth at all).

reference_sdkconfig.txt holds facts read from the Arduino build's
qio_opi/include/sdkconfig.h (framework-arduinoespressif32-esp32s3-libs 3.3.12): the
keys of the areas the board depends on (flash, partitions, bootloader, PSRAM, caches,
console, watchdogs, core dump, FreeRTOS, log, MMU, LittleFS, NVS, drivers). Refresh it
with --write-reference <that sdkconfig.h> only when the reference build changes.

Usage (from firmware/, after `pio run -e amoled216-m3`):
    python3 -I tools/smolino/compare_image.py [--env amoled216-m3]
    python3 -I tools/smolino/compare_image.py --self-test
Exit 0 = PASS, 1 = FAIL, 2 = cannot check.
"""
import argparse
import glob
import hashlib
import os
import re
import struct
import sys

PARTITIONS_MD5 = "118cbdbfce82eb12bbdeb7c59af2fce8"
APP_PARTITION_SIZE = 0x640000
REFERENCE = os.path.join("tools", "smolino", "idf", "reference_sdkconfig.txt")

# Image header values of the Arduino build on the boards (esptool image-info of the
# Arduino amoled216-m3 firmware.bin, 2026-11-30, before stage C gave that env name to
# the ESP-IDF build): min chip revision v0.0, max v655.35,
# eFuse block revision 0.0 .. 1.99, MMU 64 KB, flash 16MB / 80m, ESP-IDF v5.5.5.
EXPECT_HEADER = {
    "chip_id": 9,
    "min_chip_rev_full": 0,
    "max_chip_rev_full": 0xFFFF,
    "min_efuse_blk_rev_full": 0,
    "max_efuse_blk_rev_full": 199,
    "mmu_page_size_log2": 16,
    "flash_size": "16MB",
    "flash_freq": "80m",
}

PREFIXES = (
    "CONFIG_ESPTOOLPY_FLASH", "CONFIG_PARTITION_TABLE", "CONFIG_BOOTLOADER_",
    "CONFIG_APP_ROLLBACK", "CONFIG_APP_COMPILE", "CONFIG_APP_RETRIEVE",
    "CONFIG_SPIRAM", "CONFIG_ESP_DEFAULT_CPU", "CONFIG_ESP32S3_INSTRUCTION",
    "CONFIG_ESP32S3_DATA_CACHE", "CONFIG_ESP32S3_REV", "CONFIG_ESP_REV",
    "CONFIG_ESP_CONSOLE", "CONFIG_ESP_INT_WDT", "CONFIG_ESP_TASK_WDT", "CONFIG_ESP_COREDUMP",
    "CONFIG_FREERTOS_HZ", "CONFIG_FREERTOS_ISR_STACKSIZE", "CONFIG_FREERTOS_IDLE",
    "CONFIG_FREERTOS_TIMER", "CONFIG_FREERTOS_WATCHPOINT", "CONFIG_FREERTOS_TASK_CREATE",
    "CONFIG_FREERTOS_NUMBER_OF_CORES", "CONFIG_FREERTOS_UNICORE",
    "CONFIG_LOG_DEFAULT", "CONFIG_LOG_MAXIMUM", "CONFIG_MMU_PAGE",
    "CONFIG_LITTLEFS", "CONFIG_NVS", "CONFIG_ESP_BROWNOUT", "CONFIG_ESP_SYSTEM_PANIC",
    "CONFIG_ESP_SYSTEM_MEMPROT", "CONFIG_ESP_MAIN_TASK", "CONFIG_ESP_TIMER_TASK",
    "CONFIG_SPI_FLASH_ERASE", "CONFIG_SPI_FLASH_WRITE", "CONFIG_SPI_FLASH_YIELD",
    "CONFIG_I2C_", "CONFIG_I2S_", "CONFIG_USJ_", "CONFIG_RTC_CLK", "CONFIG_COMPILER_CXX",
    "CONFIG_COMPILER_OPTIMIZATION", "CONFIG_COMPILER_STACK_CHECK", "CONFIG_ESP32S3_UNIVERSAL_MAC",
    "CONFIG_LIBC_STDOUT", "CONFIG_LIBC_STDIN",
)

# Deliberate differences (0008 §6): key -> the value ours must have (None = must be
# absent; ANY = not compared, with the reason in the comment). Review 2026-11-30: the
# intended values are pinned, not just skipped.
ANY = object()
ALLOWED = {
    # main task = loop task: core 1 and 8192 bytes, the Arduino loop task's values
    "CONFIG_ESP_MAIN_TASK_AFFINITY": "0x1",
    "CONFIG_ESP_MAIN_TASK_AFFINITY_CPU0": None,
    "CONFIG_ESP_MAIN_TASK_AFFINITY_CPU1": "1",
    "CONFIG_ESP_MAIN_TASK_STACK_SIZE": "8192",
    # the CSV's path only; the table's entries are checked by I1 (md5)
    "CONFIG_PARTITION_TABLE_CUSTOM_FILENAME": ANY,
    "CONFIG_PARTITION_TABLE_FILENAME": ANY,
    # depends on the Wi-Fi stack, which this firmware does not link
    "CONFIG_SPIRAM_TRY_ALLOCATE_WIFI_LWIP": None,
}


def load_header(path):
    d = {}
    with open(path, encoding="utf-8", errors="replace") as fp:
        for line in fp:
            m = re.match(r"#define (CONFIG_\w+) (.*)", line)
            if m:
                d[m.group(1)] = m.group(2).strip()
    return d


def load_reference(path):
    d = {}
    with open(path, encoding="utf-8") as fp:
        for line in fp:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            k, _, v = line.partition("=")
            d[k] = v
    return d


def compare_sdkconfig(ref, ours):
    bad = []
    for k, want in ALLOWED.items():
        if want is not ANY and ours.get(k) != want:
            bad.append("I3 %s: deliberate value %s, ours %s" % (k, want, ours.get(k)))
    for k, v in sorted(ref.items()):
        if k in ALLOWED:
            continue
        if ours.get(k) != v:
            bad.append("I3 %s: reference %s, ours %s" % (k, v, ours.get(k)))
    for k in sorted(ours):
        if k.startswith(PREFIXES) and k not in ref and k not in ALLOWED:
            bad.append("I3 %s: only in ours (%s)" % (k, ours[k]))
    return bad


BOOT_PREFIXES = ("CONFIG_BOOTLOADER_", "CONFIG_ESPTOOLPY_", "CONFIG_PARTITION_TABLE_", "CONFIG_SECURE_",
                 "CONFIG_FLASH_ENCRYPTION", "CONFIG_APP_ROLLBACK", "CONFIG_LOG_DEFAULT_LEVEL")


def compare_bootloader(app, boot):
    """I5: the bootloader's sdkconfig.h has the app's value for every bootloader key."""
    bad = []
    keys = sorted(k for k in set(app) | set(boot) if k.startswith(BOOT_PREFIXES))
    if not any(k in boot for k in keys):
        return ["I5 bootloader sdkconfig.h has no bootloader key (wrong file?)"]
    for k in keys:
        if app.get(k) != boot.get(k):
            bad.append("I5 %s: app %s, bootloader %s" % (k, app.get(k), boot.get(k)))
    return bad


LEGACY_DRIVER_ARCHIVE = re.compile(r"(?:^|/|\s)libdriver\.a\(([^)]*)\)", re.MULTILINE)


# I6: key -> required value; None = must not be set.
BLE_SECURITY = {
    "CONFIG_BT_NIMBLE_SECURITY_ENABLE": "1",
    "CONFIG_BT_NIMBLE_SM_SC": "1",
    "CONFIG_BT_NIMBLE_SM_LEGACY": None,
    "CONFIG_BT_NIMBLE_SM_LVL": "3",
    "CONFIG_BT_NIMBLE_SM_SC_ONLY": "1",
    "CONFIG_BT_NIMBLE_NVS_PERSIST": "1",
    "CONFIG_BT_NIMBLE_MAX_BONDS": "3",
    "CONFIG_BT_NIMBLE_MAX_CONNECTIONS": "1",
    "CONFIG_BT_NIMBLE_ROLE_PERIPHERAL": "1",
    "CONFIG_BT_NIMBLE_ROLE_BROADCASTER": "1",
    "CONFIG_BT_NIMBLE_ROLE_CENTRAL": None,
    "CONFIG_BT_NIMBLE_ROLE_OBSERVER": None,
    "CONFIG_BT_BLUEDROID_ENABLED": None,
    # BL1 review: keys that would weaken pairing without the ones above changing: the SC
    # debug key pair, a fixed passkey, and the stack deleting a bond on repeat pairing by
    # itself (ble_link.cpp must get BLE_GAP_EVENT_REPEAT_PAIRING to refuse it outside the window).
    "CONFIG_BT_NIMBLE_SM_SC_DEBUG_KEYS": None,
    "CONFIG_BT_NIMBLE_STATIC_PASSKEY": None,
    "CONFIG_BT_NIMBLE_HANDLE_REPEAT_PAIRING_DELETION": None,
}


def check_ble(cfg):
    """I6: the NimBLE security keys, when NimBLE is built at all."""
    if cfg.get("CONFIG_BT_NIMBLE_ENABLED") != "1":
        return []
    bad = []
    for k, want in BLE_SECURITY.items():
        got = cfg.get(k)
        if got != want:
            bad.append("I6 %s: must be %s, ours %s" % (k, "unset" if want is None else want,
                                                      "unset" if got is None else got))
    return bad


def check_map(map_text):
    """I4: no legacy "driver" component member in the link map, except in its list of
    discarded sections. The archive-member part shows members pulled in by a reference;
    the memory map part also shows members linked whole (review 2026-11-30)."""
    start = map_text.find("Discarded input sections")
    end = map_text.find("Linker script and memory map")
    if start < 0:
        part = map_text
    elif end < start:
        part = map_text[:start]
    else:
        part = map_text[:start] + map_text[end:]
    members = sorted(set(LEGACY_DRIVER_ARCHIVE.findall(part)))
    return ["I4 legacy driver linked: libdriver.a(%s), its startup conflict check can abort the boot" % m
            for m in members]


def parse_image(data):
    if len(data) < 24 + 8 + 256 or data[0] != 0xE9:
        raise ValueError("not an ESP image")
    seg_count = data[1]
    size_freq = data[3]
    chip_id, _min_rev, min_full, max_full = struct.unpack_from("<HBHH", data, 12)
    sizes = {0: "1MB", 1: "2MB", 2: "4MB", 3: "8MB", 4: "16MB", 5: "32MB", 6: "64MB", 7: "128MB"}
    freqs = {0: "40m", 1: "26m", 2: "20m", 0xF: "80m"}
    desc = 24 + 8   # first segment's data: esp_app_desc_t
    magic, = struct.unpack_from("<I", data, desc)
    if magic != 0xABCD5432:
        raise ValueError("no app description")
    # esp_app_desc_t (components/esp_app_format/include/esp_app_desc.h:26-41): magic 0,
    # secure_version 4, reserv1 8, version 16, project_name 48, time 80, date 96,
    # idf_ver 112, app_elf_sha256 144, min/max_efuse_blk_rev_full 176/178, mmu_page_size 180.
    idf_ver = data[desc + 112:desc + 144].split(b"\0")[0].decode("ascii", "replace")
    elf_sha = data[desc + 144:desc + 176]
    min_e, max_e, mmu = struct.unpack_from("<HHB", data, desc + 176)
    return {
        "segments": seg_count,
        "chip_id": chip_id,
        "min_chip_rev_full": min_full,
        "max_chip_rev_full": max_full,
        "min_efuse_blk_rev_full": min_e,
        "max_efuse_blk_rev_full": max_e,
        "mmu_page_size_log2": mmu,
        "flash_size": sizes.get(size_freq >> 4, "?"),
        "flash_freq": freqs.get(size_freq & 0xF, "?"),
        "idf_ver": idf_ver,
        "elf_sha_prefix": elf_sha[:8].hex(),
    }


def check_image(info, size):
    bad = []
    for k, v in EXPECT_HEADER.items():
        if info.get(k) != v:
            bad.append("I2 %s: expected %s, image %s" % (k, v, info.get(k)))
    if info.get("idf_ver", "").lstrip("v") != "5.5.5":
        bad.append("I2 idf_ver: expected 5.5.5, image %s" % info.get("idf_ver"))
    if size >= APP_PARTITION_SIZE:
        bad.append("I2 size %d does not fit app partition 0x%X" % (size, APP_PARTITION_SIZE))
    return bad


def write_reference(src, dst):
    a = load_header(src)
    keys = sorted(k for k in a if k.startswith(PREFIXES))
    with open(dst, "w", encoding="utf-8") as fp:
        fp.write("# smolino contract L T7 reference: values of the Arduino build's\n")
        fp.write("# framework-arduinoespressif32-esp32s3-libs 3.3.12 qio_opi/include/sdkconfig.h\n")
        fp.write("# (IDF v5.5.5 b774170ff46) for the keys compare_image.py checks. Facts only.\n")
        fp.write("# Written by: compare_image.py --write-reference <that sdkconfig.h>\n")
        for k in keys:
            fp.write("%s=%s\n" % (k, a[k]))
    print("[compare_image] wrote %d keys to %s" % (len(keys), dst))
    return 0


def self_test():
    ok = total = 0

    def expect(name, cond):
        nonlocal ok, total
        total += 1
        if cond:
            ok += 1
        else:
            print("[compare_image] self-test FAIL: " + name)

    ref = {"CONFIG_SPIRAM_MODE_OCT": "1", "CONFIG_LITTLEFS_PAGE_SIZE": "256",
           "CONFIG_ESP_MAIN_TASK_STACK_SIZE": "4096"}
    same = dict(ref, CONFIG_ESP_MAIN_TASK_STACK_SIZE="8192", CONFIG_ESP_MAIN_TASK_AFFINITY="0x1",
                CONFIG_ESP_MAIN_TASK_AFFINITY_CPU1="1", CONFIG_PARTITION_TABLE_FILENAME='"x.csv"')
    expect("same config passes (deliberate values)", not compare_sdkconfig(ref, same))
    expect("main task stack back to 4096 fails",
           compare_sdkconfig(ref, dict(same, CONFIG_ESP_MAIN_TASK_STACK_SIZE="4096")))
    expect("main task on core 0 fails",
           compare_sdkconfig(ref, dict({k: v for k, v in same.items() if k != "CONFIG_ESP_MAIN_TASK_AFFINITY_CPU1"},
                                       CONFIG_ESP_MAIN_TASK_AFFINITY="0x0", CONFIG_ESP_MAIN_TASK_AFFINITY_CPU0="1")))
    expect("changed LittleFS page size fails",
           compare_sdkconfig(ref, dict(same, CONFIG_LITTLEFS_PAGE_SIZE="512")))
    expect("missing PSRAM mode fails",
           compare_sdkconfig(ref, {k: v for k, v in same.items() if k != "CONFIG_SPIRAM_MODE_OCT"}))
    expect("extra key in a checked area fails",
           compare_sdkconfig(ref, dict(same, CONFIG_SPIRAM_MEMTEST="1")))

    good = dict(EXPECT_HEADER, idf_ver="5.5.5")
    expect("good header passes", not check_image(good, 600000))
    expect("v5.5.5 accepted", not check_image(dict(good, idf_ver="v5.5.5"), 600000))
    expect("other IDF fails", check_image(dict(good, idf_ver="6.1.0"), 600000))
    expect("MMU 32 KB fails", check_image(dict(good, mmu_page_size_log2=15), 600000))
    expect("8 MB flash fails", check_image(dict(good, flash_size="8MB"), 600000))
    expect("too big fails", check_image(good, APP_PARTITION_SIZE))
    expect("chip revision range fails", check_image(dict(good, max_chip_rev_full=99), 600000))

    hdr = bytearray(24 + 8 + 256)
    hdr[0] = 0xE9
    hdr[1] = 6
    hdr[3] = (4 << 4) | 0xF
    struct.pack_into("<HBHH", hdr, 12, 9, 0, 0, 0xFFFF)
    struct.pack_into("<I", hdr, 32, 0xABCD5432)
    hdr[32 + 112:32 + 117] = b"5.5.5"
    struct.pack_into("<HHB", hdr, 32 + 176, 0, 199, 16)
    info = parse_image(bytes(hdr))
    expect("parser reads a synthetic header", not check_image(info, 1000))

    clean = "Archive member included\n/b/esp-idf/esp_driver_i2c/libesp_driver_i2c.a(i2c_master.c.o)\n" \
            "Discarded input sections\n/b/esp-idf/driver/libdriver.a(i2c.c.o) only discarded\n"
    expect("new I2C driver only passes", not check_map(clean))
    expect("legacy I2C driver linked fails",
           check_map(clean.replace("Archive member included\n",
                                   "Archive member included\n/b/esp-idf/driver/libdriver.a(i2c.c.o)\n")))
    expect("legacy I2S driver linked fails",
           check_map(clean.replace("Archive member included\n",
                                   "Archive member included\n/b/esp-idf/driver/libdriver.a(i2s_legacy.c.o)\n")))
    expect("member linked whole (memory map part) fails",
           check_map(clean + "Linker script and memory map\n .text  0x42000000  0x40 "
                             "/b/esp-idf/driver/libdriver.a(rmt_legacy.c.o)\n"))
    expect("member at the start of a line fails",
           check_map(clean.replace("Archive member included\n", "Archive member included\nlibdriver.a(i2c.c.o)\n")))
    app_cfg = {"CONFIG_BOOTLOADER_LOG_LEVEL": "1", "CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE": "1",
               "CONFIG_ESPTOOLPY_FLASHMODE_QIO": "1", "CONFIG_LOG_DEFAULT_LEVEL": "1",
               "CONFIG_SPIRAM_MODE_OCT": "1"}
    boot_cfg = {k: v for k, v in app_cfg.items() if k != "CONFIG_SPIRAM_MODE_OCT"}
    expect("bootloader on the app's sdkconfig passes", not compare_bootloader(app_cfg, boot_cfg))
    expect("bootloader on defaults fails (log level 3, no rollback, no QIO)",
           compare_bootloader(app_cfg, {"CONFIG_BOOTLOADER_LOG_LEVEL": "3", "CONFIG_LOG_DEFAULT_LEVEL": "3"}))
    expect("bootloader key only in the bootloader fails",
           compare_bootloader(app_cfg, dict(boot_cfg, CONFIG_SECURE_BOOT="1")))
    expect("empty bootloader sdkconfig.h fails", compare_bootloader(app_cfg, {}))
    ble = dict({k: v for k, v in BLE_SECURITY.items() if v is not None}, CONFIG_BT_NIMBLE_ENABLED="1")
    expect("BLE with the approved keys passes", not check_ble(ble))
    expect("no NimBLE passes (no Bluetooth)", not check_ble({"CONFIG_SPIRAM_MODE_OCT": "1"}))
    expect("Just Works allowed (SM_LVL 0) fails", check_ble(dict(ble, CONFIG_BT_NIMBLE_SM_LVL="0")))
    expect("SC only off fails", check_ble(dict(ble, CONFIG_BT_NIMBLE_SM_SC_ONLY="0")))
    expect("legacy pairing on fails", check_ble(dict(ble, CONFIG_BT_NIMBLE_SM_LEGACY="1")))
    expect("missing SM_LVL fails", check_ble({k: v for k, v in ble.items() if k != "CONFIG_BT_NIMBLE_SM_LVL"}))
    expect("bonds not kept fails", check_ble({k: v for k, v in ble.items() if k != "CONFIG_BT_NIMBLE_NVS_PERSIST"}))
    expect("two connections fail", check_ble(dict(ble, CONFIG_BT_NIMBLE_MAX_CONNECTIONS="2")))
    expect("central role fails", check_ble(dict(ble, CONFIG_BT_NIMBLE_ROLE_CENTRAL="1")))
    expect("Bluedroid fails", check_ble(dict(ble, CONFIG_BT_BLUEDROID_ENABLED="1")))
    expect("SC debug keys fail", check_ble(dict(ble, CONFIG_BT_NIMBLE_SM_SC_DEBUG_KEYS="1")))
    expect("static passkey fails", check_ble(dict(ble, CONFIG_BT_NIMBLE_STATIC_PASSKEY="1")))
    expect("stack-side repeat pairing deletion fails",
           check_ble(dict(ble, CONFIG_BT_NIMBLE_HANDLE_REPEAT_PAIRING_DELETION="1")))
    print("[compare_image] self-test: %d of %d cases right" % (ok, total))
    return 0 if ok == total else 1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--env", default="amoled216-m3")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--write-reference", metavar="ARDUINO_SDKCONFIG_H")
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    if args.write_reference:
        return write_reference(args.write_reference, REFERENCE)

    build = os.path.join(".pio", "build", args.env)
    paths = {
        "partitions": os.path.join(build, "partitions.bin"),
        "firmware": os.path.join(build, "firmware.bin"),
        "sdkconfig": os.path.join(build, "config", "sdkconfig.h"),
        "bootloader sdkconfig": os.path.join(build, "bootloader", "config", "sdkconfig.h"),
        "reference": REFERENCE,
    }
    maps = sorted(glob.glob(os.path.join(build, "*.map")))
    missing = [n for n, p in paths.items() if not os.path.isfile(p)] + ([] if maps else ["*.map"])
    if missing:
        print("[compare_image] cannot check %s: missing %s (build first)" % (args.env, ", ".join(missing)))
        return 2
    bad = []
    with open(paths["partitions"], "rb") as fp:
        md5 = hashlib.md5(fp.read()).hexdigest()
    if md5 != PARTITIONS_MD5:
        bad.append("I1 partitions.bin md5 %s, boards have %s" % (md5, PARTITIONS_MD5))
    with open(paths["firmware"], "rb") as fp:
        data = fp.read()
    try:
        info = parse_image(data)
        bad += check_image(info, len(data))
    except ValueError as e:
        bad.append("I2 " + str(e))
        info = {}
    ref = load_reference(paths["reference"])
    app_cfg = load_header(paths["sdkconfig"])
    bad += compare_sdkconfig(ref, app_cfg)
    boot_bad = compare_bootloader(app_cfg, load_header(paths["bootloader sdkconfig"]))
    bad += boot_bad
    boot_keys = len([k for k in app_cfg if k.startswith(BOOT_PREFIXES)])
    bad += check_ble(app_cfg)
    ble_note = "BLE keys as approved (%d)" % len(BLE_SECURITY) if app_cfg.get("CONFIG_BT_NIMBLE_ENABLED") == "1" \
        else "no BLE"
    with open(maps[0], encoding="utf-8", errors="replace") as fp:
        bad += check_map(fp.read())
    if bad:
        for b in bad:
            print("[compare_image] FAIL " + b)
        print("[compare_image] FAIL %s: %d findings" % (args.env, len(bad)))
        return 1
    print("[compare_image] PASS %s: partitions md5 %s..., IDF %s, chip rev %d..%d, MMU 64 KB, "
          "%d bytes, sdkconfig %d reference keys (%d deliberate differences), no legacy driver linked, "
          "bootloader config = app (%d keys), %s"
          % (args.env, md5[:8], info["idf_ver"], info["min_chip_rev_full"], info["max_chip_rev_full"],
             len(data), len(ref), len([k for k in ALLOWED if k in ref]), boot_keys, ble_note))
    return 0


if __name__ == "__main__":
    sys.exit(main())
