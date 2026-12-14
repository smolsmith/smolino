#include "orient.h"

#include <math.h>

#include "app_config.h"

namespace app {

int parseQuarter(const char* arg) {
  return arg[0] >= '0' && arg[0] <= '3' && arg[1] == '\0' ? arg[0] - '0' : -1;
}

int OrientFilter::candidate(float ax, float ay, float az) {
  const float mag2 = ax * ax + ay * ay + az * az;
  if (mag2 < cfg::kOrientMagMinG * cfg::kOrientMagMinG || mag2 > cfg::kOrientMagMaxG * cfg::kOrientMagMaxG) return -1;
  const float x = fabsf(ax);
  const float y = fabsf(ay);
  // Measured mapping (0006 B3): +Y 0, +X 1, -X 3; -Y 2 by the same quarter steps.
  if (x >= cfg::kOrientOnG && y <= cfg::kOrientOffG) return ax > 0 ? 1 : 3;
  if (y >= cfg::kOrientOnG && x <= cfg::kOrientOffG) return ay > 0 ? 0 : 2;
  return -1;
}

int OrientFilter::update(float ax, float ay, float az, uint32_t now) {
  const int c = candidate(ax, ay, az);
  if (c < 0) {
    pending_ = -1;
    return -1;
  }
  if (c != pending_) {
    pending_ = c;
    pendingSinceMs_ = now;
  }
  if (c == current_ || (now - pendingSinceMs_) < cfg::kOrientHoldMs) return -1;
  current_ = c;
  return c;
}

}  // namespace app
