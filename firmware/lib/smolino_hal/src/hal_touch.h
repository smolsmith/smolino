// smolino HAL: touch (CST9220 via SensorLib 0.3.3 TouchDrvCST92xx)
#pragma once
#include <stdint.h>

namespace hal_touch {

// Requires hal_i2c::begin() first. Resets the controller on TP_RST.
bool begin();
const char* modelName();

struct Point { bool touched; int16_t x; int16_t y; uint8_t count; };

// Reads the controller only when TP_INT fired since the last call (same
// pattern as Waveshare 05_LVGL_Widgets.ino:95-100). Returns true when a new
// report was read; `out` then holds it.
bool poll(Point& out);

}  // namespace hal_touch
