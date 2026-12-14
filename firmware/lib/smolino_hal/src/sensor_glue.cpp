#include "sensor_glue.h"

#include <string.h>

#include <rom/ets_sys.h>

#include "hal_gpio.h"
#include "hal_sys.h"

namespace sensor_glue {

bool busCall(hal_i2c::Device* dev, uint8_t ownAddress, uint8_t addr, uint8_t reg, uint8_t* buf,
             size_t len, bool writeReg, bool isWrite) {
  if (!dev || addr != ownAddress) return false;
  if (len > 0 && !buf) return false;
  if (writeReg && isWrite) {
    if (len > kMaxWriteBytes) return false;
    uint8_t tx[1 + kMaxWriteBytes];
    tx[0] = reg;
    if (len > 0) memcpy(tx + 1, buf, len);
    return hal_i2c::transfer(dev, tx, 1 + len, nullptr, 0);
  }
  if (writeReg) {
    hal_i2c::transfer(dev, &reg, 1, nullptr, 0);   // as SensorLib's Arduino class: not checked
    return hal_i2c::transfer(dev, nullptr, 0, buf, len);
  }
  if (isWrite) return len > 0 && hal_i2c::transfer(dev, buf, len, nullptr, 0);
  return hal_i2c::transfer(dev, nullptr, 0, buf, len);
}

uint32_t halCall(SensorCommCustomHal::Operation op, void* param1, void* param2) {
  const uintptr_t a = reinterpret_cast<uintptr_t>(param1);
  const uintptr_t b = reinterpret_cast<uintptr_t>(param2);
  const int8_t pin = static_cast<int8_t>(a);
  switch (op) {
    case SensorCommCustomHal::OP_PINMODE:
      // SensorLib passes its OUTPUT / INPUT constants: Arduino's in the Arduino build
      // (INPUT_PULLUP too), its own in the ESP-IDF build, INPUT 0 and OUTPUT 1 with no
      // pull-up mode (SensorLib.h:160-168). Touch RST and INT are the only pins it is
      // given (TouchDrvCST92xx.cpp:699-704); hal_touch.cpp sets INT's pull-up itself.
      if (b == OUTPUT) hal_gpio::output(pin);
#if defined(INPUT_PULLUP)
      else hal_gpio::input(pin, b == INPUT_PULLUP);
#else
      else hal_gpio::input(pin, false);
#endif
      return 0;
    case SensorCommCustomHal::OP_DIGITALWRITE:
      hal_gpio::write(pin, b != 0);
      return 0;
    case SensorCommCustomHal::OP_DIGITALREAD:
      return hal_gpio::read(pin) ? 1 : 0;
    case SensorCommCustomHal::OP_MILLIS:
      return hal_sys::millis();
    case SensorCommCustomHal::OP_DELAY:
      hal_sys::delayMs(static_cast<uint32_t>(a));
      return 0;
    case SensorCommCustomHal::OP_DELAYMICROSECONDS:
      ets_delay_us(static_cast<uint32_t>(a));
      return 0;
  }
  return 0;
}

}  // namespace sensor_glue
