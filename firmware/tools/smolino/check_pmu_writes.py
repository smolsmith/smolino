#!/usr/bin/env python3
"""smolino PMU write-path static checks (docs/m1-bringup-plan.md §9.6, §9.7).

Runs before every build as a PlatformIO pre extra_script, and standalone:
    python3 tools/smolino/check_pmu_writes.py      (from firmware/)

S1  PmuBus::write is called only inside PmuCore::write (pmu_core.cpp), once.
S2  No XPowersLib use in smolino code or platformio.ini.
S3  Every byte smolino sends on the I2C bus goes through hal_i2c.cpp transfer()
    (contract L, 2026-11-29, user-approved; before that: Wire.write( exactly
    twice, hal_power.cpp i2cTransfer() and hal_audio.cpp codecTransfer()):
    a. no Arduino Wire call in smolino code;
    b. the ESP-IDF data calls (i2c_master_transmit / transmit_receive / receive
       / ...) appear only inside transfer(), three times; transfer() takes a
       Device, not an address; i2c_master_bus_add_device only in addDevice(),
       i2c_master_probe only in scan(); no other ESP-IDF I2C driver call
       anywhere (the vendored codec driver included);
    c. hal_i2c::transfer( is called only inside hal_power.cpp i2cTransfer()
       (once), hal_audio.cpp codecTransfer() (once) and sensor_glue.cpp
       busCall().
S4  The codec path cannot reach the PMU:
    a. hal_audio.cpp defines kCodecAddress exactly once, as 0x18;
    b. codecTransfer() takes no address, and hal_audio.cpp makes exactly one
       Device, with addDevice(kCodecAddress);
    c. hal_audio.cpp names neither 0x34 nor pmu_core's kI2cAddress, and does
       not include pmu_core.h or hal_power.h.
S5  Devices: addDevice( is called only by hal_power.cpp (kI2cAddress, the PMU),
    hal_audio.cpp (kCodecAddress), hal_touch.cpp (kTouchAddress = 0x5A) and
    hal_imu.cpp (smolino_board.h kImuAddr = 0x6B), once each; hal_touch.cpp,
    hal_imu.cpp, sensor_glue.cpp and hal_i2c.cpp never name the PMU; and
    sensor_glue.cpp busCall() begins by refusing an address that is not its
    Device's own. No pass-through (review 2026-11-29): busCall( and the
    sensor_glue.h include only in hal_touch.cpp / hal_imu.cpp; pmuDevice()
    only inside i2cTransfer() and codecDevice() only inside codecTransfer(),
    once each; no `using` for hal_i2c, no unqualified transfer( call (in
    hal_i2c.cpp only its definition) and no hal_i2c::transfer or Device getter
    named without a call. hal_power.cpp i2cTransfer() is called only from
    I2cBus::read and I2cBus::write, once each, and ::write checks
    findWriteRule first. No TwoWire, Wire.h, beginTransmission( or
    requestFrom( anywhere in smolino code (review 2026-11-29, second pass).

Comments and string literals are stripped before matching. Only smolino code
is scanned (lib/smolino_*, src/smolino_apps, test/); upstream files and
third-party libraries are not.

Self-test: `python3 tools/smolino/check_pmu_writes.py --self-test` copies the
scanned sources to a temporary folder, breaks them in the ways S3-S5 must
catch, and fails unless every one is caught.
"""
import os
import re
import sys

SCAN_DIRS = ["lib/smolino_hal", "lib/smolino_pmu_core", "src/smolino_apps", "test"]
EXTS = (".c", ".cc", ".cpp", ".h", ".hpp")


def strip_code(text):
    """Remove // and /* */ comments and string/char literals, keep newlines."""
    out, i, n = [], 0, len(text)
    while i < n:
        c = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if c == "/" and nxt == "/":
            while i < n and text[i] != "\n":
                i += 1
        elif c == "/" and nxt == "*":
            j = text.find("*/", i + 2)
            j = n if j < 0 else j + 2
            out.append("\n" * text.count("\n", i, j))
            i = j
        elif c in "\"'":
            q = c
            i += 1
            while i < n and text[i] != q:
                i += 2 if text[i] == "\\" else 1
            i += 1
            out.append(q + q)
        else:
            out.append(c)
            i += 1
    return "".join(out)


