// smolino canvas (see canvas.h). Built only with -DSMOLINO_CANVAS_SHIM (env amoled216-m3,
// host test_canvas); the Arduino envs that linked the real TFT_eSPI were retired in
// contract L stage C (docs/decisions/0008 §7).
#if defined(SMOLINO_CANVAS_SHIM)
#include "canvas.h"

#include <stdlib.h>
#include <string.h>

#include "fonts/font4_rle.h"
#include "fonts/glcd_font.h"

namespace {

// TFT_eSPI stores (color >> 8) | (color << 8) in 32 bits and keeps the low 16
// (Sprite.cpp:1643-1644).
inline uint16_t stored(uint32_t color) { return static_cast<uint16_t>((color >> 8) | (color << 8)); }

}  // namespace

// ---------------------------------------------------------------- text state

void TFT_eSPI::setTextColor(uint16_t c) { fg_ = bg_ = c; }

void TFT_eSPI::setTextColor(uint16_t c, uint16_t b, bool /*bgfill: smooth fonts only*/) {
  fg_ = c;
  bg_ = b;
}

void TFT_eSPI::setTextSize(uint8_t s) {
  if (s > 7) s = 7;
  textSize_ = s > 0 ? s : 1;
}

void TFT_eSPI::setCursor(int16_t x, int16_t y) {
  cursorX_ = x;
  cursorY_ = y;
}

// ---------------------------------------------------------------- print

size_t TFT_eSPI::print(char c) { return write(static_cast<uint8_t>(c)); }

size_t TFT_eSPI::print(const char* s) {
  size_t n = 0;
  if (!s) return 0;
  while (*s) n += write(static_cast<uint8_t>(*s++));
  return n;
}

// UTF-8, one byte at a time: 0 while a sequence is incomplete; 4-byte sequences and stray
// bytes fall back to the byte itself (TFT_eSPI.cpp:4899-4941).
uint16_t TFT_eSPI::decodeUTF8(uint8_t c) {
  if ((c & 0x80) == 0x00) {
    utf8State_ = 0;
    return c;
  }
  if (utf8State_ == 0) {
    if ((c & 0xE0) == 0xC0) {
      utf8Buffer_ = static_cast<uint16_t>((c & 0x1F) << 6);
      utf8State_ = 1;
      return 0;
    }
    if ((c & 0xF0) == 0xE0) {
      utf8Buffer_ = static_cast<uint16_t>((c & 0x0F) << 12);
      utf8State_ = 2;
      return 0;
    }
  } else if (utf8State_ == 2) {
    utf8Buffer_ |= static_cast<uint16_t>((c & 0x3F) << 6);
    utf8State_--;
    return 0;
  } else {
    utf8Buffer_ |= (c & 0x3F);
    utf8State_ = 0;
    return utf8Buffer_;
  }
  utf8State_ = 0;
  return c;
}

// The GLCD path of TFT_eSPI::write(uint8_t) (TFT_eSPI.cpp:5056-5130): a 6 x 8 cell times
// the text size; '\n' starts a new line at x 0; wrap when the cell would pass the right edge.
size_t TFT_eSPI::write(uint8_t utf8) {
  if (!img_) return 1;
  uint16_t uniCode = decodeUTF8(utf8);
  if (!uniCode) return 1;
  if (utf8 == '\r') return 1;
  if (uniCode == '\n') uniCode += 22;
  const int32_t cwidth = 6;
  const int32_t cheight = 8 * textSize_;
  if (utf8 == '\n') {
    cursorY_ += cheight;
    cursorX_ = 0;
  } else {
    if (cursorX_ + cwidth * textSize_ > width()) {
      cursorY_ += cheight;
      cursorX_ = 0;
    }
    cursorX_ += drawChar(uniCode, cursorX_, cursorY_, 1);
  }
  return 1;
}

// ---------------------------------------------------------------- glyphs

int16_t TFT_eSPI::textWidth(const char* s, uint8_t font) {
  int32_t w = 0;
  if (!s) return 0;
  if (font == 4) {
    while (*s) {
      const uint16_t c = static_cast<uint8_t>(*s++);
      w += (c > 31 && c < 128) ? smolino_fonts::widtbl_f32[c - 32] : smolino_fonts::widtbl_f32[0];
    }
  } else {
    while (*s++) w += 6;
  }
  return static_cast<int16_t>(w * textSize_);
}

int16_t TFT_eSPI::drawChar(uint16_t uniCode, int32_t x, int32_t y, uint8_t font) {
  if (!img_ || !uniCode) return 0;
  if (font == 1) {
    drawChar(x, y, uniCode, fg_, bg_, textSize_);
    return static_cast<int16_t>(6 * textSize_);
  }
  if (font == 4) return drawFont4(uniCode, x, y);
  return 0;   // fonts 2, 3, 5-8 are not loaded (the retired TFT_eSPI setup loaded GLCD, 2, 4)
}

