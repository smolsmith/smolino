#include "hal_power.h"

#include "hal_i2c.h"
#include "hal_serial.h"

namespace hal_power {
namespace {

using namespace pmu_core;

// The PMU's Device: the only one at kI2cAddress, made here and nowhere else
// (hal_i2c.h, check_pmu_writes.py S5). Made on first use: readRegister() needs
// no begin().
hal_i2c::Device* pmuDevice() {
  static hal_i2c::Device* dev = nullptr;
  if (!dev) dev = hal_i2c::addDevice(kI2cAddress);
  return dev;
}

// The PMU's only bus transfer (check_pmu_writes.py S3; the codec's is in
// hal_audio.cpp). Register reads also need it to send the register address:
// write, repeated start, read, as Wire's endTransmission(false) + requestFrom did.
bool i2cTransfer(const uint8_t* tx, size_t txLen, uint8_t* rx, size_t rxLen) {
  return hal_i2c::transfer(pmuDevice(), tx, txLen, rx, rxLen);
}

class I2cBus : public PmuBus {
 public:
  bool read(uint8_t r, uint8_t& value) override {
    const uint8_t tx[1] = {r};
    return i2cTransfer(tx, 1, &value, 1);
  }
  bool write(uint8_t r, uint8_t value) override {
    if (!findWriteRule(r)) return false;  // second line of defence
    const uint8_t tx[2] = {r, value};
    return i2cTransfer(tx, 2, nullptr, 0);
  }
};

void logLine(const char* line) { hal_serial::println(line); }

I2cBus g_bus;
PmuCore g_core(g_bus, logLine);
bool g_present = false;

void logOriginal(uint8_t r, const char* what) {
  uint8_t v = 0;
  if (g_core.read(r, v)) hal_serial::printf("[pmu] original reg=0x%02X 0x%02X (%s)\n", r, v, what);
  else hal_serial::printf("[pmu] original reg=0x%02X read FAILED (%s)\n", r, what);
}

}  // namespace

bool begin() {
  uint8_t id = 0;
  if (!g_core.read(reg::kIcType, id)) {
    hal_serial::println("[pmu] WARNING no response at 0x34 -> read-only, PMU disabled");
    g_core.setWritesEnabled(false);
    g_present = false;
    return false;
  }
  g_present = true;
  if (id != kChipIdExpected) {
    hal_serial::printf("[pmu] WARNING chip id 0x%02X != 0x%02X -> read-only (no writes)\n", id,
                  kChipIdExpected);
    g_core.setWritesEnabled(false);
  } else {
    hal_serial::printf("[pmu] chip id 0x%02X (AXP2101)\n", id);
  }
  logOriginal(reg::kAdcEnable, "ADC enable; POR 0x03");
  logOriginal(reg::kTsCtrl, "TS pin control; EFUSE");
  logOriginal(reg::kBatDetect, "battery detection; POR 0x01");
  if (g_core.writesEnabled()) g_core.setBits(reg::kAdcEnable, kAdcEnableMask);
  return true;
}

bool present() { return g_present; }
bool writable() { return g_present && g_core.writesEnabled(); }

bool readStatus(Status& out) { return g_present && pmu_core::readStatus(g_core, out); }

bool readRegister(uint8_t r, uint8_t& value) { return g_core.read(r, value); }

}  // namespace hal_power
