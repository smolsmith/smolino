#!/usr/bin/env python3
"""smolino test pet pack generator (pet change contract 2026-11-11, step P1).

Draws an original character from generated shapes (no third-party art) on a
192x208 frame, the frame size of the Codex/Petdex pet format, and writes it as
a smolino pet pack (format: src/smolino_apps/pet_pack.h).

    python3 -I tools/smolino/gen_test_pack.py                 (from firmware/)
        rewrites src/smolino_apps/test_pack.h
    python3 -I tools/smolino/gen_test_pack.py --check
        exit 1 if test_pack.h differs from what would be generated
    python3 -I tools/smolino/gen_test_pack.py --spk FILE --preview FILE.png
        also writes the binary pack and a PNG contact sheet (1 row per state)

Python standard library only. Output is deterministic. Not run by the build.

Frame counts and times follow the Codex pet rows that P2 will convert
(idle, running, waiting, failed, jumping, waving), values as published in
petdex packages/petdex-desktop-native/src/sprite.zig:37-49 (commit 31c0aee).
The art has 1 px lines, a 1 px checker and diagonals on purpose: they show how
uneven a 1.5x nearest-neighbour scale looks.
"""
import argparse
import math
import os
import struct
import sys
import zlib

W, H = 192, 208
STATES = ["sleep", "idle", "busy", "attention", "celebrate", "dizzy", "heart"]

# index: (r, g, b). 0 must stay black (the background).
PALETTE = [
    (0, 0, 0),        # 0 background
    (200, 110, 60),   # 1 body
    (120, 60, 30),    # 2 body shade / outline
    (235, 235, 225),  # 3 eye white, sparks
    (20, 20, 30),     # 4 pupil, mouth
    (230, 190, 60),   # 5 yellow (attention, stars)
    (220, 70, 90),    # 6 red (heart, error)
    (90, 170, 220),   # 7 blue (motion lines, sweat)
]

DUR = {
    "idle": [280, 110, 110, 140, 140, 320],
    "busy": [120, 120, 120, 120, 120, 220],
    "attention": [150, 150, 150, 150, 150, 260],
    "dizzy": [140, 140, 140, 140, 140, 140, 140, 240],
    "celebrate": [140, 140, 140, 140, 280],
    "heart": [140, 140, 140, 280],
}


class Canvas:
    def __init__(self):
        self.px = bytearray(W * H)

    def set(self, x, y, c):
        if 0 <= x < W and 0 <= y < H:
            self.px[y * W + x] = c

    def rect(self, x0, y0, x1, y1, c):
        for y in range(y0, y1):
            for x in range(x0, x1):
                self.set(x, y, c)

    def ellipse(self, cx, cy, rx, ry, c):
        for y in range(cy - ry, cy + ry + 1):
            for x in range(cx - rx, cx + rx + 1):
                dx, dy = (x - cx) / rx, (y - cy) / ry
                if dx * dx + dy * dy <= 1.0:
                    self.set(x, y, c)

    def line(self, x0, y0, x1, y1, c):
        n = max(abs(x1 - x0), abs(y1 - y0), 1)
        for i in range(n + 1):
            self.set(round(x0 + (x1 - x0) * i / n), round(y0 + (y1 - y0) * i / n), c)

    def checker(self, cx, cy, rx, ry, c):
        for y in range(cy - ry, cy + ry + 1):
            for x in range(cx - rx, cx + rx + 1):
                dx, dy = (x - cx) / rx, (y - cy) / ry
                if dx * dx + dy * dy <= 1.0 and (x + y) % 2 == 0:
                    self.set(x, y, c)


def star(cv, cx, cy, r, c):
    cv.line(cx - r, cy, cx + r, cy, c)
    cv.line(cx, cy - r, cx, cy + r, c)
    d = r * 2 // 3
    cv.line(cx - d, cy - d, cx + d, cy + d, c)
    cv.line(cx - d, cy + d, cx + d, cy - d, c)


