// smolino canvas: TFT_eSPI 2.5.43 "Font 4" (Fonts/Font32rle.h/.c; see font4_rle.cpp):
// 96 glyphs from ' ', 26 pixels high, each glyph run-length encoded (a byte with bit 7 set
// = (b & 0x7F) + 1 foreground pixels, else b + 1 background pixels, row after row).
#pragma once

namespace smolino_fonts {
constexpr int kFont4First = 32;
constexpr int kFont4Count = 96;
constexpr int kFont4Height = 26;   // chr_hgt_f32
extern const unsigned char widtbl_f32[96];
extern const unsigned char* const chrtbl_f32[96];
}  // namespace smolino_fonts
