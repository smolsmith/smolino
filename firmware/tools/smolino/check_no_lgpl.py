#!/usr/bin/env python3
"""smolino: no LGPL Arduino code in a built firmware (contract L, docs/decisions/0008 T6, Q11).

The sold firmware must not link the Arduino-ESP32 core or its LGPL libraries
(LICENSE_AUDIT.md B1). This reads what the linker actually took:

L1  the link map's "Archive member included" part names no archive of the Arduino
    core or its libraries (libFrameworkArduino, libWire, libSPI, libFS, libLittleFS,
    libPreferences, libESP_I2S, the GFX library, libTFT_eSPI) and no file under the
    framework-arduinoespressif32 package;
L2  the ELF has no symbol of the Arduino classes (Print::, Stream::, String::,
    TwoWire, SPIClass, fs::, HWCDC, I2SClass, HardwareSerial) nor initArduino;
L3  the same map part names no Wi-Fi or radio test archive (contract L stage C,
    docs/decisions/0008 §7; changed by contract BL1, docs/decisions/0009): the product
    uses Bluetooth LE only. The five archives the NimBLE build links (BT_ALLOWED below,
    from the amoled216-ble-dev link map, 2026-12-02) are allowed; their notices go into
    LICENSE_AUDIT.md in stage BL5. Any other radio archive (Wi-Fi, the BT test mode,
    the RF test libraries) still fails.
L4  with --no-bt (contract F1, docs/decisions/0012: the free amoled216-m3 has no
    Bluetooth), the BT_ALLOWED archives fail too. The paid amoled216-m3-pro runs without it.

smolino's own stand-ins keep some Arduino-style names on purpose and are not
matched: the canvas classes TFT_eSPI / TFT_eSprite (lib/smolino_hal/src/canvas.h,
needed by the unchanged upstream buddy files) and the Preferences shim
(src/smolino_apps/shim_idf/Preferences.h, for upstream src/stats.h).

Usage (from firmware/, after `pio run -e <env>`):
    python3 -I tools/smolino/check_no_lgpl.py [--env amoled216-m3]
    python3 -I tools/smolino/check_no_lgpl.py --self-test
Exit 0 = PASS, 1 = FAIL, 2 = cannot check (missing build output or nm).
"""
import argparse
import glob
import os
import re
import subprocess
import sys

ARCHIVES = (
    "libFrameworkArduino.a",
    "libWire.a",
    "libSPI.a",
    "libFS.a",
    "libLittleFS.a",
    "libPreferences.a",
    "libESP_I2S.a",
    "libGFX Library for Arduino.a",
    "libTFT_eSPI.a",
)
PACKAGE = "framework-arduinoespressif32"

# L3: the ESP-IDF v5.5.5 component archives esp_wifi, wpa_supplicant and bt, and the
# esp32s3 blobs in framework-espidf components/esp_wifi/lib/esp32s3 (core, espnow, mesh,
# net80211, pp, smartconfig, wapi), bt/controller/lib_esp32c3_family/esp32s3 (btdm_app,
# btdm_app_flash, btbb, bttestmode), esp_phy/lib/esp32s3 (phy, rfate, rftest) and
# esp_coex/lib/esp32s3 (coexist) [ls, 2026-11-30]. A name counts only as a whole
# archive file name (libesp_phy.a, the Apache source part of esp_phy, is not libphy.a).
# Contract BL1: the Bluetooth LE ones the product links (BT_ALLOWED) left this list.
RADIO = (
    "libesp_wifi.a",
    "libwpa_supplicant.a",
    "libcore.a",
    "libespnow.a",
    "libmesh.a",
    "libnet80211.a",
    "libpp.a",
    "libsmartconfig.a",
    "libwapi.a",
    "libbtdm_app_flash.a",
    "libbttestmode.a",
    "librfate.a",
    "librftest.a",
)
# Contract BL1: the NimBLE host (libbt, an ESP-IDF component), the BLE controller and
# baseband blobs, the PHY blob and the coexistence blob. Counted as found only for the
# summary line; never a finding.
BT_ALLOWED = (
    "libbt.a",
    "libbtdm_app.a",
    "libbtbb.a",
    "libphy.a",
    "libcoexist.a",
)
_RADIO_RES = [(a, re.compile(r"(?<![A-Za-z0-9_.+-])" + re.escape(a) + r"\(")) for a in RADIO]
_BT_RES = [(a, re.compile(r"(?<![A-Za-z0-9_.+-])" + re.escape(a) + r"\(")) for a in BT_ALLOWED]

