// smolino HAL: USB serial, ESP-IDF build (contract L stage B, docs/decisions/0008).
// The same bytes and the same "never block" rule as the Arduino HWCDC version it
// replaced (hal_serial_arduino.cpp, removed in stage C, 0008 §7), on the
// ESP-IDF USB-Serial/JTAG driver (components/esp_driver_usb_serial_jtag/include/driver/
// usb_serial_jtag.h in framework-espidf 4.50505.0 = IDF v5.5.5):
//   * driver_install() with an RX ring of `rxBufferBytes` (256 when 0, the driver's
//     default, USB_SERIAL_JTAG_DRIVER_CONFIG_DEFAULT) and the 4096-byte TX ring;
//   * write_bytes(..., 0): copies what fits into the TX ring and returns at once, so
//     output nobody reads is dropped, as HWCDC with tx timeout 0 does;
//   * is_connected(): the host sends USB frames (SOF), the wait for a monitor at boot.
// RX: bytes are taken out of the driver's ring in blocks into a small local buffer, so a
// pet transfer (status_cmds.cpp reads byte by byte) does not cost one ring call per byte.
#include "hal_serial.h"

#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <driver/usb_serial_jtag.h>
#ifdef SMOLINO_DEV_TOOLS
#include <freertos/FreeRTOS.h>   // pdMS_TO_TICKS (writeUsbWait)
#endif

#include "hal_sys.h"

namespace hal_serial {

namespace {

constexpr size_t kDefaultRxBytes = 256;
bool g_ready = false;

uint8_t g_rx[256];
size_t g_rxHead = 0;
size_t g_rxLen = 0;

// The second link (hal_serial.h setSecondLink) and which link the current input line
// comes from (switches only after a '\n').
const Link* g_link = nullptr;
enum class Src : uint8_t { kNone, kUsb, kLink };
Src g_src = Src::kNone;
bool g_lineDropped = false;   // hal_serial.h takeLineDropped()
bool g_lastFromLink = false;  // hal_serial.h lastReadFromLink()
uint32_t g_linkLineMs = 0;    // when the link's current line gave its first byte (kLinkLineMaxMs)

void refill() {
  if (!g_ready || g_rxHead < g_rxLen) return;
  const int n = usb_serial_jtag_read_bytes(g_rx, sizeof(g_rx), 0);
  g_rxHead = 0;
  g_rxLen = n > 0 ? static_cast<size_t>(n) : 0;
}

}  // namespace

void begin(size_t rxBufferBytes, uint32_t waitHostMs) {
  if (!g_ready) {
    usb_serial_jtag_driver_config_t cfg = {};
    cfg.tx_buffer_size = kTxBufferBytes;
    cfg.rx_buffer_size = rxBufferBytes > 0 ? rxBufferBytes : kDefaultRxBytes;
    g_ready = usb_serial_jtag_driver_install(&cfg) == ESP_OK;
  }
  const uint32_t t0 = hal_sys::millis();
  while (!usb_serial_jtag_is_connected() && hal_sys::millis() - t0 < waitHostMs) hal_sys::delayMs(10);
}

void write(const char* s, size_t n) {
  if (g_ready && s && n) usb_serial_jtag_write_bytes(s, n, 0);
  if (g_link && s && n) g_link->write(s, n);
}

#ifdef SMOLINO_DEV_TOOLS
size_t writeUsbWait(const char* s, size_t n, uint32_t timeoutMs) {
  if (!g_ready || !s || !n) return 0;
  const int w = usb_serial_jtag_write_bytes(s, n, pdMS_TO_TICKS(timeoutMs));
  return w > 0 ? static_cast<size_t>(w) : 0;
}
#endif

void setSecondLink(const Link* link) {
  g_link = link;
  g_src = Src::kNone;
  g_lineDropped = false;
}

void print(const char* s) {
  if (s) write(s, strlen(s));
}

void println(const char* s) {
  print(s);
  write("\r\n", 2);
}

void printf(const char* fmt, ...) {
  char local[128];
  va_list ap;
  va_start(ap, fmt);
  const int n = vsnprintf(local, sizeof(local), fmt, ap);
  va_end(ap);
  if (n <= 0) return;
  if (static_cast<size_t>(n) < sizeof(local)) {
    write(local, static_cast<size_t>(n));
    return;
  }
  char* big = static_cast<char*>(malloc(static_cast<size_t>(n) + 1));
  if (!big) return;
  va_start(ap, fmt);
  vsnprintf(big, static_cast<size_t>(n) + 1, fmt, ap);
  va_end(ap);
  write(big, static_cast<size_t>(n));
  free(big);
}

bool takeLineDropped() {
  const bool d = g_lineDropped;
  g_lineDropped = false;
  return d;
}

namespace {

int usbAvailable() {
  refill();
  return static_cast<int>(g_rxLen - g_rxHead);
}

// The line being read is given up: its source went away. With a second link only (without
// one, input is USB alone and nothing changes). USB bytes still queued belong to that line
// and are thrown away too.
void dropLine() {
  if (g_src == Src::kUsb) {
    g_rxHead = g_rxLen;
    uint8_t scrap[64];
    while (g_ready && usb_serial_jtag_read_bytes(scrap, sizeof(scrap), 0) > 0) {}
  }
  g_src = Src::kNone;
  g_lineDropped = true;
}

// Bytes on the second link; a link that is down ends a line it had started.
int linkAvailable() {
  if (!g_link) return 0;
  const int n = g_link->available();
  if (n < 0) {
    if (g_src == Src::kLink) dropLine();
    return 0;
  }
  return n;
}

// The link the next byte comes from.
Src pick() {
  if (g_src == Src::kUsb) {
    // A host that went away in the middle of a line must not hold the second link back.
    if (!g_link || usb_serial_jtag_is_connected()) return Src::kUsb;
    dropLine();
  }
  const int link = linkAvailable();   // may end a started line of a link that went away
  if (g_src == Src::kLink) {
    // Contract BL1: a peer that starts a line and does not end it in time (stopped, or
    // sending a byte now and then) must not hold USB (and the USB-only `ble off` /
    // `ble clear`) back: the line is given up and USB, when it has bytes, goes first.
    if (hal_sys::millis() - g_linkLineMs < kLinkLineMaxMs) return Src::kLink;
    dropLine();
  }
  if (usbAvailable() > 0) return Src::kUsb;
  return link > 0 ? Src::kLink : Src::kNone;
}

}  // namespace

int available() {
  switch (pick()) {
    case Src::kUsb: return usbAvailable();
    case Src::kLink: return linkAvailable();
    default: return 0;
  }
}

int read() {
  const Src src = pick();
  int c = -1;
  if (src == Src::kUsb) {
    refill();
    if (g_rxHead < g_rxLen) c = g_rx[g_rxHead++];
  } else if (src == Src::kLink) {
    c = g_link->read();
  }
  if (c < 0) return -1;
  if (src == Src::kLink && g_src != Src::kLink) g_linkLineMs = hal_sys::millis();   // a link line starts
  g_src = c == '\n' ? Src::kNone : src;
  g_lastFromLink = src == Src::kLink;
  return c;
}

bool lastReadFromLink() { return g_lastFromLink; }

}  // namespace hal_serial
