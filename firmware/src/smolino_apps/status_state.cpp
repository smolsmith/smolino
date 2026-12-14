// smolino status app: the state its parts share (see status_state.h). Split out of
// status_app.cpp in refactoring R3; the helper bodies are the ones that were there.
#include "status_state.h"


#include "../buddy.h"
#include "pet_view.h"
#include "hal_serial.h"

namespace status_app {

State g_st;

bool usageOpen() { return g_st.screen.mode.screen() == app::Screen::kUsage; }

// The character changed or must be drawn again: the buddy redraws its strip
// and the next loop() pushes a frame without waiting for the frame time.
void redrawNow() {
  buddyInvalidate();
  g_st.display.forceFrame = true;
}

// The usage screen has closed (g_st.screen.mode already says character): the pet starts over in the
// scene of this moment, as after a wake from black.
void usageClosed(const char* why) {
  g_st.screen.back = why;
  g_st.screen.lastBanner = false;
  pet_view::restart();
  redrawNow();
  hal_serial::printf("[m3] screen char (%s)\n", why);
}

void usageOpened(const char* why) {
  g_st.display.forceFrame = true;
  hal_serial::printf("[m3] screen usage (%s)\n", why);
}

}  // namespace status_app