def function_body(code, signature_regex):
    """Return (start, end) of the brace body of the first matching function."""
    m = re.search(signature_regex, code)
    if not m:
        return None
    i = code.find("{", m.end())
    if i < 0:
        return None
    depth = 0
    for j in range(i, len(code)):
        if code[j] == "{":
            depth += 1
        elif code[j] == "}":
            depth -= 1
            if depth == 0:
                return (i, j)
    return None


def smolino_sources(root, strip=True):
    for d in SCAN_DIRS:
        base = os.path.join(root, d)
        for dirpath, _, files in os.walk(base):
            for f in files:
                if f.endswith(EXTS):
                    p = os.path.join(dirpath, f)
                    with open(p, encoding="utf-8") as fh:
                        text = fh.read()
                    yield os.path.relpath(p, root), strip_code(text) if strip else text


def run_checks(root):
    errors, notes = [], []
    srcs = dict(smolino_sources(root))
    raw = dict(smolino_sources(root, strip=False))

    # ---- S1: PmuBus::write only inside PmuCore::write
    bus_write = re.compile(r"\bbus_\s*(?:\.|->)\s*write\s*\(")
    hits = [(p, m.start()) for p, c in srcs.items() for m in bus_write.finditer(c)]
    core = "lib/smolino_pmu_core/src/pmu_core.cpp"
    body = function_body(srcs.get(core, ""), r"\bbool\s+PmuCore::write\s*\(")
    inside = [h for h in hits if h[0] == core and body and body[0] < h[1] < body[1]]
    if len(hits) == 1 and len(inside) == 1:
        notes.append("S1 ok: PmuBus write call only in PmuCore::write (1)")
    else:
        errors.append("S1 FAIL: PmuBus write calls=%d, inside PmuCore::write=%d, at %s"
                      % (len(hits), len(inside), sorted({h[0] for h in hits})))

    # ---- S2: no XPowersLib
    xp = re.compile(r"XPowers|XPOWERS_")
    xp_hits = [p for p, c in srcs.items() if xp.search(c)]
    ini = os.path.join(root, "platformio.ini")
    if os.path.exists(ini):
        with open(ini, encoding="utf-8") as fh:
            ini_code = "\n".join(l.split(";")[0] for l in fh.read().splitlines())
        if xp.search(ini_code):
            xp_hits.append("platformio.ini")
    if xp_hits:
        errors.append("S2 FAIL: XPowers use in %s" % xp_hits)
    else:
        notes.append("S2 ok: no XPowersLib use")

    # ---- S3: every bus byte goes through hal_i2c::transfer() (contract L, 2026-11-29)
    s3 = []
    hi = "lib/smolino_hal/src/hal_i2c.cpp"
    hp = "lib/smolino_hal/src/hal_power.cpp"
    ha = "lib/smolino_hal/src/hal_audio.cpp"
    hg = "lib/smolino_hal/src/sensor_glue.cpp"
    code = {p: c for p, c in srcs.items() if not p.startswith("test")}
    wire = re.compile(r"\b[Ww]ire1?\s*(?:\.|->)\s*\w+\s*\(")
    wire_hits = sorted({p for p, c in code.items() if wire.search(c)})
    if wire_hits:
        s3.append("Arduino Wire call in %s" % wire_hits)
    i2c_code = code.get(hi, "")
    data_call = re.compile(r"\bi2c_master_(?:transmit_receive|transmit|receive|multi_buffer_transmit|execute_defined_operations)\s*\(")
    tbody = function_body(i2c_code, r"\bbool\s+transfer\s*\(\s*Device\s*\*")
    d_hits = [(p, m.start()) for p, c in code.items() for m in data_call.finditer(c)]
    d_inside = [h for h in d_hits if h[0] == hi and tbody and tbody[0] < h[1] < tbody[1]]
    if len(d_hits) != 3 or len(d_inside) != 3:
        s3.append("i2c_master data calls=%d, inside hal_i2c.cpp transfer()=%d (want 3 and 3), at %s"
                  % (len(d_hits), len(d_inside), sorted({h[0] for h in d_hits})))
    sig = re.search(r"\bbool\s+transfer\s*\(([^)]*)\)", i2c_code)
    want_t = "Device* dev, const uint8_t* tx, size_t txLen, uint8_t* rx, size_t rxLen"
    if not sig or " ".join(sig.group(1).split()) != want_t:
        s3.append("hal_i2c.cpp transfer parameters = (%s) (want (%s))" % (sig.group(1) if sig else "?", want_t))
    for fn, sigre in (("i2c_master_bus_add_device", r"\bDevice\s*\*\s*addDevice\s*\("),
                      ("i2c_master_probe", r"\bint\s+scan\s*\(")):
        body = function_body(i2c_code, sigre)
        hits = [(p, m.start()) for p, c in code.items() for m in re.finditer(r"\b%s\s*\(" % fn, c)]
        inside = [h for h in hits if h[0] == hi and body and body[0] < h[1] < body[1]]
        if len(hits) != 1 or len(inside) != 1:
            s3.append("%s calls=%d, inside its hal_i2c.cpp function=%d (want 1 and 1)" % (fn, len(hits), len(inside)))
    known = re.compile(r"\bi2c_(?:master_(?:transmit_receive|transmit|receive|probe|bus_add_device)|new_master_bus)\s*\(")
    other = re.compile(r"\b(i2c_master_\w+|i2c_cmd_\w+|i2c_new_master_bus|i2cWrite\w*|i2cRead\w*)\s*\(")
    stray = sorted({p for p, c in code.items() for m in other.finditer(c)
                    if p != hi or not known.match(c, m.start())})
    if stray:
        s3.append("other ESP-IDF I2C driver call in %s" % stray)
    xfer = re.compile(r"\bhal_i2c::transfer\s*\(")
    x_hits = [(p, m.start()) for p, c in code.items() for m in xfer.finditer(c)]
    pbody = function_body(code.get(hp, ""), r"\bbool\s+i2cTransfer\s*\(")
    abody = function_body(code.get(ha, ""), r"\bbool\s+codecTransfer\s*\(")
    gbody = function_body(code.get(hg, ""), r"\bbool\s+busCall\s*\(")
    def within(h, path, body):
        return h[0] == path and body and body[0] < h[1] < body[1]
    x_power = [h for h in x_hits if within(h, hp, pbody)]
    x_audio = [h for h in x_hits if within(h, ha, abody)]
    x_glue = [h for h in x_hits if within(h, hg, gbody)]
    if len(x_power) != 1 or len(x_audio) != 1 or not x_glue or len(x_hits) != 2 + len(x_glue):
        s3.append("hal_i2c::transfer calls=%d: in hal_power.cpp i2cTransfer=%d (want 1), hal_audio.cpp "
                  "codecTransfer=%d (want 1), sensor_glue.cpp busCall=%d (want >=1), none elsewhere; at %s"
                  % (len(x_hits), len(x_power), len(x_audio), len(x_glue), sorted({h[0] for h in x_hits})))
    if s3:
        errors.extend("S3 FAIL " + e for e in s3)
    else:
        notes.append("S3 ok: bus bytes only through hal_i2c.cpp transfer() (3 driver calls), called only from "
                     "hal_power.cpp i2cTransfer, hal_audio.cpp codecTransfer, sensor_glue.cpp busCall")

    # ---- S4: the codec path cannot reach the PMU
    s4 = []
    audio = srcs.get(ha, "")
    addr_defs = re.findall(r"\bkCodecAddress\s*=\s*([^;]+);", audio)
    if [a.strip() for a in addr_defs] != ["0x18"]:
        s4.append("a: kCodecAddress definitions in hal_audio.cpp = %s (want exactly one, 0x18)" % addr_defs)
    sig = re.search(r"\bbool\s+codecTransfer\s*\(([^)]*)\)", audio)
    want_sig = "const uint8_t* tx, size_t txLen, uint8_t* rx, size_t rxLen"
    if not sig or " ".join(sig.group(1).split()) != want_sig:
        s4.append("b: codecTransfer parameters = (%s) (want (%s))" % (sig.group(1) if sig else "?", want_sig))
    adds = re.findall(r"\bhal_i2c::addDevice\s*\(\s*([^)]*)\)", audio)
    if [a.strip() for a in adds] != ["kCodecAddress"]:
        s4.append("b: addDevice calls in hal_audio.cpp = %s (want exactly one, kCodecAddress)" % adds)
    for word in (r"0[xX]34\b", r"\bkI2cAddress\b", r"\bpmu_core\b", r"\bhal_power\b"):
        if re.search(word, audio):
            s4.append("c: hal_audio.cpp code mentions %s" % word)
    # strip_code() empties string literals, include paths among them: the raw text is read for those.
    for inc in re.findall(r'#\s*include\s*["<]([^">]+)[">]', raw.get(ha, "")):
        if re.search(r"pmu_core|hal_power", inc):
            s4.append("c: hal_audio.cpp includes %s" % inc)
    if s4:
        errors.extend("S4 FAIL " + e for e in s4)
    else:
        notes.append("S4 ok: codec I2C path is fixed to 0x18 and cannot name the PMU (a-c)")

    # ---- S5: one Device per driver, each for its own fixed address; only hal_power.cpp has the PMU's
    s5 = []
    ht = "lib/smolino_hal/src/hal_touch.cpp"
    hm = "lib/smolino_hal/src/hal_imu.cpp"
    want_adds = {hp: "kI2cAddress", ha: "kCodecAddress", ht: "kTouchAddress", hm: "B::kImuAddr"}
    add_call = re.compile(r"\b(?:hal_i2c::)?addDevice\s*\(\s*([^)]*)\)")
    for p, c in code.items():
        found = [a.strip() for a in add_call.findall(c)]
        if p in (hi, "lib/smolino_hal/src/hal_i2c.h"):
            found = found[1:] if found[:1] == ["uint8_t address"] else found   # the declaration / definition
        want = [want_adds[p]] if p in want_adds else []
        if found != want:
            s5.append("addDevice in %s = %s (want %s)" % (p, found, want))
    if re.findall(r"\bkTouchAddress\s*=(?!=)\s*([^;]+);", code.get(ht, "")) != ["0x5A"]:
        s5.append("hal_touch.cpp kTouchAddress is not defined once as 0x5A")
    board = srcs.get("lib/smolino_hal/src/smolino_board.h", "")
    if re.findall(r"\bkImuAddr\s*=(?!=)\s*([^;]+);", board) != ["0x6B"]:
        s5.append("smolino_board.h kImuAddr is not defined once as 0x6B")
    for p in (ht, hm, hg, hi):
        for word in (r"0[xX]34\b", r"\bkI2cAddress\b", r"\bpmu_core\b", r"\bhal_power\b"):
            if re.search(word, code.get(p, "")):
                s5.append("%s code mentions %s" % (p, word))
        for inc in re.findall(r'#\s*include\s*["<]([^">]+)[">]', raw.get(p, "")):
            if re.search(r"pmu_core|hal_power", inc):
                s5.append("%s includes %s" % (p, inc))
    if not gbody or not re.search(r"if\s*\(\s*!\s*dev\s*\|\|\s*addr\s*!=\s*ownAddress\s*\)\s*return\s+false\s*;",
                                  code.get(hg, "")[gbody[0]:gbody[1]][:200]):
        s5.append("sensor_glue.cpp busCall() does not begin by refusing a foreign address")
    # The pass-through paths (review 2026-11-29 warning 1): busCall only for the two sensors,
    # each driver's Device getter only inside its one transfer function, no other way to
    # name transfer() (a using-declaration, an unqualified call, a function pointer).
    users = {ht, hm}
    for p, c in code.items():
        if p in (hg, "lib/smolino_hal/src/sensor_glue.h"):
            continue
        if re.search(r"\bbusCall\s*\(", c) and p not in users:
            s5.append("busCall( outside hal_touch.cpp / hal_imu.cpp: %s" % p)
        for inc in re.findall(r'#\s*include\s*["<]([^">]+)[">]', raw.get(p, "")):
            if inc.endswith("sensor_glue.h") and p not in users:
                s5.append("%s includes sensor_glue.h" % p)
        if re.search(r"\busing\s+(?:namespace\s+hal_i2c\b|hal_i2c\s*::)", c):
            s5.append("%s has a using-declaration for hal_i2c" % p)
        if re.search(r"\bhal_i2c::transfer\b(?!\s*\()", c):
            s5.append("%s names hal_i2c::transfer without calling it (a pointer?)" % p)
        unq = re.findall(r"(?<!::)(?<![\w.>])transfer\s*\(", c)
        if p in (hi, "lib/smolino_hal/src/hal_i2c.h"):
            if len(unq) != 1:   # the definition / the declaration, nothing else (review 2 warning 1 (3))
                s5.append("%s has %d unqualified transfer( (want 1, its own definition)" % (p, len(unq)))
        elif unq:
            s5.append("%s calls an unqualified transfer(" % p)
        # Arduino Wire under another name (review 2 warning 1 (2)): no TwoWire, no Wire.h,
        # no beginTransmission / requestFrom anywhere in smolino code.
        if re.search(r"\bTwoWire\b|\bbeginTransmission\s*\(|\brequestFrom\s*\(", c):
            s5.append("%s uses TwoWire / beginTransmission / requestFrom" % p)
        for inc in re.findall(r'#\s*include\s*["<]([^">]+)[">]', raw.get(p, "")):
            if inc == "Wire.h":
                s5.append("%s includes Wire.h" % p)
    # The PMU transfer only from I2cBus::read / ::write, once each (review 2 warning 1 (1)):
    # every PMU write therefore passes findWriteRule and, above it, PmuCore::write.
    pc = code.get(hp, "")
    calls = [m.start() for m in re.finditer(r"\bi2cTransfer\s*\(", pc)]
    defs = [m.start() for m in re.finditer(r"\bbool\s+i2cTransfer\s*\(", pc)]
    calls = [u for u in calls if not any(d <= u < d + 20 for d in defs)]
    rbody = function_body(pc, r"\bbool\s+read\s*\(\s*uint8_t\s+r\s*,")
    wbody = function_body(pc, r"\bbool\s+write\s*\(\s*uint8_t\s+r\s*,")
    in_r = [u for u in calls if rbody and rbody[0] < u < rbody[1]]
    in_w = [u for u in calls if wbody and wbody[0] < u < wbody[1]]
    w_text = pc[wbody[0]:wbody[1]] if wbody else ""
    if len(defs) != 1 or len(calls) != 2 or len(in_r) != 1 or len(in_w) != 1:
        s5.append("hal_power.cpp i2cTransfer(): defined %d, called %d, in I2cBus::read %d, in ::write %d (want 1, 2, 1, 1)"
                  % (len(defs), len(calls), len(in_r), len(in_w)))
    if not re.search(r"if\s*\(\s*!\s*findWriteRule\s*\(\s*r\s*\)\s*\)\s*return\s+false\s*;", w_text):
        s5.append("hal_power.cpp I2cBus::write does not check findWriteRule before sending")
    if re.search(r"\bi2cTransfer\b(?!\s*\()", pc):
        s5.append("hal_power.cpp names i2cTransfer without calling it (a pointer?)")
    for path, getter, body, fn in ((hp, "pmuDevice", pbody, "i2cTransfer"), (ha, "codecDevice", abody, "codecTransfer")):
        c = code.get(path, "")
        uses = [m.start() for m in re.finditer(r"\b%s\s*\(\s*\)" % getter, c)]
        defs = [m.start() for m in re.finditer(r"\bhal_i2c::Device\s*\*\s*%s\s*\(\s*\)\s*\{" % getter, c)]
        calls = [u for u in uses if not any(d <= u < d + 60 for d in defs)]
        inside = [u for u in calls if body and body[0] < u < body[1]]
        if len(defs) != 1 or len(calls) != 1 or len(inside) != 1:
            s5.append("%s: %s() defined %d, used %d, inside %s() %d (want 1, 1, 1)"
                      % (path, getter, len(defs), len(calls), fn, len(inside)))
        if re.search(r"\b%s\b(?!\s*\()" % getter, c):
            s5.append("%s: %s named without a call (a pointer?)" % (path, getter))
    if s5:
        errors.extend("S5 FAIL " + e for e in s5)
    else:
        notes.append("S5 ok: Devices only for 0x34 (hal_power), 0x18 (hal_audio), 0x5A (hal_touch), 0x6B (hal_imu); "
                     "sensor callbacks refuse other addresses")
    return errors, notes


