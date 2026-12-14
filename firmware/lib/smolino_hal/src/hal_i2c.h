// smolino HAL: the shared I2C bus on GPIO15 (SDA) / GPIO14 (SCL), ESP-IDF
// i2c_master driver (contract L, docs/decisions/0008).
//
// PMU write-path rule (CLAUDE.md, tools/smolino/check_pmu_writes.py S3-S5):
//   * Every byte smolino sends on the bus goes through transfer() below; it is
//     the only i2c_master transmit/receive call in smolino code.
//   * transfer() takes a Device, never an address. A Device is made for one
//     fixed address by addDevice(), which is called only by the four drivers:
//     hal_power.cpp (0x34, the PMU), hal_audio.cpp (0x18), hal_touch.cpp (0x5A),
//     hal_imu.cpp (0x6B). So only hal_power.cpp can hold the PMU's Device, and
//     hal_power.cpp sends only what pmu_core allows.
//   * scan() probes addresses without sending a data byte.
#pragma once
#include <stddef.h>
#include <stdint.h>

namespace hal_i2c {

// Same bus settings as the Arduino Wire.begin(15, 14) call this replaces
// (esp32-hal-i2c-ng.c in framework-arduinoespressif32 4.30312.261024,
// Apache-2.0, read for behaviour only): 100 kHz when no frequency is given
// (:98-99), default clock source, glitch filter 7, internal pull-ups on
// (:126-131). [확인 필요: that Wire.begin(sda, scl) passes no frequency; the
// Wire sources are LGPL and were not opened.]
constexpr uint32_t kClockHz = 100000;
// Arduino Wire's default timeout: "The default value is 50 ms."
// (https://docs.espressif.com/projects/arduino-esp32/en/latest/api/i2c.html, setTimeOut)
constexpr int kTimeoutMs = 50;

struct Device;   // one address on the bus; made only by addDevice()

// Opens the bus (once; later calls answer the first result).
bool begin();
// Address-only probe of 0x08-0x77 (no register reads or writes).
// Returns the number of responding addresses written to `found`.
int scan(uint8_t* found, int maxCount);

// The device at `address`, added to the bus at kClockHz. Null before begin()
// or when the driver refuses. Call once per address and keep the result.
Device* addDevice(uint8_t address);

// One bus transaction with `dev`:
//   txLen > 0, rxLen > 0: write tx, repeated start, read rx (Wire's
//                         endTransmission(false) + requestFrom);
//   txLen > 0, rxLen = 0: write tx, stop;
//   txLen = 0, rxLen > 0: read rx, stop.
// False when the device does not acknowledge or the bus times out.
bool transfer(Device* dev, const uint8_t* tx, size_t txLen, uint8_t* rx, size_t rxLen);

}  // namespace hal_i2c
