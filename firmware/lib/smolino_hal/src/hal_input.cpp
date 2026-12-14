#include "hal_input.h"

#include "hal_gpio.h"
#include "hal_sys.h"
#include "smolino_board.h"

namespace hal_input {
namespace {

namespace B = smolino_board;

struct Spec { int8_t pin; bool activeHigh; const char* name; };
// Polarity and pull-ups: smolino_board.h (schematic KEYS block). The board has
// external 10K pull-ups on all three lines, so the pins are plain inputs.
constexpr Spec kSpecs[kButtonCount] = {
  {B::kBtnBootPin, false, "BOOT"},
  {B::kBtnKeyPin,  false, "KEY"},
  {B::kBtnPwrPin,  true,  "PWR"},
};

constexpr uint32_t kDebounceMs = 25;
constexpr int kQueueLen = 16;

bool     g_stable[kButtonCount] = {};
bool     g_lastRaw[kButtonCount] = {};
uint32_t g_changedAt[kButtonCount] = {};
Event    g_queue[kQueueLen];
int      g_head = 0, g_tail = 0;

bool readActive(Button b) {
  const bool high = hal_gpio::read(kSpecs[b].pin);
  return kSpecs[b].activeHigh ? high : !high;
}

void enqueue(const Event& e) {
  const int next = (g_head + 1) % kQueueLen;
  if (next == g_tail) return;  // full: drop newest
  g_queue[g_head] = e;
  g_head = next;
}

}  // namespace

void begin() {
  const uint32_t now = hal_sys::millis();
  for (int i = 0; i < kButtonCount; i++) {
    hal_gpio::input(kSpecs[i].pin);
    const bool a = readActive(static_cast<Button>(i));
    g_stable[i] = g_lastRaw[i] = a;
    g_changedAt[i] = now;
  }
}

void poll() {
  const uint32_t now = hal_sys::millis();
  for (int i = 0; i < kButtonCount; i++) {
    const Button b = static_cast<Button>(i);
    const bool a = readActive(b);
    if (a != g_lastRaw[i]) {
      g_lastRaw[i] = a;
      g_changedAt[i] = now;
    } else if (a != g_stable[i] && now - g_changedAt[i] >= kDebounceMs) {
      g_stable[i] = a;
      enqueue({b, a, now});
    }
  }
}

bool nextEvent(Event& out) {
  if (g_tail == g_head) return false;
  out = g_queue[g_tail];
  g_tail = (g_tail + 1) % kQueueLen;
  return true;
}

bool isDown(Button b) { return g_stable[b]; }
int rawLevel(Button b) { return hal_gpio::read(kSpecs[b].pin) ? 1 : 0; }
int8_t pin(Button b) { return kSpecs[b].pin; }
const char* name(Button b) { return kSpecs[b].name; }

}  // namespace hal_input
