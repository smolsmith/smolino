// smolino HAL: square RGB565 frame rotation (contract O, docs/decisions/0006-auto-rotation.md)
//
// A quarter turn is done in software: hal_display::push() turns the canvas into a second
// buffer. The panel is not asked to do it: the driver says "CO5300 does not support
// rotation" (Arduino_CO5300.cpp@1.6.5:43) and defines only flip bits (Arduino_CO5300.h:
// 105-106), but that is the library, not a CO5300 datasheet, and the board's own MADCTL
// 0xA0 sets bits the library does not name [weak]. MADCTL stays as it is (decision 0006).
// Plain C++ (no Arduino), host-tested in test/test_orient.
#pragma once
#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace rot565 {

// Both buffers are walked in kTile x kTile blocks: the source is read down columns for a
// quarter turn, and short runs keep that inside the PSRAM cache.
constexpr int kTile = 16;

// dst = src turned quarter * 90 degrees clockwise (quarter is taken mod 4). Both are n x n
// pixels, row-major, and must not overlap. Pixels are copied whole, so the byte order
// (the canvas is big-endian RGB565) is kept.
inline void rotate(uint16_t* dst, const uint16_t* src, int n, uint8_t quarter) {
  quarter &= 3;
  const size_t count = static_cast<size_t>(n) * static_cast<size_t>(n);
  if (quarter == 0) {
    memcpy(dst, src, count * sizeof(uint16_t));
    return;
  }
  // dst[y][x] = src[base + x * dx + y * dy]:
  //   1 (90 cw):  src[n-1-x][y]      2 (180): src[n-1-y][n-1-x]      3 (270 cw): src[x][n-1-y]
  ptrdiff_t base, dx, dy;
  const ptrdiff_t pn = n;
  if (quarter == 1) {
    base = (pn - 1) * pn; dx = -pn; dy = 1;
  } else if (quarter == 2) {
    base = pn * pn - 1;   dx = -1;  dy = -pn;
  } else {
    base = pn - 1;        dx = pn;  dy = -1;
  }
  for (int ty = 0; ty < n; ty += kTile) {
    const int y1 = ty + kTile < n ? ty + kTile : n;
    for (int tx = 0; tx < n; tx += kTile) {
      const int x1 = tx + kTile < n ? tx + kTile : n;
      for (int y = ty; y < y1; y++) {
        uint16_t* d = dst + static_cast<size_t>(y) * static_cast<size_t>(n);
        const uint16_t* s = src + base + y * dy;
        for (int x = tx; x < x1; x++) d[x] = s[x * dx];
      }
    }
  }
}

}  // namespace rot565
