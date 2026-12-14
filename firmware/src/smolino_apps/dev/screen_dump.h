// smolino development tool: the screen as text lines (contract SC, docs/decisions/0013).
//
// Only development builds use this (env amoled216-m3-dev, amoled216-m3-pro-dev, which set
// -DSMOLINO_DEV_TOOLS=1): status_cmds.cpp includes it inside `#ifdef SMOLINO_DEV_TOOLS`, so
// a product build never sees it (check.sh K8 looks for "@scr" in the product images).
// This header is pure: no HAL, no I/O. The caller gives a sink for whole lines.
//
// Lines (each ends with "\n", each shorter than 512 bytes, the daemon's BOARD_LINE_MAX):
//   @scr begin <w> <h> <rotation 0..3> rle16
//   @scr d <seq> <base64>          seq 0, 1, 2, ...; at most kChunkBytes raw bytes each
//   @scr end <lines> <pixels> <crc32 as 8 hex digits>
// The data is runs of 4 bytes: count (uint16, 1..65535) then pixel (uint16), both little
// endian, the pixel as it is in memory (the canvas keeps RGB565 with its bytes swapped,
// lib/smolino_hal/src/canvas.cpp:15-17). The CRC-32 (IEEE, as zlib's crc32) is over the
// pixels' memory bytes in order, two per pixel, not over the runs: the reader checks what it
// rebuilt.
#pragma once
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>

namespace screen_dump {

constexpr size_t kChunkBytes = 288;            // 72 runs, 384 base64 characters
// The longest line, "\n" included: "@scr d " + a 10-digit seq + " " + 384 + "\n" = 403.
constexpr size_t kLineMax = 420;
static_assert(7 + 10 + 1 + 4 * ((kChunkBytes + 2) / 3) + 1 <= kLineMax, "a data line fits");
static_assert(kLineMax < 512, "shorter than the daemon's BOARD_LINE_MAX");
static_assert(kChunkBytes % 4 == 0, "whole runs per line");
constexpr uint32_t kMinIntervalMs = 5000;      // between two dumps (status_cmds.cpp)

inline uint32_t crc32Update(uint32_t crc, const uint8_t* p, size_t n) {
  crc = ~crc;
  for (size_t i = 0; i < n; i++) {
    crc ^= p[i];
    for (int k = 0; k < 8; k++) crc = (crc >> 1) ^ (0xEDB88320u & (0u - (crc & 1u)));
  }
  return ~crc;
}

// Standard base64 with padding; `out` holds 4 * ((n + 2) / 3) characters (no NUL).
inline size_t base64(const uint8_t* in, size_t n, char* out) {
  static const char kAbc[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  size_t o = 0;
  for (size_t i = 0; i < n; i += 3) {
    const uint32_t b0 = in[i];
    const uint32_t b1 = i + 1 < n ? in[i + 1] : 0;
    const uint32_t b2 = i + 2 < n ? in[i + 2] : 0;
    const uint32_t v = (b0 << 16) | (b1 << 8) | b2;
    out[o++] = kAbc[(v >> 18) & 63];
    out[o++] = kAbc[(v >> 12) & 63];
    out[o++] = i + 1 < n ? kAbc[(v >> 6) & 63] : '=';
    out[o++] = i + 2 < n ? kAbc[v & 63] : '=';
  }
  return o;
}

// Sends `px` (w * h pixels) to `sink`, a callable bool(const char* line, size_t len): false
// stops the dump (the host stopped reading), and dump() then returns false without an end
// line. True when every line was taken.
template <class Sink>
bool dump(const uint16_t* px, int w, int h, uint8_t rotation, Sink&& sink) {
  if (px == nullptr || w <= 0 || h <= 0) return false;
  char line[kLineMax + 1];
  int len = snprintf(line, sizeof(line), "@scr begin %d %d %u rle16\n", w, h, static_cast<unsigned>(rotation));
  if (!sink(line, static_cast<size_t>(len))) return false;

  uint8_t chunk[kChunkBytes];
  size_t used = 0;
  uint32_t seq = 0;
  uint32_t crc = 0;
  auto flush = [&]() -> bool {
    if (used == 0) return true;
    int head = snprintf(line, sizeof(line), "@scr d %lu ", static_cast<unsigned long>(seq));
    size_t n = static_cast<size_t>(head) + base64(chunk, used, line + head);
    line[n++] = '\n';
    used = 0;
    seq++;
    return sink(line, n);
  };
  auto run = [&](uint32_t count, uint16_t value) -> bool {
    if (used + 4 > kChunkBytes && !flush()) return false;
    chunk[used++] = static_cast<uint8_t>(count);
    chunk[used++] = static_cast<uint8_t>(count >> 8);
    chunk[used++] = static_cast<uint8_t>(value);
    chunk[used++] = static_cast<uint8_t>(value >> 8);
    return true;
  };

  const size_t total = static_cast<size_t>(w) * static_cast<size_t>(h);
  size_t i = 0;
  while (i < total) {
    const uint16_t v = px[i];
    uint32_t count = 1;
    while (i + count < total && count < 0xFFFFu && px[i + count] == v) count++;
    for (uint32_t k = 0; k < count; k++) {
      const uint8_t b[2] = {static_cast<uint8_t>(v), static_cast<uint8_t>(v >> 8)};
      crc = crc32Update(crc, b, 2);
    }
    if (!run(count, v)) return false;
    i += count;
  }
  if (!flush()) return false;
  len = snprintf(line, sizeof(line), "@scr end %lu %lu %08lx\n", static_cast<unsigned long>(seq),
                 static_cast<unsigned long>(total), static_cast<unsigned long>(crc));
  return sink(line, static_cast<size_t>(len));
}

}  // namespace screen_dump