# Demangled names. A name counts when it is not glued to a longer identifier on the
# left (so "esp_vfs::" or "MyString::" do not match "fs::" or "String::").
SYMBOLS = (
    "Print::",
    "Stream::",
    "String::",
    "TwoWire",
    "SPIClass",
    "fs::",
    "HWCDC",
    "I2SClass",
    "HardwareSerial",
    "initArduino",
)
_SYM_RES = [(s, re.compile(r"(?<![A-Za-z0-9_])" + re.escape(s))) for s in SYMBOLS]


def archive_part(map_text):
    """The map's first part: archive members the linker pulled in, and why."""
    end = map_text.find("Discarded input sections")
    return map_text if end < 0 else map_text[:end]


def check(map_text, nm_text, no_bt=False):
    """Returns a list of findings (empty = PASS). no_bt: L4, the BT_ALLOWED archives fail too."""
    found = []
    part = archive_part(map_text)
    for line in part.splitlines():
        for a in ARCHIVES:
            if a in line:
                found.append("L1 archive %s: %s" % (a, line.strip()[:160]))
        if PACKAGE in line:
            found.append("L1 package %s: %s" % (PACKAGE, line.strip()[:160]))
        for a, rx in _RADIO_RES:
            if rx.search(line):
                found.append("L3 radio archive %s: %s" % (a, line.strip()[:160]))
        if no_bt:
            for a, rx in _BT_RES:
                if rx.search(line):
                    found.append("L4 Bluetooth archive in a build without Bluetooth %s: %s" % (a, line.strip()[:160]))
    for line in nm_text.splitlines():
        for name, rx in _SYM_RES:
            if rx.search(line):
                found.append("L2 symbol %s: %s" % (name, line.strip()[:160]))
    return found


def find_nm():
    pats = [
        os.path.expanduser("~/.platformio/packages/toolchain-xtensa-esp-elf@14.2.0+20260121/bin/xtensa-esp32s3-elf-nm"),
        os.path.expanduser("~/.platformio/packages/toolchain-xtensa-esp-elf*/bin/xtensa-esp32s3-elf-nm"),
    ]
    for p in pats:
        hits = sorted(glob.glob(p))
        if hits:
            return hits[0]
    return None


