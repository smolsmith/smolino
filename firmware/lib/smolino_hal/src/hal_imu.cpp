#include "hal_imu.h"

// <math.h> first: SensorQMI8658.hpp uses NAN and round() (:356, :1980) and gets them
// from <Arduino.h> only in the Arduino build (SensorLib.h:31-32).
#include <math.h>

#include <SensorQMI8658.hpp>

#include "hal_i2c.h"
#include "hal_serial.h"
#include "sensor_glue.h"
#include "smolino_board.h"

namespace hal_imu {
namespace {

namespace B = smolino_board;
static_assert(B::kImuAddr == QMI8658_L_SLAVE_ADDRESS, "QMI8658Constants.h:35");

SensorQMI8658 g_imu;
// The IMU's Device, made here and only for B::kImuAddr (check_pmu_writes.py S5).
hal_i2c::Device* g_dev = nullptr;
bool g_ready = false;

bool imuBus(uint8_t addr, uint8_t reg, uint8_t* buf, size_t len, bool writeReg, bool isWrite) {
  return sensor_glue::busCall(g_dev, B::kImuAddr, addr, reg, buf, len, writeReg, isWrite);
}

}  // namespace

bool begin() {
  if (g_ready) return true;
  // Sequence and values: Waveshare 04_LVGL_QMI8658_ui.ino@225a62b:141-149 (SensorLib 0.3.3).
  // Requires hal_i2c::begin(). SensorLib reaches the bus only through imuBus().
  if (!g_dev) g_dev = hal_i2c::addDevice(B::kImuAddr);
  if (!g_dev || !g_imu.begin(imuBus, sensor_glue::halCall, B::kImuAddr)) {
    hal_serial::println("[imu] begin FAILED");
    return false;
  }
  if (g_imu.configAccelerometer(SensorQMI8658::ACC_RANGE_4G, SensorQMI8658::ACC_ODR_1000Hz,
                                SensorQMI8658::LPF_MODE_0) != 0) {
    hal_serial::println("[imu] accel config FAILED");
    return false;
  }
  if (!g_imu.enableAccelerometer()) {
    hal_serial::println("[imu] accel enable FAILED");
    return false;
  }
  g_ready = true;
  hal_serial::printf("[imu] ok QMI8658 0x%02X rev=0x%02X (accel 4 g, polled)\n", B::kImuAddr, g_imu.getChipID());
  return true;
}

bool ready() { return g_ready; }

bool read(float& ax, float& ay, float& az) {
  if (!g_ready) return false;
  float x, y, z;
  if (!g_imu.getAccelerometer(x, y, z)) return false;
  ax = x;
  ay = y;
  az = z;
  return true;
}

}  // namespace hal_imu
