// smolino usage screen drawing (contract Q, step Q3; docs/decisions/0005-usage-screen.md §3).
// Board code: paints an app::UsageView (usage_screen.h, worked out and host-tested there) into
// the canvas. Draws only into the sprite buffer; hal_display::push() sends it (rule R2).
//
// TFT_eSPI calls used, all on the TFT_eSprite canvas and checked in the 2.5.43 source to write
// only the sprite buffer (no begin_tft_write / begin_nin_write; rule R1, 0002):
//   fillSprite, fillRect (Sprite.cpp:1872), drawFastHLine (:1809), drawFastVLine (:1748),
//   drawChar font 1 via print (as char_draw.cpp), drawChar(code, x, y, 4) (:2151-2412,
//   its own setWindow/writeColor), textWidth (TFT_eSPI.cpp:3073, table reads only).
#pragma once
#include "canvas_select.h"

#include "status_view.h"
#include "usage_screen.h"

namespace usage_draw {

// Clears the canvas and draws the whole usage screen, moved by the burn-in offset.
void draw(TFT_eSprite& cv, const app::UsageView& v, app::Offset o);

}  // namespace usage_draw