# Each entry breaks one rule in a copy of the sources: (name, file, old text, new text).
# The self-test fails unless run_checks() reports an error for every one of them.
SELF_TEST_BREAKS = [
    ("S3 Wire comes back", "lib/smolino_hal/src/hal_audio.cpp",
     "void ampOn(bool on) {", "void ampOn(bool on) { Wire.write(0);"),
    ("S3 a data call outside transfer()", "lib/smolino_hal/src/hal_i2c.cpp",
     "  if (!g_bus) return 0;", "  if (!g_bus) return 0;\n  i2c_master_transmit(nullptr, nullptr, 0, 0);"),
    ("S3 IDF driver call in the codec driver", "lib/smolino_hal/src/es8311/es8311.c",
     "return smolino_codec_write_reg(reg_addr, data) ? ESP_OK : ESP_FAIL;",
     "return i2c_master_write_to_device(0, 0x34, &data, 1, 1000);"),
    ("S3 transfer() takes an address", "lib/smolino_hal/src/hal_i2c.cpp",
     "bool transfer(Device* dev, const uint8_t* tx,", "bool transfer(Device* dev, uint8_t addr, const uint8_t* tx,"),
    ("S3 transfer called from app code", "src/smolino_apps/status_cmds.cpp",
     "void printHelp() {", "void printHelp() { hal_i2c::transfer(nullptr, nullptr, 0, nullptr, 0);"),
    ("S3 second PMU transfer outside i2cTransfer", "lib/smolino_hal/src/hal_power.cpp",
     "void logLine(const char* line) {", "void logLine(const char* line) { hal_i2c::transfer(pmuDevice(), nullptr, 0, nullptr, 0);"),
    ("S4a codec address is the PMU's", "lib/smolino_hal/src/hal_audio.cpp",
     "constexpr uint8_t kCodecAddress = 0x18;", "constexpr uint8_t kCodecAddress = 0x34;"),
    ("S4b address passed in", "lib/smolino_hal/src/hal_audio.cpp",
     "bool codecTransfer(const uint8_t* tx, size_t txLen, uint8_t* rx, size_t rxLen) {",
     "bool codecTransfer(uint8_t addr, const uint8_t* tx, size_t txLen, uint8_t* rx, size_t rxLen) {"),
    ("S4b literal address for the codec Device", "lib/smolino_hal/src/hal_audio.cpp",
     "hal_i2c::addDevice(kCodecAddress)", "hal_i2c::addDevice(0x18)"),
    ("S4c PMU address named", "lib/smolino_hal/src/hal_audio.cpp",
     "constexpr uint8_t kCodecMaxWriteReg = 0x45;", "constexpr uint8_t kCodecMaxWriteReg = 0x45; constexpr uint8_t kOther = 0x34;"),
    ("S4c pmu_core included", "lib/smolino_hal/src/hal_audio.cpp",
     '#include "smolino_board.h"', '#include "smolino_board.h"\n#include "pmu_core.h"'),
    ("S5 Device made in app code", "src/smolino_apps/status_cmds.cpp",
     "void printHelp() {", "void printHelp() { hal_i2c::addDevice(0x34);"),
    ("S5 touch address is the PMU's", "lib/smolino_hal/src/hal_touch.cpp",
     "constexpr uint8_t kTouchAddress = 0x5A;", "constexpr uint8_t kTouchAddress = 0x34;"),
    ("S5 IMU Device for another address", "lib/smolino_hal/src/hal_imu.cpp",
     "hal_i2c::addDevice(B::kImuAddr)", "hal_i2c::addDevice(0x34)"),
    ("S5 sensor glue stops refusing foreign addresses", "lib/smolino_hal/src/sensor_glue.cpp",
     "if (!dev || addr != ownAddress) return false;", "if (!dev) return false;"),
    ("S5 busCall from the PMU driver", "lib/smolino_hal/src/hal_power.cpp",
     "void logLine(const char* line) {", "void logLine(const char* line) { sensor_glue::busCall(nullptr, 0, 0, 0, nullptr, 0, true, true);"),
    ("S5 sensor_glue.h included by the PMU driver", "lib/smolino_hal/src/hal_power.cpp",
     '#include "hal_i2c.h"', '#include "hal_i2c.h"\n#include "sensor_glue.h"'),
    ("S5 PMU Device used outside i2cTransfer", "lib/smolino_hal/src/hal_power.cpp",
     "void logLine(const char* line) {", "void logLine(const char* line) { (void)pmuDevice();"),
    ("S5 codec Device used outside codecTransfer", "lib/smolino_hal/src/hal_audio.cpp",
     "void ampOn(bool on) {", "void ampOn(bool on) { (void)codecDevice();"),
    ("S5 using namespace hal_i2c", "src/smolino_apps/status_cmds.cpp",
     "void printHelp() {", "void printHelp() { using namespace hal_i2c;"),
    ("S5 transfer taken as a pointer", "src/smolino_apps/status_cmds.cpp",
     "void printHelp() {", "void printHelp() { auto f = &hal_i2c::transfer; (void)f;"),
    ("S5 unqualified transfer call", "lib/smolino_hal/src/hal_power.cpp",
     "void logLine(const char* line) {", "void logLine(const char* line) { transfer(nullptr, nullptr, 0, nullptr, 0);"),
    ("S5 PMU transfer outside I2cBus", "lib/smolino_hal/src/hal_power.cpp",
     "void logLine(const char* line) {", "void logLine(const char* line) { const uint8_t t[2] = {0x10, 0x01}; i2cTransfer(t, 2, nullptr, 0);"),
    ("S5 I2cBus::write without findWriteRule", "lib/smolino_hal/src/hal_power.cpp",
     "    if (!findWriteRule(r)) return false;  // second line of defence\n", ""),
    ("S5 Wire under another name", "lib/smolino_hal/src/hal_audio.cpp",
     "void ampOn(bool on) {", "void ampOn(bool on) { extern TwoWire bus2; bus2.beginTransmission(0x10);"),
    ("S5 Wire.h included", "src/smolino_apps/status_cmds.cpp",
     '#include "hal_serial.h"', '#include "hal_serial.h"\n#include <Wire.h>'),
    ("S5 second transfer call inside hal_i2c.cpp", "lib/smolino_hal/src/hal_i2c.cpp",
     "  if (!g_bus) return 0;", "  if (!g_bus) return 0;\n  transfer(&g_devices[0], nullptr, 0, nullptr, 0);"),
    ("S5 sensor glue names the PMU", "lib/smolino_hal/src/sensor_glue.cpp",
     "namespace sensor_glue {", "namespace sensor_glue {\nconstexpr uint8_t kPmu = 0x34;"),
]


