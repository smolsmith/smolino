// smolino HAL: plain GPIO set-up on ESP-IDF calls only (contract L, docs/decisions/0008).
//
// Same pin settings as the Arduino calls they replace (esp32-hal-gpio.c __pinMode in
// framework-arduinoespressif32 4.30312.261024, Apache-2.0, read for behaviour only):
// gpio_config() with pull-up and pull-down off unless asked; Arduino's OUTPUT (0x03) is
// INPUT | OUTPUT, so an output pin is configured GPIO_MODE_INPUT_OUTPUT. Interrupts are
// left off here (hal_touch.cpp sets its own).
#pragma once
#include <stdint.h>

#include <driver/gpio.h>

namespace hal_gpio {

// A pin this chip has; anything else is refused (no mask is built for it).
inline bool valid(int8_t pin) { return pin >= 0 && GPIO_IS_VALID_GPIO(pin); }

inline bool configure(int8_t pin, gpio_mode_t mode, bool pullUp) {
  if (!valid(pin)) return false;
  gpio_config_t io = {};
  io.pin_bit_mask = 1ULL << pin;
  io.mode = mode;
  io.pull_up_en = pullUp ? GPIO_PULLUP_ENABLE : GPIO_PULLUP_DISABLE;
  io.pull_down_en = GPIO_PULLDOWN_DISABLE;
  io.intr_type = GPIO_INTR_DISABLE;
  return gpio_config(&io) == ESP_OK;
}

// pinMode(pin, INPUT) / pinMode(pin, INPUT_PULLUP)
inline bool input(int8_t pin, bool pullUp = false) { return configure(pin, GPIO_MODE_INPUT, pullUp); }
// pinMode(pin, OUTPUT)
inline bool output(int8_t pin) { return configure(pin, GPIO_MODE_INPUT_OUTPUT, false); }

inline void write(int8_t pin, bool high) {
  if (valid(pin)) gpio_set_level(static_cast<gpio_num_t>(pin), high ? 1 : 0);
}
inline bool read(int8_t pin) { return valid(pin) && gpio_get_level(static_cast<gpio_num_t>(pin)) != 0; }

}  // namespace hal_gpio
