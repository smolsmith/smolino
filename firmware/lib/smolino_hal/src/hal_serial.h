// smolino HAL: USB serial (ESP32-S3 USB-Serial/JTAG)
//
// The only way smolino code reads or writes the USB serial port (contract L,
// docs/decisions/0008). Output bytes are the same as the Arduino calls they
// replace: println() ends a line with "\r\n" like Print::println, printf()
// ends it only where the format says "\n".
//
// TX never blocks: output that the host does not read is dropped instead of
// stalling the main loop (smolino docs/m1-results.md, "모니터를 닫은 뒤 반응이
// 느려짐"). The ESP-IDF version is hal_serial_idf.cpp; the Arduino one (HWCDC,
// hal_serial_arduino.cpp) was removed in stage C (docs/decisions/0008 §7).
#pragma once
#include <stddef.h>
#include <stdint.h>

namespace hal_serial {

constexpr uint32_t kBaud = 115200;
constexpr size_t   kTxBufferBytes = 4096;

// Opens the port with an RX queue of `rxBufferBytes` (0: the driver's default,
// as the bring-up and BLE probe envs had it) and the TX buffer above. Waits up
// to `waitHostMs` for a host to open the port so the first log lines are not
// lost when a monitor is already open.
void begin(size_t rxBufferBytes = 0, uint32_t waitHostMs = 3000);

void write(const char* s, size_t n);
void print(const char* s);
void println(const char* s);   // s, then "\r\n"
void printf(const char* fmt, ...) __attribute__((format(printf, 1, 2)));

// Bytes waiting in the RX queue, and the next one (-1 when there is none).
int available();
int read();

// A second byte link next to USB (contract BL0, docs/decisions/0009): the app registers
// one when it is built with it (the BLE link, contract BL1: the product env when Bluetooth
// is on); without one nothing changes.
//   available(): bytes waiting, or -1 when the link is down (a line it had started is
//                then given up, so USB is not held back by a link that went away)
//   read():      the next byte, -1 when there is none
//   write():     the same output as USB; the link drops it when nobody may receive it
// Input: bytes come from one link at a time and the link only changes after a '\n', so
// the two never mix inside a line; USB is taken first when both have a new line waiting.
// When the link a line comes from goes away before its '\n' (the second link drops, or the
// USB host goes away while a second link is registered), that line is given up:
// takeLineDropped() then says so once, and the caller forgets the bytes of the line it has.
// The same happens to a second-link line not ended within kLinkLineMaxMs of its first byte
// (contract BL1: a Bluetooth peer holds USB back for at most that long at a time; a heartbeat
// line of the longest kind takes well under a second over BLE, 0009 §4.2.2).
// Pet and sound transfers are lines too (base64 "data" lines, pet_xfer.h), so they never mix
// inside a line; lines of one transfer from both links at once would interleave (the daemon
// uses one link at a time, decision 3).
struct Link {
  int (*available)();
  int (*read)();
  void (*write)(const char* s, size_t n);
};
constexpr uint32_t kLinkLineMaxMs = 3000;
void setSecondLink(const Link* link);   // nullptr: none
bool takeLineDropped();                 // true once after a line was given up (never without a link)
// Whether the last byte read() returned came from the second link (false: USB, or nothing read
// yet). Bytes of one line all come from one link, so after the byte that ends a line this says
// where the whole line came from (contract BL1: what a Bluetooth peer may send is limited).
bool lastReadFromLink();

#ifdef SMOLINO_DEV_TOOLS
// Development builds only (contract SC, docs/decisions/0013; never in a product env): USB
// only, never the second link, and it waits up to `timeoutMs` for room in the TX ring
// instead of dropping. Returns the bytes taken; fewer than `n` means the host stopped reading.
size_t writeUsbWait(const char* s, size_t n, uint32_t timeoutMs);
#endif

}  // namespace hal_serial