// One GLCD glyph (Sprite.cpp:1984-2066): 5 font columns and a blank sixth, 8 rows.
// Size 1 with a background: the whole 6 x 8 cell. Otherwise only set bits, plus
// background blocks when size > 1 and the background differs.
void TFT_eSPI::drawChar(int32_t x, int32_t y, uint16_t c, uint32_t color, uint32_t bg, uint8_t size) {
  if (!img_ || c < 32) return;
  if (x >= w_ || y >= h_) return;
  if ((x + 6 * size - 1) < 0 || (y + 8 * size - 1) < 0) return;
  if (c > 255) return;
  if (c > 175) c++;            // TFT_eSPI default _cp437 = false
  if (c > 255) return;         // see canvas.h: TFT_eSPI would read past its table here
  const bool fillbg = (bg != color);
  const unsigned char* glyph = smolino_fonts::kGlcd + c * 5;
  for (int32_t i = 0; i < 6; i++) {
    uint8_t line = i == 5 ? 0x00 : glyph[i];
    for (int32_t j = 0; j < 8; j++) {
      const bool on = line & 0x1;
      line >>= 1;
      if (size == 1) {
        if (on) drawPixel(x + i, y + j, color);
        else if (fillbg) drawPixel(x + i, y + j, bg);
      } else {
        if (on) fillRect(x + i * size, y + j * size, size, size, color);
        else if (fillbg) fillRect(x + i * size, y + j * size, size, size, bg);
      }
    }
  }
}

// One Font 4 glyph (Sprite.cpp:2188-2402): runs of foreground and background pixels,
// row after row, each pixel a textSize square; background only when it differs.
int16_t TFT_eSPI::drawFont4(uint16_t uniCode, int32_t x, int32_t y) {
  if (uniCode < 32 || uniCode > 127) return 0;
  const int32_t idx = uniCode - 32;
  const int32_t width = smolino_fonts::widtbl_f32[idx];
  const int32_t height = smolino_fonts::kFont4Height;
  const int32_t ts = textSize_;
  if ((x + width * ts < 0 || x >= w_) && (y + height * ts < 0 || y >= h_)) return static_cast<int16_t>(width * ts);
  const unsigned char* p = smolino_fonts::chrtbl_f32[idx];
  const int32_t total = width * height;
  int32_t pc = 0;
  while (pc < total) {
    const uint8_t b = *p++;
    const bool fg = b & 0x80;
    int32_t n = (b & 0x7F) + 1;
    while (n-- > 0 && pc < total) {
      const int32_t px = pc % width, py = pc / width;
      if (fg) fillRect(x + px * ts, y + py * ts, ts, ts, fg_);
      else if (fg_ != bg_) fillRect(x + px * ts, y + py * ts, ts, ts, bg_);
      pc++;
    }
  }
  return static_cast<int16_t>(width * ts);
}

// ---------------------------------------------------------------- pixels

void TFT_eSPI::drawPixel(int32_t x, int32_t y, uint32_t color) {
  if (!img_ || x < 0 || y < 0 || x >= w_ || y >= h_) return;
  img_[x + y * w_] = stored(color);
}

void TFT_eSPI::drawFastHLine(int32_t x, int32_t y, int32_t w, uint32_t color) {
  if (!img_ || y < 0 || x >= w_ || y >= h_) return;
  if (x < 0) {
    w += x;
    x = 0;
  }
  if (x + w > w_) w = w_ - x;
  if (w < 1) return;
  const uint16_t c = stored(color);
  uint16_t* p = img_ + y * w_ + x;
  while (w--) *p++ = c;
}

void TFT_eSPI::drawFastVLine(int32_t x, int32_t y, int32_t h, uint32_t color) {
  if (!img_ || x < 0 || x >= w_ || y >= h_) return;
  if (y < 0) {
    h += y;
    y = 0;
  }
  if (y + h > h_) h = h_ - y;
  if (h < 1) return;
  const uint16_t c = stored(color);
  uint16_t* p = img_ + y * w_ + x;
  while (h--) {
    *p = c;
    p += w_;
  }
}

void TFT_eSPI::fillRect(int32_t x, int32_t y, int32_t w, int32_t h, uint32_t color) {
  if (!img_ || x >= w_ || y >= h_) return;
  if (x < 0) {
    w += x;
    x = 0;
  }
  if (y < 0) {
    h += y;
    y = 0;
  }
  if (x + w > w_) w = w_ - x;
  if (y + h > h_) h = h_ - y;
  if (w < 1 || h < 1) return;
  const uint16_t c = stored(color);
  uint16_t* row = img_ + y * w_ + x;
  for (int32_t i = 0; i < w; i++) row[i] = c;
  for (int32_t j = 1; j < h; j++) memcpy(row + j * w_, row, static_cast<size_t>(w) * 2);
}

// ---------------------------------------------------------------- sprite

void* TFT_eSprite::setColorDepth(int8_t /*bpp*/) { return img_; }

void* TFT_eSprite::createSprite(int16_t w, int16_t h) {
  if (img_) return img_;
  if (w < 1 || h < 1) return nullptr;
  // One spare pixel, as callocSprite (w * h + frames).
  img_ = static_cast<uint16_t*>(calloc(static_cast<size_t>(w) * h + 1, sizeof(uint16_t)));
  if (!img_) return nullptr;
  w_ = w;
  h_ = h;
  setCursor(0, 0);
  return img_;
}

void TFT_eSprite::deleteSprite() {
  free(img_);
  img_ = nullptr;
  w_ = h_ = 0;
}

void TFT_eSprite::fillSprite(uint32_t color) {
  if (!img_) return;
  fillRect(0, 0, w_, h_, color);
}

#endif  // SMOLINO_CANVAS_SHIM
