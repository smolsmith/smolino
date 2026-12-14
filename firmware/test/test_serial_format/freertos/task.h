// Host stand-in for <freertos/task.h>, only for test_serial_format (contract L T4).
// vTaskDelay advances the fake clock of esp_timer.h. Test code, never on the board.
#pragma once
#include "FreeRTOS.h"
#include "../esp_timer.h"

inline void vTaskDelay(TickType_t ticks) { fake_clock::us() += static_cast<int64_t>(ticks) * 1000; }
