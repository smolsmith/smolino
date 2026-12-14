// Host stand-in for <esp_timer.h>, only for test_serial_format (contract L T4): a clock
// the test and the fake vTaskDelay move. Test code, never on the board.
#pragma once
#include <stdint.h>

namespace fake_clock {
inline int64_t& us() {
  static int64_t t = 0;
  return t;
}
}  // namespace fake_clock

inline int64_t esp_timer_get_time(void) { return fake_clock::us(); }
