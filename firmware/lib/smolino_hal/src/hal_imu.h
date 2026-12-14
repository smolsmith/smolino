// smolino HAL: accelerometer (QMI8658 at 0x6B on the shared I2C bus, contract O)
//
// Only the accelerometer is used, polled (the INT pins 17/21 are not configured). The
// register writes are SensorLib 0.3.3's own (SensorQMI8658.hpp) and go to the IMU address
// only: RESET and CTRL1 bit 6 (reset()), CTRL8 handshake and a CTRL9 COPY_USID command
// (initImpl()), CTRL2 range/rate and CTRL5 low-pass (configAccelerometer()), CTRL7 bit 0
// (enableAccelerometer()). Since contract L they pass through sensor_glue::busCall() and
// hal_i2c::transfer() on the IMU's own Device, which refuses any other address.
#pragma once

namespace hal_imu {

// Starts the IMU on the bus hal_i2c::begin() opened. False: no IMU, nothing else changes.
bool begin();
bool ready();

// The latest accelerometer sample in g (sensor axes). False when not ready or the read
// failed; the outputs are then left as they were.
bool read(float& ax, float& ay, float& az);

}  // namespace hal_imu
