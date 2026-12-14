// Host stand-in for ESP-IDF <driver/usb_serial_jtag.h>, only for test_serial_format
// (contract L T4). Records what hal_serial_idf.cpp sends, with a TX ring of the
// configured size that nobody drains unless the test does, and an RX queue the test
// fills. Names follow components/esp_driver_usb_serial_jtag/include/driver/
// usb_serial_jtag.h of IDF v5.5.5. Test code, never on the board.
#pragma once
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#include <deque>
#include <string>

#include "freertos/FreeRTOS.h"

typedef struct {
  uint32_t tx_buffer_size;
  uint32_t rx_buffer_size;
} usb_serial_jtag_driver_config_t;

namespace fake_usj {
inline std::string& sent() {
  static std::string s;
  return s;
}
inline size_t& txCapacity() {
  static size_t c = 0;
  return c;
}
inline size_t& rxCapacity() {
  static size_t c = 0;
  return c;
}
inline std::deque<uint8_t>& rx() {
  static std::deque<uint8_t> q;
  return q;
}
inline int& writeCalls() {
  static int n = 0;
  return n;
}
inline TickType_t& lastWait() {
  static TickType_t t = 99;
  return t;
}
inline bool& connected() {
  static bool c = true;
  return c;
}
}  // namespace fake_usj

inline esp_err_t usb_serial_jtag_driver_install(usb_serial_jtag_driver_config_t* cfg) {
  fake_usj::txCapacity() = cfg->tx_buffer_size;
  fake_usj::rxCapacity() = cfg->rx_buffer_size;
  return ESP_OK;
}

// Copies what still fits into the "ring" (the test drains it by clearing sent()).
inline int usb_serial_jtag_write_bytes(const void* src, size_t size, TickType_t ticks) {
  fake_usj::writeCalls()++;
  fake_usj::lastWait() = ticks;
  const size_t room = fake_usj::txCapacity() - fake_usj::sent().size();
  const size_t n = size < room ? size : room;
  fake_usj::sent().append(static_cast<const char*>(src), n);
  return static_cast<int>(n);
}

inline int usb_serial_jtag_read_bytes(void* buf, uint32_t length, TickType_t) {
  uint32_t n = 0;
  uint8_t* out = static_cast<uint8_t*>(buf);
  while (n < length && !fake_usj::rx().empty()) {
    out[n++] = fake_usj::rx().front();
    fake_usj::rx().pop_front();
  }
  return static_cast<int>(n);
}

inline bool usb_serial_jtag_is_connected(void) { return fake_usj::connected(); }
