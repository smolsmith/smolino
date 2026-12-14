#include "hal_i2c.h"

#include <driver/i2c_master.h>

#include "smolino_board.h"

namespace hal_i2c {

struct Device {
  i2c_master_dev_handle_t handle;
};

namespace {

i2c_master_bus_handle_t g_bus = nullptr;
bool g_tried = false;

// Room for the four drivers' devices (hal_i2c.h).
constexpr int kMaxDevices = 4;
Device g_devices[kMaxDevices];
int g_deviceCount = 0;

}  // namespace

bool begin() {
  if (g_tried) return g_bus != nullptr;
  g_tried = true;
  i2c_master_bus_config_t cfg = {};
  cfg.i2c_port = I2C_NUM_0;
  cfg.sda_io_num = static_cast<gpio_num_t>(smolino_board::kI2cSda);
  cfg.scl_io_num = static_cast<gpio_num_t>(smolino_board::kI2cScl);
  cfg.clk_source = I2C_CLK_SRC_DEFAULT;
  cfg.glitch_ignore_cnt = 7;
  cfg.intr_priority = 0;
  cfg.trans_queue_depth = 0;
  cfg.flags.enable_internal_pullup = 1;
  if (i2c_new_master_bus(&cfg, &g_bus) != ESP_OK) g_bus = nullptr;
  return g_bus != nullptr;
}

int scan(uint8_t* found, int maxCount) {
  int n = 0;
  if (!g_bus) return 0;
  for (uint8_t addr = 0x08; addr <= 0x77; addr++) {
    if (i2c_master_probe(g_bus, addr, kTimeoutMs) == ESP_OK && n < maxCount) found[n++] = addr;
  }
  return n;
}

Device* addDevice(uint8_t address) {
  if (!g_bus || g_deviceCount >= kMaxDevices) return nullptr;
  i2c_device_config_t cfg = {};
  cfg.dev_addr_length = I2C_ADDR_BIT_LEN_7;
  cfg.device_address = address;
  cfg.scl_speed_hz = kClockHz;
  Device& d = g_devices[g_deviceCount];
  if (i2c_master_bus_add_device(g_bus, &cfg, &d.handle) != ESP_OK) return nullptr;
  g_deviceCount++;
  return &d;
}

// The only i2c_master data calls in smolino code (check_pmu_writes.py S3).
bool transfer(Device* dev, const uint8_t* tx, size_t txLen, uint8_t* rx, size_t rxLen) {
  if (!dev || (txLen > 0 && !tx) || (rxLen > 0 && !rx) || (txLen == 0 && rxLen == 0)) return false;
  esp_err_t err;
  if (txLen > 0 && rxLen > 0) err = i2c_master_transmit_receive(dev->handle, tx, txLen, rx, rxLen, kTimeoutMs);
  else if (txLen > 0) err = i2c_master_transmit(dev->handle, tx, txLen, kTimeoutMs);
  else err = i2c_master_receive(dev->handle, rx, rxLen, kTimeoutMs);
  return err == ESP_OK;
}

}  // namespace hal_i2c
