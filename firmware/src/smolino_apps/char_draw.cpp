// smolino character screen drawing helpers (see char_draw.h). Moved from status_app.cpp in
// refactoring R3; the bodies are the ones that were there.
#include "char_draw.h"

#include <string.h>

#include "app_config.h"

namespace char_draw {

void blitStrip(TFT_eSprite& cv, TFT_eSprite& strip, app::Offset o) {
  const uint16_t* src = static_cast<const uint16_t*>(strip.getPointer());
  uint16_t* dst = static_cast<uint16_t*>(cv.getPointer());
  if (!src || !dst) return;
  // In range for every offset: app_config.h static_asserts the ink box.
  const int x0 = cfg::kCharX0 + o.dx;
  const int y0 = cfg::kCharY0 + o.dy;
  for (int sy = 0; sy < cfg::kStripH; sy++) {
    const uint16_t* srow = src + sy * cfg::kStripW;
    for (int r = 0; r < cfg::kScale; r++) {
      uint16_t* drow = dst + (y0 + sy * cfg::kScale + r) * cfg::kPanelW + x0;
      for (int sx = 0; sx < cfg::kStripW; sx++) {
        const uint16_t px = srow[sx];
        for (int k = 0; k < cfg::kScale; k++) drow[sx * cfg::kScale + k] = px;
      }
    }
  }
}

void drawCentered(TFT_eSprite& cv, const char* s, size_t maxChars, int y, int dx, uint16_t color) {
  size_t len = strlen(s);
  if (len > maxChars) len = maxChars;
  const int x = (cfg::kPanelW - static_cast<int>(len) * cfg::kCharW) / 2 + dx;
  // Same calls as upstream buddyPrintLine (buddy.cpp); font 1 goes to
  // TFT_eSprite::drawChar, which only writes the sprite buffer.
  cv.setTextSize(cfg::kTextSize);
  cv.setTextColor(color, TFT_BLACK);
  cv.setCursor(x, y);
  for (size_t i = 0; i < len; i++) cv.print(s[i]);
}

}  // namespace char_draw
