// smolino usage screen drawing (see usage_draw.h).
#include "usage_draw.h"

#include <string.h>

#include "app_config.h"
#include "heartbeat.h"

namespace usage_draw {
namespace {

// Text greys only (0005 §3.5: still text 0x8410..0xC618, no white).
constexpr uint16_t kText    = 0xC618;   // light grey
constexpr uint16_t kDimText = 0x8410;   // upstream BUDDY_DIM
constexpr uint16_t kLine    = 0x4208;   // dark grey: the 1 px line, bar outlines, dimmed fills
// Bar fills by barLevel(), low saturation (0005 §3.1): dark teal, muted orange, muted red.
constexpr uint16_t kFill[3] = {0x032C, 0xAB23, 0xA965};

constexpr uint8_t kFont4 = 4;

size_t textLen(const char* s) {
  const size_t len = strlen(s);
  return len > static_cast<size_t>(cfg::kUsageMaxChars) ? cfg::kUsageMaxChars : len;
}

// GLCD font at `size`, at most kUsageMaxChars characters, from x.
void text(TFT_eSprite& cv, const char* s, int x, int y, uint16_t color, int size = cfg::kTextSize) {
  const size_t len = textLen(s);
  cv.setTextSize(size);
  cv.setTextColor(color, TFT_BLACK);
  cv.setCursor(x, y);
  for (size_t i = 0; i < len; i++) cv.print(s[i]);
}

int textW(const char* s, int size = cfg::kTextSize) {
  return static_cast<int>(textLen(s)) * 6 * size;
}

// A wide-band row: kUsRowSize when the text fits the wide band, else kTextSize (which
// always fits, app_config.h). Returns the size used.
int rowSize(const char* s) {
  return textW(s, cfg::kUsRowSize) <= cfg::kUsWideX1 - cfg::kUsWideX0 ? cfg::kUsRowSize : cfg::kTextSize;
}

// Font4 at kBigTextSize. right: x is the right edge. The strings drawn here are a usage key
// and formatPercent() (at most "100%"), so they fit by app_config.h's static_asserts.
void big(TFT_eSprite& cv, const char* s, int x, int y, uint16_t color, bool right) {
  cv.setTextSize(cfg::kBigTextSize);
  cv.setTextColor(color);   // one colour: the glyph's background pixels are left as they are
  if (right) x -= cv.textWidth(s, kFont4);
  for (const char* p = s; *p; p++) x += cv.drawChar(static_cast<uint16_t>(*p), x, y, kFont4);
}

void bar(TFT_eSprite& cv, const app::UsageWindowView& w, bool dim, int y, app::Offset o) {
  const int x0 = cfg::kUsBarX0 + o.dx;
  cv.drawFastHLine(x0, y, cfg::kUsBarW, kLine);
  cv.drawFastHLine(x0, y + cfg::kUsBarH - 1, cfg::kUsBarW, kLine);
  cv.drawFastVLine(x0, y, cfg::kUsBarH, kLine);
  cv.drawFastVLine(x0 + cfg::kUsBarW - 1, y, cfg::kUsBarH, kLine);
  if (!w.has) return;
  const int level = w.level < 0 ? 0 : w.level > 2 ? 2 : w.level;
  if (w.fillPx > 0) cv.fillRect(x0 + 1, y + 1, w.fillPx, cfg::kUsBarInnerH, dim ? kLine : kFill[level]);
  // The pace mark: how much of the window is gone.
  int px = x0 + 1 + w.pacePx - cfg::kUsPaceW / 2;
  if (px < x0) px = x0;
  if (px > x0 + cfg::kUsBarW - cfg::kUsPaceW) px = x0 + cfg::kUsBarW - cfg::kUsPaceW;
  cv.fillRect(px, y - cfg::kUsPaceOver, cfg::kUsPaceW, cfg::kUsBarH + 2 * cfg::kUsPaceOver, dim ? kDimText : kText);
}

}  // namespace

// A narrow-band row at kTextSize, centred (the rows near the bottom corners).
void centred(TFT_eSprite& cv, const char* s, int y, uint16_t color, app::Offset o) {
  text(cv, s, (cfg::kPanelW - textW(s)) / 2 + o.dx, y + o.dy, color);
}

void draw(TFT_eSprite& cv, const app::UsageView& v, app::Offset o) {
  cv.fillSprite(TFT_BLACK);
  // Narrow band: rows that reach a corner strip. Wide band: the window blocks and the line.
  const int x0 = cfg::kUsX0 + o.dx;
  const int x1 = cfg::kUsX1 + o.dx;
  const int w0 = cfg::kUsWideX0 + o.dx;
  const int w1 = cfg::kUsWideX1 + o.dx;

  // Header: "USAGE" (or the banner) on the left, how fresh the numbers are on the right.
  text(cv, v.left, x0, cfg::kUsHeaderY + o.dy, v.banner ? kText : kDimText);
  if (v.right[0] != '\0') text(cv, v.right, x1 - textW(v.right), cfg::kUsHeaderY + o.dy, kDimText);

  if (v.anyWindow) {
    for (int i = 0; i < cfg::kUsageWindows; i++) {
      const app::UsageWindowView& w = v.win[i];
      const int y = cfg::kUsWinY0 + i * cfg::kUsWinStep + o.dy;
      big(cv, app::usageKey(i), w0, y, kDimText, false);
      big(cv, w.pct, w1, y, w.has && !v.dim ? kText : kDimText, true);
      bar(cv, w, v.dim, y + cfg::kUsBarDy, o);
      if (w.reset[0] != '\0') text(cv, w.reset, w0, y + cfg::kUsResetDy, kDimText, rowSize(w.reset));
    }
  } else {
    const char* none = "no usage data";
    const int size = rowSize(none);
    text(cv, none, (cfg::kPanelW - textW(none, size)) / 2 + o.dx, cfg::kUsNoDataY + o.dy, kDimText, size);
  }

  cv.drawFastHLine(w0, cfg::kUsRuleY + o.dy, cfg::kUsWideX1 - cfg::kUsWideX0, kLine);
  centred(cv, v.ctx, cfg::kUsCtxY, kText, o);
  centred(cv, v.sessions, cfg::kUsSessY, kText, o);
  if (v.tools[0] != '\0') centred(cv, v.tools, cfg::kUsToolsY, kDimText, o);
}

}  // namespace usage_draw
