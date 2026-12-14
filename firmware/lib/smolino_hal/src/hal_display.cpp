#include "hal_display.h"

#include <esp_heap_caps.h>
#include <esp_memory_utils.h>

#include "co5300_qspi.h"
#include "rotate565.h"
#include "smolino_board.h"
#include "hal_serial.h"
#include "hal_sys.h"

namespace hal_display {
namespace {

namespace B = smolino_board;
static_assert(kWidth == B::kLcdWidth && kHeight == B::kLcdHeight, "panel size");
static_assert(kWidth == kHeight, "a quarter turn needs a square panel");

TFT_eSPI         g_tft;              // canvas.h parent class: no panel access at all
TFT_eSprite      g_canvas(&g_tft);
uint8_t          g_brightness = 0;
bool             g_ready = false;
uint16_t*        g_turned = nullptr; // contract O: the canvas turned, sent instead of it
uint8_t          g_rotation = 0;
uint32_t         g_rotateUs = 0;
#ifdef SMOLINO_DEV_TOOLS
const uint16_t*  g_lastSent = nullptr;   // contract SC: lastFrame()
uint8_t          g_lastSentRot = 0;      // contract SC: lastFrameRotation()
#endif

}  // namespace

bool begin(uint8_t value) {
  if (g_ready) return true;

  g_canvas.setColorDepth(16);
  void* buf = g_canvas.createSprite(kWidth, kHeight);
  if (!buf) {
    hal_serial::println("[display] createSprite FAILED");
    return false;
  }
  hal_serial::printf("[display] canvas %dx%d at %p in_psram=%d\n", kWidth, kHeight, buf,
                esp_ptr_external_ram(buf));
  g_canvas.fillSprite(TFT_BLACK);
  // Contract O: the turned frame (460,800 bytes). Without it the panel works
  // as before and setRotation() refuses anything but 0.
  if (!g_turned) {   // kept across a begin() retried after a panel failure
    g_turned = static_cast<uint16_t*>(
        heap_caps_malloc(static_cast<size_t>(kWidth) * kHeight * sizeof(uint16_t), MALLOC_CAP_SPIRAM));
    if (!g_turned) hal_serial::println("[display] rotation buffer FAILED (no rotation)");
  }

  // Pins and form as Waveshare 01_HelloWorld.ino:10-11 (QSPI bus, RST, rotation 0,
  // 480 x 480, no offsets); the bytes sent are Arduino_GFX 1.6.5's (co5300_qspi.h).
  const co5300::Pins pins = {B::kLcdCs, B::kLcdSclk, B::kLcdSdio0, B::kLcdSdio1,
                             B::kLcdSdio2, B::kLcdSdio3, B::kLcdReset};
  if (!co5300::begin(pins, kWidth, kHeight)) {
    hal_serial::println("[display] CO5300 begin FAILED");
    return false;
  }
  // The CO5300 init sequence sets normal brightness 0xD0
  // (Arduino_CO5300.h@1.6.5:139). Drop it before the first frame (plan T4).
  co5300::setBrightness(0);
  co5300::writeC8D8(0x36, B::kLcdMadctl);   // MADCTL; nothing changes it after this
  g_ready = true;
  push();                                  // black frame
  setBrightness(value);
  return true;
}

TFT_eSprite& canvas() { return g_canvas; }

uint32_t push() {
  if (!g_ready) return 0;
  const uint32_t t0 = hal_sys::micros();
  uint16_t* frame = static_cast<uint16_t*>(g_canvas.getPointer());
  if (g_rotation != 0 && g_turned) {
    rot565::rotate(g_turned, frame, kWidth, g_rotation);
    frame = g_turned;
    g_rotateUs = hal_sys::micros() - t0;
  } else {
    g_rotateUs = 0;
  }
  co5300::pushFrame(frame, static_cast<uint32_t>(kWidth) * kHeight);
#ifdef SMOLINO_DEV_TOOLS
  g_lastSent = frame;
  g_lastSentRot = frame == g_turned ? g_rotation : 0;
#endif
  return hal_sys::micros() - t0;
}

#ifdef SMOLINO_DEV_TOOLS
const uint16_t* lastFrame() { return g_lastSent; }
uint8_t lastFrameRotation() { return g_lastSentRot; }
#endif

bool setRotation(uint8_t quarter) {
  if (quarter > 3) return false;
  if (quarter != 0 && !g_turned) return false;
  g_rotation = quarter;
  return true;
}

uint8_t rotation() { return g_rotation; }

uint32_t lastRotateUs() { return g_rotateUs; }

void setBrightness(uint8_t value) {
  if (!g_ready) return;
  co5300::setBrightness(value);
  g_brightness = value;
}

uint8_t brightness() { return g_brightness; }

}  // namespace hal_display
