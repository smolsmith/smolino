// Contract L (host): the smolino canvas (lib/smolino_hal/src/canvas.h). The pixel-for-pixel
// comparison with TFT_eSPI was T3 on the board (env amoled216-canvas-golden, PASS 2026-11-30,
// retired in stage C; docs/decisions/0008); these host
// cases pin the rules canvas.h states, so a later change cannot drift unnoticed:
//   C1  pixels are stored byte-swapped; fillRect / lines clip at every edge; nothing is
//       written outside the w x h picture (the spare pixel stays 0)
//   C2  GLCD 'A' at size 1, opaque: the 6 x 8 cell is fg where the font has bits, bg
//       elsewhere (column 6 all bg); transparent: bg pixels untouched; size 2 doubles
//   C3  print(): advance 6 * size, wrap at the right edge, '\n' new line at x 0, '\r'
//       ignored, a two-byte UTF-8 sequence is one glyph
//   C4  Font 4: textWidth("5h", 4) = 14 + 15 (widtbl_f32), drawChar returns the width
//       times the size, codes outside 32..127 draw nothing
//   C5  print() of code 255 draws nothing (no background either) and advances one cell
// Forbidden: a byte outside the picture changed; a pixel stored in CPU byte order.
#define SMOLINO_CANVAS_SHIM 1
#include <string.h>
#include <unity.h>

#include "../../lib/smolino_hal/src/canvas.cpp"
#include "../../lib/smolino_hal/src/fonts/font4_rle.cpp"
#include "../../lib/smolino_hal/src/fonts/glcd_font.cpp"

void setUp() {}
void tearDown() {}

