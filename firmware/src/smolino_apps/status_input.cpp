// smolino status app: the keys and the touch tap (see status_input.h). Split out of
// status_app.cpp in refactoring R3; the bodies are the ones that were there.
#include "status_input.h"


#include "extras.h"
#include "hal_audio.h"
#include "hal_input.h"
#include "hal_touch.h"
#include "status_state.h"
#include "status_view.h"
#include "tone.h"
#include "hal_serial.h"

namespace status_app {

static_assert(testtone::kCodecTop == hal_audio::kVolumeMax, "the last button step is the codec volume limit");
static_assert(static_cast<int>(app::Key::kMinus) == hal_input::kBoot && static_cast<int>(app::Key::kPlus) == hal_input::kKey &&
              static_cast<int>(app::Key::kPower) == hal_input::kPwr, "app::Key follows hal_input::Button");

// Contract B: "+" / "-" change the volume, power turns the screen off, and
// any key wakes a dark screen without doing anything else. Short presses
// only: nothing here looks at how long a key is held.
void buttonsTick(uint32_t now) {
  hal_input::poll();
  hal_input::Event e;
  while (hal_input::nextEvent(e)) {
    const app::ButtonAction a = app::buttonAction(static_cast<app::Key>(e.button), e.pressed, g_st.display.blanked);
    if (a == app::ButtonAction::kNone) continue;
    g_st.counters.buttonPresses++;
    g_st.sm.poke(now);              // a key is activity: the blank timer starts over
    g_st.screen.mode.onKey(now);    // and on the usage screen, the auto return too
    switch (a) {
      case app::ButtonAction::kWake:
        g_st.display.userDark = false;
        hal_serial::printf("[btn] %s: wake\n", hal_input::name(e.button));
        break;
      case app::ButtonAction::kScreenOff:
        g_st.display.userDark = true;
        hal_serial::printf("[btn] %s: screen off\n", hal_input::name(e.button));
        if (usageOpen()) {                // lit again, it is the character screen
          g_st.screen.mode.reset();
          usageClosed("key");
        }
        break;
      case app::ButtonAction::kVolumeUp:
      case app::ButtonAction::kVolumeDown:
        // Contract F1: the volume setting is an extra; without it the key only logs.
        extras::volumeKey(a == app::ButtonAction::kVolumeUp, now, hal_input::name(e.button));
        break;
      case app::ButtonAction::kNone:
        break;
    }
  }
}

// Contract Q: a tap switches screens. Like a key it is activity, and on a dark panel it only
// wakes. Coordinates are not used (a tap anywhere). `xfer`: a pet or sound pack is coming in.
void touchTick(uint32_t now, bool xfer) {
  hal_touch::Point p;
  if (!hal_touch::poll(p)) return;
  g_st.counters.touchReports++;
  if (!g_st.screen.tap.onReport(p.touched, now)) return;
  g_st.counters.taps++;
  g_st.sm.poke(now);
  switch (g_st.screen.mode.onTap(g_st.display.blanked, xfer, now)) {
    case app::ScreenMode::Tap::kWake:
      g_st.display.userDark = false;
      hal_serial::println("[touch] tap: wake");
      break;
    case app::ScreenMode::Tap::kToUsage:
      usageOpened("tap");
      break;
    case app::ScreenMode::Tap::kToCharacter:
      usageClosed("tap");
      break;
    case app::ScreenMode::Tap::kIgnored:
      hal_serial::println("[touch] tap: ignored (transfer)");
      break;
  }
}

}  // namespace status_app
