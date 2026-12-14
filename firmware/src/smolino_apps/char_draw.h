// smolino character screen drawing helpers, moved out of status_app.cpp in refactoring R3
// without a change of behaviour. Both draw only into the sprite buffer; hal_display::push()
// sends it (rule R2).
#pragma once
#include <stddef.h>
#include <stdint.h>

#include "canvas_select.h"

#include "status_view.h"

namespace char_draw {

// The buddy strip (`strip`, kStripW x kStripH) copied into the canvas at kScale, at the
// character's place moved by the burn-in offset `o`.
void blitStrip(TFT_eSprite& cv, TFT_eSprite& strip, app::Offset o);

// `s` (at most `maxChars` of it) centred on the panel at row `y`, moved by `dx`.
void drawCentered(TFT_eSprite& cv, const char* s, size_t maxChars, int y, int dx, uint16_t color);

}  // namespace char_draw
