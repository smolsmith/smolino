// smolino canvas: an off-screen 16 bpp picture with the part of the TFT_eSPI 2.5.43
// TFT_eSprite API that smolino and the upstream buddy files use (contract L,
// docs/decisions/0008). It replaces TFT_eSPI, whose classes derive from the Arduino
// core's Print (TFT_eSPI.h:427).
//
// Same names and the same pixels: the class names stay TFT_eSPI / TFT_eSprite because
// upstream src/buddy.cpp and src/buddies/*.cpp use them unchanged. The drawing rules
// below follow TFT_eSPI 2.5.43 (BSD; Extensions/Sprite.cpp and TFT_eSPI.cpp, read for
// behaviour, code written anew); the glyph tables are TFT_eSPI's (fonts/). Rules:
//   * pixels are stored byte-swapped (big-endian RGB565, Sprite.cpp:1641-1645), the
//     order hal_display::push() sends;
//   * every primitive clips to the sprite (Sprite.cpp:1630-1990);
//   * setTextColor(c) means a transparent background (TFT_eSPI.cpp:2910-2915);
//     setTextSize clamps to 1..7 (:2899-2903);
//   * print() decodes UTF-8 byte by byte, ignores '\r', breaks the line on '\n' and
//     wraps at the right edge (textwrapX on, textwrapY off; TFT_eSPI.cpp:4899-5130);
//     the font for print() is the GLCD 6x8 cell (font 1, never changed by smolino);
//   * drawChar(c, x, y, 4) draws one run-length coded Font 4 glyph and returns its width
//     (Sprite.cpp:2151-2402); textWidth(s, 4) adds the widths (TFT_eSPI.cpp:3073-3150).
// One known difference: TFT_eSPI shifts GLCD codes above 175 by one (the "_cp437 off"
// rule, Sprite.cpp:2005) and so reads past its table for code 255 (:2014); here that code
// draws nothing, not even an opaque background, and the cursor still moves one cell
// (test/test_canvas C5).
//
// No panel access at all: there is no init(), begin() or pushSprite() (rule R1 of
// docs/decisions/0002 now holds by construction).
#pragma once
#if !defined(SMOLINO_CANVAS_SHIM)
#error "canvas.h is for envs built with -DSMOLINO_CANVAS_SHIM (canvas_select.h)"
#endif
#include <stddef.h>
#include <stdint.h>

#define TFT_BLACK 0x0000

class TFT_eSPI {
 public:
  TFT_eSPI() = default;
  virtual ~TFT_eSPI() = default;
  TFT_eSPI(const TFT_eSPI&) = delete;
  TFT_eSPI& operator=(const TFT_eSPI&) = delete;

  void setTextColor(uint16_t c);
  void setTextColor(uint16_t c, uint16_t b, bool bgfill = false);
  void setTextSize(uint8_t s);
  void setCursor(int16_t x, int16_t y);

  size_t print(char c);
  size_t print(const char* s);
  size_t write(uint8_t utf8);

  int16_t textWidth(const char* s, uint8_t font);
  // Draws `uniCode` in `font` (1 = GLCD with the text size, 4 = Font 4) with its top-left
  // corner at x, y; returns the advance.
  int16_t drawChar(uint16_t uniCode, int32_t x, int32_t y, uint8_t font);
  void drawChar(int32_t x, int32_t y, uint16_t c, uint32_t color, uint32_t bg, uint8_t size);

  void drawPixel(int32_t x, int32_t y, uint32_t color);
  void drawFastHLine(int32_t x, int32_t y, int32_t w, uint32_t color);
  void drawFastVLine(int32_t x, int32_t y, int32_t h, uint32_t color);
  void fillRect(int32_t x, int32_t y, int32_t w, int32_t h, uint32_t color);

  int16_t width() const { return img_ ? static_cast<int16_t>(w_) : 0; }
  int16_t height() const { return img_ ? static_cast<int16_t>(h_) : 0; }

 protected:
  uint16_t* img_ = nullptr;   // null until a TFT_eSprite creates its picture
  int32_t w_ = 0;
  int32_t h_ = 0;

 private:
  uint16_t decodeUTF8(uint8_t c);
  int16_t drawFont4(uint16_t uniCode, int32_t x, int32_t y);

  int32_t cursorX_ = 0;
  int32_t cursorY_ = 0;
  uint8_t textSize_ = 1;
  uint16_t fg_ = 0xFFFF;
  uint16_t bg_ = 0x0000;
  uint16_t utf8Buffer_ = 0;
  uint8_t utf8State_ = 0;
};

class TFT_eSprite : public TFT_eSPI {
 public:
  explicit TFT_eSprite(TFT_eSPI* /*unused: there is no panel*/) {}
  ~TFT_eSprite() override { deleteSprite(); }

  // Only 16 bpp exists here; any other depth leaves the sprite as it is.
  void* setColorDepth(int8_t bpp);
  // w x h pixels, zeroed (calloc, so PSRAM for big sprites under SPIRAM_USE_MALLOC, as
  // TFT_eSPI's callocSprite: Sprite.cpp:153-175). Null when w or h < 1 or no memory.
  // A second call returns the picture that exists.
  void* createSprite(int16_t w, int16_t h);
  void deleteSprite();
  void* getPointer() { return img_; }
  void fillSprite(uint32_t color);
};