def self_test(root):
    import shutil
    import tempfile
    errors, _ = run_checks(root)
    if errors:
        print("[check_pmu_writes] self-test: the real tree does not pass: %s" % errors)
        return 1
    missed = 0
    for name, rel, old, new in SELF_TEST_BREAKS:
        tmp = tempfile.mkdtemp(prefix="smolino-s3s5-")
        try:
            for d in SCAN_DIRS:
                if os.path.isdir(os.path.join(root, d)):
                    shutil.copytree(os.path.join(root, d), os.path.join(tmp, d))
            path = os.path.join(tmp, rel)
            with open(path, encoding="utf-8") as fh:
                text = fh.read()
            if old not in text:
                print("[check_pmu_writes] self-test SETUP FAIL (%s): text to break not found in %s" % (name, rel))
                missed += 1
                continue
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(text.replace(old, new, 1))
            errs, _ = run_checks(tmp)
            if errs:
                print("[check_pmu_writes] self-test caught: %s -> %s" % (name, errs[0][:90]))
            else:
                print("[check_pmu_writes] self-test MISSED: %s" % name)
                missed += 1
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
    print("[check_pmu_writes] self-test: %d of %d breaks caught" % (len(SELF_TEST_BREAKS) - missed, len(SELF_TEST_BREAKS)))
    return 1 if missed else 0


def main(root):
    errors, notes = run_checks(root)
    for n in notes:
        print("[check_pmu_writes] " + n)
    for e in errors:
        print("[check_pmu_writes] " + e)
    return 1 if errors else 0


try:
    Import("env")  # noqa: F821  (PlatformIO / SCons)
except NameError:
    env = None

if env is not None:
    if main(env.subst("$PROJECT_DIR")) != 0:
        env.Exit(1)
elif __name__ == "__main__":
    here = os.path.dirname(os.path.abspath(__file__))
    top = os.path.normpath(os.path.join(here, "..", ".."))
    sys.exit(self_test(top) if "--self-test" in sys.argv[1:] else main(top))