namespace {

constexpr int W = 40, H = 30;

uint16_t px(TFT_eSprite& s, int x, int y) { return static_cast<const uint16_t*>(s.getPointer())[x + y * W]; }
uint16_t swapped(uint16_t c) { return static_cast<uint16_t>((c >> 8) | (c << 8)); }

void test_C1_store_and_clip() {
  TFT_eSprite s(nullptr);
  s.setColorDepth(16);
  TEST_ASSERT_NOT_NULL(s.createSprite(W, H));
  s.fillRect(-5, -5, 10, 10, 0x1234);
  TEST_ASSERT_EQUAL_HEX16(swapped(0x1234), px(s, 0, 0));
  TEST_ASSERT_EQUAL_HEX16(swapped(0x1234), px(s, 4, 4));
  TEST_ASSERT_EQUAL_HEX16(0, px(s, 5, 5));
  s.drawFastHLine(W - 3, H - 1, 100, 0xF800);
  s.drawFastVLine(W - 1, -10, 1000, 0x07E0);
  s.drawPixel(W, 0, 0xFFFF);
  s.drawPixel(-1, 0, 0xFFFF);
  TEST_ASSERT_EQUAL_HEX16(swapped(0xF800), px(s, W - 3, H - 1));
  TEST_ASSERT_EQUAL_HEX16(swapped(0x07E0), px(s, W - 1, 0));
  TEST_ASSERT_EQUAL_HEX16(swapped(0x07E0), px(s, W - 1, H - 1));
  const uint16_t* raw = static_cast<const uint16_t*>(s.getPointer());
  TEST_ASSERT_EQUAL_HEX16(0, raw[W * H]);   // the spare pixel
  s.fillSprite(0xABCD);
  TEST_ASSERT_EQUAL_HEX16(swapped(0xABCD), px(s, W - 1, H - 1));
  TEST_ASSERT_EQUAL_HEX16(0, raw[W * H]);
}

void test_C2_glcd_cell() {
  TFT_eSprite s(nullptr);
  s.createSprite(W, H);
  s.fillSprite(0x0001);
  s.drawChar(2, 3, 'A', 0xFFFF, 0x0000, 1);
  const unsigned char* g = smolino_fonts::kGlcd + 'A' * 5;
  for (int i = 0; i < 6; i++)
    for (int j = 0; j < 8; j++) {
      const bool on = i < 5 && ((g[i] >> j) & 1);
      TEST_ASSERT_EQUAL_HEX16(on ? 0xFFFF : 0x0000, px(s, 2 + i, 3 + j));
    }
  TEST_ASSERT_EQUAL_HEX16(swapped(0x0001), px(s, 8, 3));    // just right of the cell
  TEST_ASSERT_EQUAL_HEX16(swapped(0x0001), px(s, 2, 11));   // just below
  s.fillSprite(0x0001);
  s.drawChar(2, 3, 'A', 0xF800, 0xF800, 1);                 // transparent
  for (int j = 0; j < 8; j++) TEST_ASSERT_EQUAL_HEX16(swapped(0x0001), px(s, 7, 3 + j));
  s.fillSprite(0x0000);
  s.drawChar(0, 0, 'A', 0xFFFF, 0xFFFF, 2);
  for (int i = 0; i < 5; i++)
    for (int j = 0; j < 8; j++) {
      const bool on = (g[i] >> j) & 1;
      TEST_ASSERT_EQUAL_HEX16(on ? 0xFFFF : 0, px(s, 2 * i + 1, 2 * j + 1));
    }
}

void test_C3_print_cursor() {
  TFT_eSprite s(nullptr);
  s.createSprite(W, H);
  s.setTextColor(0xFFFF, 0x0000);
  s.setTextSize(1);
  s.setCursor(0, 0);
  s.print("abcdef");                 // 6 x 6 = 36 <= 40: one line
  s.print('g');                      // 36 + 6 > 40: wraps to y 8
  s.fillSprite(0);
  s.setCursor(34, 0);
  s.print('X');                      // 34 + 6 = 40: fits
  TEST_ASSERT_NOT_EQUAL(0, px(s, 34 + 1, 0) | px(s, 34 + 1, 4));
  s.setCursor(35, 0);
  s.fillSprite(0);
  s.print('X');                      // 35 + 6 > 40: drawn at 0, 8
  uint16_t ink = 0;
  for (int x = 0; x < 6; x++)
    for (int y = 8; y < 16; y++) ink |= px(s, x, y);
  TEST_ASSERT_NOT_EQUAL(0, ink);
  s.fillSprite(0);
  s.setCursor(10, 0);
  s.print("\r\nA");                  // '\r' ignored, '\n' -> x 0, y 8
  ink = 0;
  for (int x = 0; x < 6; x++)
    for (int y = 8; y < 16; y++) ink |= px(s, x, y);
  TEST_ASSERT_NOT_EQUAL(0, ink);
  s.fillSprite(0);
  s.setCursor(0, 0);
  s.print("\xC3\xA9" "A");           // U+00E9 is one glyph: 'A' lands at x 6
  ink = 0;
  for (int y = 0; y < 8; y++) ink |= px(s, 6 + 1, y);
  TEST_ASSERT_NOT_EQUAL(0, ink);
}

void test_C4_font4() {
  TFT_eSprite s(nullptr);
  s.createSprite(W, H);
  s.setTextSize(1);
  TEST_ASSERT_EQUAL_INT16(14 + 15, s.textWidth("5h", 4));
  s.setTextSize(3);
  TEST_ASSERT_EQUAL_INT16(3 * (14 + 15), s.textWidth("5h", 4));
  TEST_ASSERT_EQUAL_INT16(3 * 14, s.drawChar('5', 0, 0, 4));
  s.fillSprite(0);
  TEST_ASSERT_EQUAL_INT16(0, s.drawChar(200, 0, 0, 4));
  TEST_ASSERT_EQUAL_INT16(0, s.drawChar(31, 0, 0, 4));
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) TEST_ASSERT_EQUAL_HEX16(0, px(s, x, y));
}

// C5 (0008 T3, the one known difference, canvas.h:20-22): print() of code 255 draws
// nothing, not even the background of an opaque text colour, and still moves the cursor
// one cell. T3 on the board leaves this code out because TFT_eSPI reads past its GLCD
// table there (Sprite.cpp:2005, :2014).
void test_C5_code_255() {
  TFT_eSprite s(nullptr);
  s.createSprite(W, H);
  s.fillSprite(0x0001);
  s.setTextColor(0xFFFF, 0xF800);   // opaque: a drawn cell would be white on red
  s.setTextSize(1);
  s.setCursor(0, 0);
  s.print(static_cast<char>(0xFF));
  for (int y = 0; y < 8; y++)
    for (int x = 0; x < 6; x++) TEST_ASSERT_EQUAL_HEX16(swapped(0x0001), px(s, x, y));
  s.print('A');                      // the cursor moved: 'A' lands at x 6
  uint16_t ink = 0;
  for (int y = 0; y < 8; y++) ink |= static_cast<uint16_t>(px(s, 6 + 1, y) ^ swapped(0x0001));
  TEST_ASSERT_NOT_EQUAL(0, ink);
}

}  // namespace

int main(int, char**) {
  UNITY_BEGIN();
  RUN_TEST(test_C1_store_and_clip);
  RUN_TEST(test_C2_glcd_cell);
  RUN_TEST(test_C3_print_cursor);
  RUN_TEST(test_C4_font4);
  RUN_TEST(test_C5_code_255);
  return UNITY_END();
}
