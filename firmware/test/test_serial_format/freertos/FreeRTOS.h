// Host stand-in for <freertos/FreeRTOS.h>, only for test_serial_format (contract L T4).
// Just the names hal_sys.h and the fake USB driver use. Test code, never on the board.
#pragma once
#include <stdint.h>

typedef uint32_t TickType_t;
typedef int esp_err_t;
#ifndef ESP_OK
#define ESP_OK 0
#endif
#define portTICK_PERIOD_MS 1