def self_test():
    clean_map = "Archive member included to satisfy reference by file (symbol)\n\n" \
                "/x/libesp_system.a(foo.o)\n    bar.o (esp_x)\nDiscarded input sections\n" \
                "/x/libWire.a(Wire.cpp.o) discarded part is not counted\n"
    clean_nm = "4200 T TFT_eSprite::fillSprite(unsigned int)\n4201 T Preferences::begin(char const*, bool)\n" \
               "4202 T esp_vfs::open\n4203 T MyString::x\n4204 T hal_serial::print(char const*)\n"
    cases = [
        ("clean build passes", clean_map, clean_nm, False),
        ("Wire archive", clean_map.replace("libesp_system.a", "libWire.a"), clean_nm, True),
        ("core archive", clean_map.replace("libesp_system.a", "libFrameworkArduino.a"), clean_nm, True),
        ("GFX archive", clean_map.replace("libesp_system.a", "libGFX Library for Arduino.a"), clean_nm, True),
        ("TFT_eSPI archive", clean_map.replace("libesp_system.a", "libTFT_eSPI.a"), clean_nm, True),
        ("Arduino package path", clean_map.replace("/x/", "/p/framework-arduinoespressif32/libs/"), clean_nm, True),
        ("Print symbol", clean_map, clean_nm + "4300 T Print::write(char const*)\n", True),
        ("String symbol", clean_map, clean_nm + "4300 T String::String(char const*)\n", True),
        ("TwoWire symbol", clean_map, clean_nm + "4300 T TwoWire::begin()\n", True),
        ("SPIClass symbol", clean_map, clean_nm + "4300 B SPIClass SPI\n", True),
        ("fs symbol", clean_map, clean_nm + "4300 T fs::FS::open(char const*)\n", True),
        ("HWCDC symbol", clean_map, clean_nm + "4300 T HWCDC::begin(unsigned long)\n", True),
        ("I2SClass symbol", clean_map, clean_nm + "4300 T I2SClass::begin()\n", True),
        ("initArduino symbol", clean_map, clean_nm + "4300 T initArduino\n", True),
        ("Wi-Fi blob", clean_map.replace("libesp_system.a", "libnet80211.a"), clean_nm, True),
        ("Wi-Fi pp blob", clean_map.replace("libesp_system.a", "libpp.a"), clean_nm, True),
        ("wpa_supplicant", clean_map.replace("libesp_system.a", "libwpa_supplicant.a"), clean_nm, True),
        ("BT test mode blob", clean_map.replace("libesp_system.a", "libbttestmode.a"), clean_nm, True),
        ("RF test blob", clean_map.replace("libesp_system.a", "librftest.a"), clean_nm, True),
        ("BLE controller blob allowed (BL1)", clean_map.replace("libesp_system.a", "libbtdm_app.a"), clean_nm, False),
        ("NimBLE host allowed (BL1)", clean_map.replace("libesp_system.a", "libbt.a"), clean_nm, False),
        ("PHY blob allowed (BL1)", clean_map.replace("libesp_system.a", "libphy.a"), clean_nm, False),
        ("baseband blob allowed (BL1)", clean_map.replace("libesp_system.a", "libbtbb.a"), clean_nm, False),
        ("coex blob allowed (BL1)", clean_map.replace("libesp_system.a", "libcoexist.a"), clean_nm, False),
        ("libbt.a is not libbtdm_app_flash.a", clean_map.replace("libesp_system.a", "libbtdm_app_flash.a"), clean_nm, True),
        ("esp_wifi component", clean_map.replace("libesp_system.a", "libesp_wifi.a"), clean_nm, True),
        ("esp_phy source part is fine", clean_map.replace("libesp_system.a", "libesp_phy.a"), clean_nm, False),
        ("app_update is not pp", clean_map.replace("libesp_system.a", "libapp_update.a"), clean_nm, False),
        ("radio only in discarded part", clean_map.replace("libWire.a(Wire.cpp.o)", "libpp.a(pp.o)"), clean_nm, False),
        # Contract F1 (docs/decisions/0012): L4 for the free build (--no-bt).
        ("no-bt: clean build passes", clean_map, clean_nm, False, True),
        ("no-bt: NimBLE host fails", clean_map.replace("libesp_system.a", "libbt.a"), clean_nm, True, True),
        ("no-bt: BLE controller fails", clean_map.replace("libesp_system.a", "libbtdm_app.a"), clean_nm, True, True),
        ("no-bt: PHY blob fails", clean_map.replace("libesp_system.a", "libphy.a"), clean_nm, True, True),
        ("no-bt: only in discarded part passes", clean_map.replace("libWire.a(Wire.cpp.o)", "libbt.a(x.o)"), clean_nm, False, True),
    ]
    ok = 0
    for name, m, n, want, *rest in cases:
        got = bool(check(m, n, no_bt=bool(rest and rest[0])))
        if got == want:
            ok += 1
        else:
            print("[check_no_lgpl] self-test FAIL: %s (findings %s, expected %s)" % (name, got, want))
    print("[check_no_lgpl] self-test: %d of %d cases right" % (ok, len(cases)))
    return 0 if ok == len(cases) else 1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--env", default="amoled216-m3")
    ap.add_argument("--nm", default=None)
    ap.add_argument("--no-bt", action="store_true", help="L4: the build must link no Bluetooth archive (contract F1)")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()
    if args.self_test:
        return self_test()

    build = os.path.join(".pio", "build", args.env)
    elf = os.path.join(build, "firmware.elf")
    maps = sorted(glob.glob(os.path.join(build, "*.map")))
    if not os.path.isfile(elf) or not maps:
        print("[check_no_lgpl] cannot check %s: firmware.elf or *.map missing (build first)" % args.env)
        return 2
    nm = args.nm or find_nm()
    if not nm:
        print("[check_no_lgpl] cannot check: xtensa nm not found")
        return 2
    with open(maps[0], encoding="utf-8", errors="replace") as fp:
        map_text = fp.read()
    nm_text = subprocess.run([nm, "-C", elf], capture_output=True, text=True, check=True).stdout
    found = check(map_text, nm_text, no_bt=args.no_bt)
    if found:
        for f in found[:40]:
            print("[check_no_lgpl] FAIL " + f)
        print("[check_no_lgpl] FAIL %s: %d findings (L1 archives/package, L2 symbols, L3 Wi-Fi/radio test, L4 Bluetooth with --no-bt)" % (args.env, len(found)))
        return 1
    part = archive_part(map_text)
    bt = [a for a, rx in _BT_RES if rx.search(part)]
    print("[check_no_lgpl] PASS %s: no Arduino core/library, Wi-Fi or radio test archive in %s, no Arduino class symbol "
          "in firmware.elf; BLE archives (%s): %s" % (args.env, os.path.basename(maps[0]),
                                                     "none allowed, L4" if args.no_bt else "allowed, BL1", " ".join(bt) or "none"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
