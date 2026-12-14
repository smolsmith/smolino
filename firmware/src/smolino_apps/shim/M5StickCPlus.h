// smolino shim — stands in for <M5StickCPlus.h> so that the upstream ASCII
// buddy files (src/buddy.cpp, src/buddies/*.cpp) build unchanged for the
// Waveshare AMOLED board. Only env amoled216-m3 puts this directory on the
// include path (-I src/smolino_apps/shim); env m5stickc-plus still gets the
// real M5StickCPlus library.
//
// What the buddy files take from the M5 header (grep, 2026-11-09): only the
// TFT_eSPI / TFT_eSprite types and Arduino basics. Since contract L those types are
// smolino's canvas (canvas_select.h, lib/smolino_hal/src/canvas.h). No M5 object (M5.Lcd,
// M5.Axp, ...) is used by them; the two "M5.Lcd" hits in buddy.cpp are comments.
// The sprite they draw into (`extern TFT_eSprite spr`, buddy.cpp:6) is defined
// in src/smolino_apps/status_app.cpp.
#pragma once
#include <Arduino.h>
#include "canvas_select.h"

// Upstream src/stats.h:66 (included by buddy.cpp:106) calls
// min(uint32_t, unsigned). Arduino core 3.x has no min macro; it exposes
// std::min (Arduino.h:75, :216), whose single template type cannot take
// uint32_t (long unsigned int on this toolchain) and unsigned int together.
// This exact-match overload keeps stats.h unchanged. Only files that include
// this shim (buddy.cpp, buddies/*.cpp) see it.
inline uint32_t min(uint32_t a, unsigned int b) { return a < b ? a : static_cast<uint32_t>(b); }
