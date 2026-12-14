// smolino HAL: display (docs/decisions/0002-render-path.md)
//
// Draw into canvas() (a 480x480 16bpp TFT_eSprite in PSRAM; smolino's canvas.h in the
// product env, canvas_select.h), then call push().
// push() is the only place that sends pixels to the panel (rule R2).
//
// Rule R1 (0002): never call tft.init()/begin(), pushSprite(), or the sprite
// functions drawWedgeLine, drawWideLine, drawSpot, drawSmoothArc,
// fillRectVGradient, fillRectHGradient on the canvas.
#pragma once
#include <stdint.h>
#include "canvas_select.h"

namespace hal_display {

constexpr int16_t kWidth  = 480;
constexpr int16_t kHeight = 480;

// Allocates the canvas, initialises the CO5300 and shows a black frame at
// `brightness`. Returns false if the canvas or the panel failed.
bool begin(uint8_t brightness);

TFT_eSprite& canvas();

// Sends the whole canvas to the panel (co5300::pushFrame). Returns elapsed µs (the
// rotation included). With a rotation set, the canvas is first turned into a
// second PSRAM buffer (rotate565.h) and that buffer is sent; the canvas itself
// is never changed, so the app keeps drawing upright, 0..479 as before.
uint32_t push();

// Contract O: the picture is turned quarter * 90 degrees clockwise on the panel
// (0..3; 0 = as before). False when quarter > 3 or the second buffer could not
// be had at begin(); the rotation is then left as it was. Takes effect at the
// next push().
bool setRotation(uint8_t quarter);
uint8_t rotation();
uint32_t lastRotateUs();   // the rotation's share of the last push(), µs

#ifdef SMOLINO_DEV_TOOLS
// Development builds only (contract SC): the frame push() last sent to the panel (the turned
// buffer when a rotation was on), kWidth * kHeight pixels as in memory; nullptr before the
// first push(). Read only. Valid until the next push().
const uint16_t* lastFrame();
uint8_t lastFrameRotation();   // the rotation that frame was sent with (not rotation(), which a
                               // `rot` before the next push() has already changed)
#endif

// CO5300 normal-mode brightness (0x51), 0-255.
void setBrightness(uint8_t value);
uint8_t brightness();

}  // namespace hal_display
