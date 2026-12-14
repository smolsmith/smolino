// smolino screen rotation (see rotation.h). Moved from status_app.cpp in refactoring R3;
// the bodies are the ones that were there.
#include "rotation.h"

#include <string.h>

#include "app_config.h"
#include "hal_display.h"
#include "hal_imu.h"
#include "orient.h"
#include "hal_serial.h"

namespace rotation {
namespace {

app::OrientFilter g_orient;
bool     g_rotAuto = true;
bool     g_imuOk = false;
uint32_t g_imuLastMs = 0;
uint32_t g_imuReads = 0;
uint32_t g_imuFails = 0;
bool     g_imuHas = false;          // a sample has been read
float    g_ax = 0, g_ay = 0, g_az = 0;

}  // namespace

void begin() {
  g_imuOk = hal_imu::begin();
  if (!g_imuOk) hal_serial::println("[m3] imu off: no rotation by pose (`rot` still works)");
}

// A dark panel gets the turned picture when it wakes (status_app redraws on wake).
bool tick(uint32_t now) {
  if (!g_imuOk || (now - g_imuLastMs) < cfg::kImuReadMs) return false;
  g_imuLastMs = now;
  float ax, ay, az;
  if (!hal_imu::read(ax, ay, az)) {
    g_imuFails++;
    return false;
  }
  g_imuReads++;
  g_ax = ax;
  g_ay = ay;
  g_az = az;
  g_imuHas = true;
  const int side = g_orient.update(ax, ay, az, now);
  if (side < 0 || !g_rotAuto || side == hal_display::rotation()) return false;
  if (hal_display::setRotation(static_cast<uint8_t>(side))) {
    hal_serial::printf("[m3] rot %d (auto)\n", side);
    return true;
  }
  hal_serial::printf("[m3] rot %d (auto) refused: no rotation buffer\n", side);
  return false;
}

// Step O1 (B3): the numbers the user notes for each pose of the board.
void printImu(uint32_t now) {
  if (!g_imuOk) {
    hal_serial::println("[imu] off");
  } else if (!g_imuHas) {
    hal_serial::printf("[imu] no sample yet (fails=%lu)\n", (unsigned long)g_imuFails);
  } else {
    hal_serial::printf("[imu] ax=%+.2f ay=%+.2f az=%+.2f g side=%d rot=%u %s age_ms=%lu\n", g_ax, g_ay, g_az,
                  app::OrientFilter::candidate(g_ax, g_ay, g_az), hal_display::rotation(),
                  g_rotAuto ? "auto" : "manual", (unsigned long)(now - g_imuLastMs));
  }
}

bool command(const char* line, bool& redraw) {
  if (line[3] == '\0') {
    hal_serial::printf("[m3] rot %u (%s)\n", hal_display::rotation(), g_rotAuto ? "auto" : "manual");
  } else if (strcmp(line, "rot auto") == 0) {
    g_rotAuto = true;
    // The side the filter already holds, at once; none yet (or no IMU): the picture stays.
    const int side = g_orient.current();
    if (side >= 0 && side != hal_display::rotation() && hal_display::setRotation(static_cast<uint8_t>(side))) {
      redraw = true;
    }
    hal_serial::printf("[m3] rot %u (auto%s)\n", hal_display::rotation(), g_imuOk ? "" : ", imu off: stays");
  } else {
    const int q = app::parseQuarter(line + 4);
    if (q >= 0 && hal_display::setRotation(static_cast<uint8_t>(q))) {
      g_rotAuto = false;                // locked until `rot auto` or a reset
      redraw = true;                    // the next loop() pushes the turned frame
      hal_serial::printf("[m3] rot %u (manual)\n", hal_display::rotation());
    } else {
      // A quarter 1..3 that was refused: setRotation() has no buffer to turn into.
      hal_serial::printf("[m3] rot: auto|0|1|2|3 (now %u)%s\n", hal_display::rotation(), q >= 1 ? ", no rotation buffer" : "");
      return false;
    }
  }
  return true;
}

void printStatus() {
  hal_serial::printf("[state] imu=%s reads=%lu fails=%lu rot=%u %s side=%d rotate_us=%lu\n", g_imuOk ? "ok" : "off",
                (unsigned long)g_imuReads, (unsigned long)g_imuFails, hal_display::rotation(),
                g_rotAuto ? "auto" : "manual", g_orient.current(), (unsigned long)hal_display::lastRotateUs());
}

}  // namespace rotation