def heart(cv, cx, cy, s, c):
    cv.ellipse(cx - s // 2, cy, s // 2, s // 2, c)
    cv.ellipse(cx + s // 2, cy, s // 2, s // 2, c)
    for i in range(s + 1):
        cv.line(cx - s + i, cy + 2 + i, cx + s - i, cy + 2 + i, c)


def body(cv, dy=0, squash=0, eyes="open", mouth="smile", legs=0, arm_l=0, arm_r=0, look=0):
    """The character. dy moves it up (negative) or down; squash widens and lowers it."""
    cx, cy = 96, 122 + dy
    rx, ry = 50 + squash, 46 - squash
    foot_y = 176
    # legs (drawn first, the body covers their top)
    for side, phase in ((-1, legs), (1, -legs)):
        fx = cx + side * 22
        top = cy + ry - 6
        cv.rect(fx - 5, top, fx + 5, foot_y - 4 + min(dy, 0) + phase, 2)
        cv.rect(fx - 9, foot_y - 6 + min(dy, 0) + phase, fx + 9, foot_y + min(dy, 0) + phase, 2)
    # arms: 0 down, 1 out, 2 up
    for side, pose in ((-1, arm_l), (1, arm_r)):
        sx = cx + side * (rx - 4)
        ex, ey = sx + side * (10, 26, 18)[pose], cy + (22, 0, -34)[pose]
        for t in range(-3, 4):
            cv.line(sx, cy + 4 + t, ex, ey + t, 2)
        cv.ellipse(ex, ey, 6, 6, 1)
    # body with a 2 px outline, 1 px checker belly, 1 px ear lines
    cv.ellipse(cx, cy, rx, ry, 2)
    cv.ellipse(cx, cy, rx - 2, ry - 2, 1)
    cv.checker(cx, cy + 18, 26, 16, 2)
    cv.line(cx - 30, cy - ry + 8, cx - 44, cy - ry - 12, 2)
    cv.line(cx - 44, cy - ry - 12, cx - 20, cy - ry + 3, 2)
    cv.line(cx + 30, cy - ry + 8, cx + 44, cy - ry - 12, 2)
    cv.line(cx + 44, cy - ry - 12, cx + 20, cy - ry + 3, 2)
    # face
    ey = cy - 12
    for side in (-1, 1):
        ex = cx + side * 18
        if eyes == "open":
            cv.ellipse(ex, ey, 9, 10, 3)
            cv.ellipse(ex + look * 3, ey + 1, 4, 5, 4)
            cv.set(ex + look * 3 - 1, ey - 1, 3)
        elif eyes == "half":
            cv.ellipse(ex, ey, 9, 10, 3)
            cv.rect(ex - 10, ey - 11, ex + 11, ey - 1, 1)
            cv.ellipse(ex + look * 3, ey + 3, 4, 3, 4)
            cv.line(ex - 9, ey - 1, ex + 9, ey - 1, 2)
        elif eyes == "closed":
            cv.line(ex - 8, ey, ex + 8, ey, 4)
            cv.line(ex - 8, ey + 1, ex + 8, ey + 1, 4)
        elif eyes == "x":
            for t in (0, 1):
                cv.line(ex - 7, ey - 7 + t, ex + 7, ey + 7 + t, 4)
                cv.line(ex - 7, ey + 7 + t, ex + 7, ey - 7 + t, 4)
        elif eyes == "happy":
            cv.line(ex - 8, ey + 3, ex, ey - 4, 4)
            cv.line(ex, ey - 4, ex + 8, ey + 3, 4)
            cv.line(ex - 8, ey + 4, ex, ey - 3, 4)
            cv.line(ex, ey - 3, ex + 8, ey + 4, 4)
    my = cy + 8
    if mouth == "smile":
        cv.line(cx - 8, my, cx - 4, my + 4, 4)
        cv.line(cx - 4, my + 4, cx + 4, my + 4, 4)
        cv.line(cx + 4, my + 4, cx + 8, my, 4)
    elif mouth == "open":
        cv.ellipse(cx, my + 2, 6, 5, 4)
        cv.ellipse(cx, my + 4, 3, 2, 6)
    elif mouth == "flat":
        cv.line(cx - 7, my + 2, cx + 7, my + 2, 4)
    elif mouth == "wavy":
        for i in range(-10, 11):
            cv.set(cx + i, my + 2 + (1 if (i // 3) % 2 else -1), 4)
    # 1 px whiskers (diagonals)
    for side in (-1, 1):
        cv.line(cx + side * 30, my - 2, cx + side * 44, my - 6, 4)
        cv.line(cx + side * 30, my + 2, cx + side * 44, my + 6, 4)
    return cx, cy, rx, ry


def frame(state, i):
    cv = Canvas()
    if state == "idle":      # breathing, one blink
        squash = (0, 1, 2, 1, 0, 0)[i]
        eyes = ("open", "open", "half", "closed", "half", "open")[i]
        body(cv, squash=squash, eyes=eyes)
    elif state == "busy":    # running on the spot, motion lines
        dy = (0, -4, -6, 0, -4, -6)[i]
        legs = (0, -6, 0, 0, 6, 0)[i]
        body(cv, dy=dy, legs=legs, eyes="open", mouth="flat", arm_l=(1, 0)[i % 2], arm_r=(0, 1)[i % 2], look=1)
        for k in range(3):
            x = 8 + ((i * 7 + k * 11) % 24)
            cv.line(x, 96 + k * 22, x + 14, 96 + k * 22, 7)
    elif state == "attention":   # waiting: arms up, blinking "!"
        body(cv, dy=(0, -2)[i % 2], eyes="open", mouth="open", arm_l=2, arm_r=2)
        if i % 3 != 2:
            cv.rect(92, 18, 100, 46, 5)
            cv.rect(92, 52, 100, 60, 5)
    elif state == "celebrate":   # jump: crouch, lift, peak, descent, settle
        dy = (6, -18, -34, -14, 0)[i]
        squash = (6, 0, 0, 0, 4)[i]
        body(cv, dy=dy, squash=squash, eyes="happy", mouth="open", arm_l=(0, 1, 2, 1, 0)[i], arm_r=(0, 1, 2, 1, 0)[i])
        if i in (1, 2, 3):
            r = (0, 6, 9, 6)[i]
            star(cv, 28, 40, r, 5)
            star(cv, 164, 48, r, 3)
            star(cv, 150, 20, max(r - 3, 2), 5)
    elif state == "dizzy":       # failed: X eyes, sway, dots circling the head
        sway = (0, 2, 3, 2, 0, -2, -3, -2)[i]
        cv_shift = Canvas()
        body(cv_shift, eyes="x", mouth="wavy", squash=2)
        for y in range(H):
            for x in range(W):
                c = cv_shift.px[y * W + x]
                if c:
                    cv.set(x + (sway if y < 150 else 0), y, c)
        for k in range(3):
            a = (i / 8.0 + k / 3.0) * 2 * math.pi
            cv.ellipse(96 + round(46 * math.cos(a)), 52 + round(10 * math.sin(a)), 4, 4, (5, 6, 7)[k])
    elif state == "heart":       # waving, a heart
        body(cv, eyes="happy", mouth="smile", arm_r=(1, 2, 1, 2)[i], arm_l=0, dy=(0, -1, 0, -1)[i])
        heart(cv, 154, 34 - (0, 2, 4, 2)[i], (10, 12, 14, 12)[i], 6)
    else:
        raise ValueError(state)
    assert all(c < len(PALETTE) for c in cv.px)
    return bytes(cv.px)


def rle(px):
    out = bytearray()
    i, n = 0, len(px)
    lit = bytearray()

    def flush():
        while lit:
            chunk = lit[:128]
            out.append(len(chunk) - 1)
            out.extend(chunk)
            del lit[:128]

    while i < n:
        j = i
        while j < n and px[j] == px[i] and j - i < 129:
            j += 1
        run = j - i
        if run >= 3 or (run == 2 and not lit):
            flush()
            out.append(run + 126)
            out.append(px[i])
        else:
            lit.extend(px[i:j])
        i = j
    flush()
    return bytes(out)


def unrle(data, pixels):
    out = bytearray()
    i = 0
    while i < len(data):
        c = data[i]
        i += 1
        if c < 128:
            out.extend(data[i:i + c + 1])
            i += c + 1
        else:
            out.extend(bytes([data[i]]) * (c - 126))
            i += 1
    assert len(out) == pixels
    return bytes(out)


def rgb565(r, g, b):
    return ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)


def build_pack(num=1, den=1):
    frames, durs, table = [], [], {}
    for st in ("idle", "busy", "attention", "celebrate", "dizzy", "heart"):
        table[st] = (len(frames), len(DUR[st]))
        for i, ms in enumerate(DUR[st]):
            frames.append(frame(st, i))
            durs.append(ms)
    table["sleep"] = (table["idle"][0], 1)   # the rule P2 uses: sleep = idle frame 0, still

    enc = [rle(f) for f in frames]
    for f, e in zip(frames, enc):
        assert unrle(e, W * H) == f
    head = 32 + 7 * 4 + len(PALETTE) * 2 + len(frames) * 12
    total = head + sum(len(e) for e in enc)
    b = bytearray()
    b += b"SPK1" + struct.pack("<HHHBBHHII", 1, W, H, num, den, len(PALETTE), len(frames), total, 0)
    b += bytes([7]) + bytes(7)
    for st in STATES:
        b += struct.pack("<HBB", table[st][0], table[st][1], 0)
    for c in PALETTE:
        b += struct.pack("<H", rgb565(*c))
    off = head
    for e, ms in zip(enc, durs):
        b += struct.pack("<IIHH", off, len(e), ms, 0)
        off += len(e)
    for e in enc:
        b += e
    assert len(b) == total
    struct.pack_into("<I", b, 20, zlib.crc32(bytes(b)) & 0xFFFFFFFF)
    return bytes(b), frames, table


def header_text(pack):
    lines = [
        "// GENERATED by tools/smolino/gen_test_pack.py — do not edit; rerun the script.",
        "// smolino test pet pack: original generated shapes, 192x208 frames, scale 1/1.",
        "// Format: pet_pack.h. Check: python3 -I tools/smolino/gen_test_pack.py --check",
        "#pragma once",
        "#include <stddef.h>",
        "#include <stdint.h>",
        "",
        "namespace test_pack {",
        "",
        "constexpr size_t kSize = %d;" % len(pack),
        "constexpr uint32_t kCrc = 0x%08Xu;" % struct.unpack_from("<I", pack, 20)[0],
        "static const uint8_t kData[kSize] = {",
    ]
    for i in range(0, len(pack), 24):
        lines.append("".join("%d," % v for v in pack[i:i + 24]))
    lines += ["};", "", "}  // namespace test_pack", ""]
    return "\n".join(lines)


def write_png(path, frames, table):
    rows = [s for s in STATES if s != "sleep"]
    cols = max(table[s][1] for s in rows)
    iw, ih = cols * W, len(rows) * H
    img = bytearray(iw * ih * 3)
    for r, s in enumerate(rows):
        first, count = table[s]
        for c in range(count):
            f = frames[first + c]
            for y in range(H):
                for x in range(W):
                    o = ((r * H + y) * iw + c * W + x) * 3
                    img[o:o + 3] = bytes(PALETTE[f[y * W + x]])
    raw = b"".join(b"\x00" + bytes(img[y * iw * 3:(y + 1) * iw * 3]) for y in range(ih))

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    with open(path, "wb") as fh:
        fh.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", iw, ih, 8, 2, 0, 0, 0)) +
                 chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--spk")
    ap.add_argument("--preview")
    args = ap.parse_args()

    here = os.path.dirname(os.path.abspath(__file__))
    target = os.path.join(here, "..", "..", "src", "smolino_apps", "test_pack.h")
    pack, frames, table = build_pack()
    text = header_text(pack)

    if args.spk:
        with open(args.spk, "wb") as fh:
            fh.write(pack)
    if args.preview:
        write_png(args.preview, frames, table)
    if args.check:
        try:
            with open(target, encoding="utf-8") as fh:
                same = fh.read() == text
        except OSError:
            same = False
        print("test_pack.h %s (%d bytes, %d frames)" % ("ok" if same else "DIFFERS", len(pack), len(frames)))
        return 0 if same else 1
    with open(target, "w", encoding="utf-8") as fh:
        fh.write(text)
    print("wrote test_pack.h: pack %d bytes, %d frames, header %d bytes" % (len(pack), len(frames), len(text)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
