// smolino HAL: SensorLib 0.3.3 "custom callback" glue for the touch controller and the IMU
// (contract L, docs/decisions/0008). SensorLib then sends nothing on its own: every bus
// byte goes through hal_i2c::transfer() on a Device the caller made for its one address,
// and every pin or delay through hal_gpio / hal_sys.
//
// The bus calls follow what SensorLib's Arduino I2C class did before contract L
// (src/platform/arduino/SensorCommArduino_I2C.hpp, MIT): writeRegister = address byte,
// register, data, stop; readRegister = register with a stop (its result unchecked), then
// a separate read; writeBuffer = the bytes, stop (refused when empty).
#pragma once
#include <stddef.h>
#include <stdint.h>

#include <platform/SensorCommCustomHal.hpp>

#include "hal_i2c.h"

namespace sensor_glue {

// Longest register write passed on (register byte not counted).
constexpr size_t kMaxWriteBytes = 64;

// One SensorLib bus callback for the device `dev`, which was made for `ownAddress`.
// Any other address SensorLib asks for is refused: nothing is sent.
bool busCall(hal_i2c::Device* dev, uint8_t ownAddress, uint8_t addr, uint8_t reg, uint8_t* buf,
             size_t len, bool writeReg, bool isWrite);

// SensorLib's pin and time callback (SensorCommCustomHal::CustomHalCallback).
uint32_t halCall(SensorCommCustomHal::Operation op, void* param1, void* param2);

}  // namespace sensor_glue
