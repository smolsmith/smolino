// smolino status app: the character and usage frames (see status_render.h). Split out of
// status_app.cpp in refactoring R3; the bodies are the ones that were there.
#include "status_render.h"


#include "../buddy.h"
#include "char_draw.h"
#include "extras.h"
#include "hal_display.h"
#include "pet_view.h"
#include "status_state.h"
#include "status_view.h"
#include "usage_draw.h"
#include "usage_screen.h"
#include "hal_sys.h"

// The buddy strip upstream buddy.cpp draws into (defined in status_app.cpp).
extern TFT_eSprite spr;

namespace status_app {
namespace {

constexpr uint16_t kNameColor = 0xC618;   // light grey, text only (T6)
constexpr uint16_t kMsgColor  = 0x8410;   // upstream BUDDY_DIM
// The name row: the scene's word when a scene is what is shown, else the
// persona's (a `state <persona>` test, or heart, which no scene maps to).
const char* nameFor(app::Persona p, app::Scene sc) {
  return sc != app::kSceneNone && app::scenePersona(sc) == p ? app::sceneName(sc) : app::personaName(p);
}

void renderUsage(uint32_t now) {
  const uint32_t t0 = hal_sys::micros();
  app::UsageView v;
  app::composeUsage(v, g_st.sm.snapshot(), g_st.sm.connected(now), g_st.sm.hadHeartbeat(), g_st.sm.lastHeartbeatMs(),
                    extras::volumeText(), g_st.screen.mode.doneBanner(now), now);
  const app::Offset o = app::shiftOffset(now);
  usage_draw::draw(hal_display::canvas(), v, o);
  extras::drawOverlay(hal_display::canvas(), o, now);
  g_st.display.lastComposeUs = hal_sys::micros() - t0;
  g_st.display.lastPushUs = hal_display::push();
}

void renderFrame(app::Persona p, app::Scene sc, uint32_t now) {
  if (usageOpen()) {
    renderUsage(now);
    return;
  }
  const uint32_t t0 = hal_sys::micros();
  TFT_eSprite& cv = hal_display::canvas();
  cv.fillSprite(TFT_BLACK);
  const app::Offset o = app::shiftOffset(now);
  if (pet_view::active()) pet_view::draw(cv, o, p == app::kSleep); else char_draw::blitStrip(cv, spr, o);

  const char* name = nameFor(p, sc);
  // "vol N" takes the msg row for kVolumeShowMs after a volume change.
  const char* vol = extras::volumeText();
  const char* msg = vol != nullptr ? vol : g_st.sm.connected(now) ? g_st.sm.snapshot().msg : "not connected";
  if (g_st.text.visible(name, msg, now)) {
    char_draw::drawCentered(cv, name, cfg::kNameMaxChars, cfg::kNameY0 + o.dy, o.dx, kNameColor);
    char_draw::drawCentered(cv, msg, cfg::kMsgMaxChars, cfg::kMsgY0 + o.dy, o.dx, kMsgColor);
  }
  char row[cfg::kUsageMaxChars + 1];
  if (extras::progressText(row, sizeof(row))) {
    // Transfer progress takes the usage row: percent while receiving, then the step.
    char_draw::drawCentered(cv, row, cfg::kUsageMaxChars, cfg::kUsageY0 + o.dy, o.dx, kMsgColor);
  } else if (g_st.sm.connected(now) && g_st.usage.visible(g_st.sm.snapshot(), now)) {
    app::formatUsage(g_st.sm.snapshot(), row, sizeof(row));
    char_draw::drawCentered(cv, row, cfg::kUsageMaxChars, cfg::kUsageY0 + o.dy, o.dx, kMsgColor);
  }
  extras::drawOverlay(cv, o, now);
  g_st.display.lastComposeUs = hal_sys::micros() - t0;
  g_st.display.lastPushUs = hal_display::push();
}


}  // namespace

void showBlack() {
  hal_display::canvas().fillSprite(TFT_BLACK);
  g_st.display.lastPushUs = hal_display::push();
}

// One animation step, then a frame when one is due (forced, a new pet frame, or the frame time).
void drawTick(app::Persona p, app::Scene sc, uint32_t now, bool xfer) {
  bool petChanged = false;
  const bool usage = usageOpen();
  if (xfer) {
    // No animation: every loop goes to the serial lines and the flash slices.
  } else if (usage) {
    // Usage screen: the pet stands still (no frame decoded); usageClosed() restarts it.
  } else if (pet_view::active()) {
    // The scene's own pictures when the pack has them (pack version 2), else
    // the persona's. A forced persona without a scene is drawn as that persona.
    const int packState = sc != app::kSceneNone && app::scenePersona(sc) == p ? app::scenePackState(sc) : p;
    petChanged = pet_view::update(packState, now);   // true when the frame to show changed
  } else {
    buddyTick(p);   // redraws spr only when its 200 ms tick or the state changes
  }
  const uint32_t frameMs = xfer ? cfg::kPetProgressMs : usage ? cfg::kUsageScreenRedrawMs : cfg::kFrameMs;
  if (g_st.display.forceFrame || petChanged || (now - g_st.display.lastFrameMs) >= frameMs) {
    renderFrame(p, sc, now);
    g_st.display.lastFrameMs = now;
    g_st.display.forceFrame = false;
  }
}

}  // namespace status_app
