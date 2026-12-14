// smolino HAL: buttons (GPIO only — no PMU access)
#pragma once
#include <stdint.h>

namespace hal_input {

enum Button : uint8_t { kBoot = 0, kKey = 1, kPwr = 2, kButtonCount = 3 };

struct Event {
  Button   button;
  bool     pressed;   // true = press, false = release
  uint32_t ms;        // millis() when the debounced state changed
};

void begin();
// Call every few ms. Debounces and queues press/release events.
void poll();
bool nextEvent(Event& out);
bool isDown(Button b);
int  rawLevel(Button b);    // the pin level, 0 or 1, for bring-up display
int8_t pin(Button b);
const char* name(Button b);

}  // namespace hal_input
