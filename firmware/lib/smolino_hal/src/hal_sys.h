// smolino HAL: time and delays on ESP-IDF calls only (contract L, docs/decisions/0008).
//
// Same results as the Arduino core functions they replace (esp32-hal-misc.c:204-214 in
// framework-arduinoespressif32 4.30312.261024, an Apache-2.0 file read for behaviour only):
//   millis() = esp_timer_get_time() / 1000, micros() = esp_timer_get_time(), both cut to
//   32 bits; delay(ms) = vTaskDelay(ms / portTICK_PERIOD_MS) (FreeRTOS 1000 Hz).
#pragma once
#include <stdint.h>

#include <esp_timer.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>

namespace hal_sys {

// Not for ISRs (none of smolino's ISRs needs the time).
inline uint32_t millis() { return static_cast<uint32_t>(esp_timer_get_time() / 1000ULL); }
inline uint32_t micros() { return static_cast<uint32_t>(esp_timer_get_time()); }
inline void delayMs(uint32_t ms) { vTaskDelay(ms / portTICK_PERIOD_MS); }

}  // namespace hal_sys
