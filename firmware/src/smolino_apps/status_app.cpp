// smolino status app — USB serial heartbeat -> upstream state machine -> upstream
// ASCII buddy on the 480x480 AMOLED (M3 change contract, approved 2026-11-09).
//
// Scope: display only. Upstream ble_bridge.cpp is not built; Bluetooth is smolino's own
// ble_link (contract BL1: the second line link, pairing passkey on the screen, `ble ...`
// commands; see ble_link.h). No GIF characters, clock or menus. Buttons: contract B below;
// touch: only a tap that switches screens (contract Q below).
// PMU: one read at boot (REG90, is the codec's analog rail ALDO1 on?) and, contract BA,
// the battery registers REG00/REG01/REGA4 every cfg::kBatReadMs; no write:
// hal_power::begin(), which enables ADC channels, is never called.
// Sound: contract S (S2 minimal and S3, 2026-11-16), see the commands below. Upstream files are used
// unchanged: src/buddy.cpp and src/buddies/*.cpp draw into `spr` below; the
// M5 header they include is src/smolino_apps/shim/M5StickCPlus.h.
//
// Files (refactoring R3): this one has the boot order, setup() and the loop() stages
// (input, scene, dark or lit, draw). The shared state is status_state.h; the serial lines
// are status_cmds.cpp, the keys and the tap status_input.cpp, the frames status_render.cpp.
// Parts with their own state: demo, rotation, sfx_player, pet_view.
// Contract F1 (docs/decisions/0012): Bluetooth, the battery, the pet and sound pack transfers,
// the volume setting and their commands are extras (extras.h); a build without them links
// extras_none.cpp and has none of what this comment says about them.
//
// Input: one JSON heartbeat per line on USB serial (REFERENCE.md "Heartbeat
// snapshot"), only total/running/waiting/completed/msg and the smolino M5
// "usage" object are read (heartbeat.h). Received content is never echoed to
// the log; only lengths, counters and the usage numbers.
//
// M5 (contract 2026-11-10): usage row above the character, dim, drawn while
// UsageGate says so (5 s every 30 s, and 5 s after a percent change).
//
// Serial commands (lines not starting with '{'). Handled here, unless a module is named:
//   demo  toggle demo mode (demo.h)
//   next  next buddy species (saved in NVS by upstream stats.h)
//   pet   next character view: stored pet <-> built-in sprout (contract BS; the
//         ASCII buddy only when neither pack is usable)
//   pet begin|data|end|abort|clear ...   pet transfer from the PC (pet_xfer.h);
//         answers are the lines starting with "@pet"
//   state <sleep|idle|busy|attention|celebrate|dizzy|heart|auto>
//   state <thinking|working|subagent|compact|permission|notify|done|error>
//         test: show one persona, or one scene (contract H), whatever the
//         heartbeats say (panel stays lit meanwhile); `state auto` returns to
//         the state machine. sleep and idle are the same as persona and scene.
//   screen <usage|char>   test: open the usage screen (also on a dark panel, which
//         then wakes) or go back to the character, as a tap would (contract Q)
//   hello [n]   answers "@hello <protocol> <firmware tag> pet=<pet protocol> pack=<pack version> snd=1"
//         (P4 step 9: the PC app asks this after opening the port)
//   tone [codec volume]   test: one second of a quiet 880 Hz sine through the codec
//         and the amplifier, at the stored volume or, with a number, at that
//         CODEC volume (0..hal_audio::kVolumeTestMax, not the 20..100 the user
//         sees); "audio off" when the audio path did not come up at boot
//   blip <ms>   test: the volume blip after <ms> (0..500) of silence, to find the
//         shortest lead-in the board needs (hal_audio::kLeadInMs)
//   sfx begin|data|end|abort|clear ...   the user's sound pack from the PC
//         (contract SF, sfx_player.h; same steps and answers as `pet`, with "@sfx");
//         after a pack is decoded or cleared: "@sfx loaded <done> <permission>
//         <notify>", each file | builtin | bad
//   snd [vol=<0..100>] [mute=<0|1>]   the PC's sound settings (contract S3, board_volume.h)
//   ble [pair|clear|on|off]   Bluetooth (contract BL1, ble_link.h), USB only
//   imu, rot [auto|0|1|2|3]   screen rotation (contract O, rotation.h)
//   s     status      h  help
//
// Battery (contract BA, docs/decisions/0011): the PMU's battery level, read only, every
// cfg::kBatReadMs; "@bat <pct|-1> <0|1>" to the PC when it changes, every cfg::kBatReportMs
// and after the hello answer. In Bluetooth mode (the last heartbeat came over the BLE link,
// still connected) both screens show it at the top right: percent and a filled battery icon
// (contract BA2), with a bolt while charging.
//
// Buttons (contract B, 2026-11-16; short presses only): "+/KEY" volume up,
// "BOOT/-" volume down (down to off), "PWR" screen off. While the screen is
// dark any key only turns it on. Steps: off, 20, 30 ... 100 (tone.h kVolumeSteps;
// contract V 2026-11-18, codec volume 55..77).
// Sounds (contract S3): entering done, permission or notify plays a short
// clip (tone.h SoundPolicy), also while the screen is dark; never during demo
// or a `state` test.
//
// Usage screen (contract Q step Q3, docs/decisions/0005-usage-screen.md): a tap anywhere
// switches character <-> usage (usage_screen.h ScreenMode, drawn by usage_draw.h). It goes
// back by itself kUsageScreenMs after the last tap or key, at once when permission, notify
// or error is entered or a transfer starts, and on the power key. While it is open the pet
// stands still (no frame is decoded); on the way back it starts over in the scene of that
// moment. Sounds follow the scene as before. Touch: hal_touch (CST9220, its own INT and RST
// pins), read only after its interrupt; on a dark panel a tap only wakes, like a key.
//
// Pet pack (pet change contract 2026-11-11): when a valid pack (pet_pack.h)
// is on show, its frames replace the buddy strip; without one, or when it
// fails its checks, the ASCII buddy is drawn as before (pet_view.h).
// Step P3 (2026-11-12): the pack is the pet `pet use` sent, kept in flash
// (pet_store.h). While one is being received and stored the picture stands
// still and the usage row shows the progress (decision D7).
// The sleep persona is drawn from the pack at half brightness (decision
// 2026-11-11): Codex pets have no sleep row, so sleep is the still idle frame.
//
// Frame: canvas cleared, buddy strip copied at kScale with the burn-in shift,
// status text drawn for kTextShowMs after it changes, then one
// hal_display::push() (rule R2). After kBlankAfterMs without a valid heartbeat
// the panel shows black and nothing else is pushed until input returns.
#include "../buddy.h"
#include "demo.h"
#include "extras.h"
#include "hal_audio.h"
#include "hal_display.h"
#include "hal_i2c.h"
#include "hal_input.h"
#include "hal_power.h"
#include "hal_serial.h"
#include "hal_touch.h"
#include "app_config.h"
#include "persona.h"
#include "pet_view.h"
#include "rotation.h"
#include "sfx_player.h"
#include "status_cmds.h"
#include "status_input.h"
#include "status_render.h"
#include "status_state.h"
#include "tone.h"
#include "hal_sys.h"

// Upstream buddy.cpp draws into this sprite (`extern TFT_eSprite spr`,
// buddy.cpp:6). Its TFT_eSPI parent is the canvas.h class, which has no panel access.
static TFT_eSPI g_buddyTft;
TFT_eSprite spr(&g_buddyTft);

namespace status_app {
namespace {

testtone::SoundPolicy g_soundPolicy;

static_assert(testtone::kRate == hal_audio::kSampleRate, "the sounds are computed at the rate the codec plays");

// ---------------------------------------------------------------- sound
// Reads the PMU once (no write) and starts the audio path when the codec's
// analog rail is on. A rail that is off, or a PMU that does not answer,
// leaves audio off: smolino never switches a rail.
void audioBegin() {
  uint8_t reg90 = 0;
  bool railOn = false;
  if (!hal_i2c::begin()) {
    hal_serial::println("[audio] I2C begin FAILED");
  } else if (!hal_power::readRegister(pmu_core::reg::kLdoOnOff0, reg90)) {
    hal_serial::println("[audio] ALDO1 unknown: PMU reg=0x90 read FAILED");
  } else {
    railOn = (reg90 & pmu_core::kLdoAldo1Bit) != 0;
    hal_serial::printf("[audio] ALDO1 reg=0x90 0x%02X on=%d (read only)\n", reg90, railOn);
  }
  if (hal_audio::begin(railOn) != hal_audio::State::kReady) return;
  const size_t bytes = sfx_player::makeClips();
  extras::audioReady(hal_sys::millis());
  hal_serial::printf("[audio] clips %u bytes, volume %d (stored, codec %d), not muted\n", static_cast<unsigned>(bytes),
                extras::volume(), testtone::codecVolume(extras::volume()));
}

// The scene on show changed (or not): play its sound when the policy says so.
// Called every loop, also while the screen is dark. Nothing during demo and
// `state` tests.
void soundTick(app::Scene sc, uint32_t now, bool testing) {
  const int vol = extras::volume();
  const testtone::Clip c = g_soundPolicy.onScene(sc, now, extras::muted() || testing || vol == 0);
  if (c == testtone::Clip::kNone) return;
  const bool ok = sfx_player::play(c, testtone::codecVolume(vol));
  hal_serial::printf("[audio] scene %s -> clip %d %s\n", app::sceneName(sc), static_cast<int>(c), ok ? "playing" : "skipped");
}

// ---------------------------------------------------------------- loop() stages
// loop() runs them in this order: input, scene, dark or lit, draw.

// Serial lines, transfers, demo, keys, volume, the sound pack swap, touch and the IMU.
// Returns whether a pet or sound pack is being received or stored (the picture stands still).
bool inputTick(uint32_t now) {
  pollSerial(now);
  extras::xferTick(now);
  demo::tick(now, g_st.sm);
  buttonsTick(now);
  if (extras::inputTick(now)) g_st.display.forceFrame = true;
  // Receiving or storing a pet or sound pack: the picture stands still.
  const bool xfer = extras::transferActive();
  if (xfer != g_st.lastXfer) {
    // Started: show the progress row now. Over (stored, refused, timed out):
    // take the row away and let the character move again.
    g_st.lastXfer = xfer;
    redrawNow();
  }

  touchTick(now, xfer);
  if (rotation::tick(now)) g_st.display.forceFrame = true;
  return xfer;
}

// The state machine's persona and scene: sounds and the usage screen follow them; then a
// `state` test replaces what is drawn (`p`, `sc`). Returns whether a `state` test is on.
bool sceneTick(uint32_t now, bool xfer, app::Persona& p, app::Scene& sc) {
  p = g_st.sm.update(now);
  sc = g_st.sm.scene();
  const bool forced = g_st.forced.persona < app::kPersonaCount;
  soundTick(sc, now, forced || demo::active());   // the real scene, before a `state` test replaces it
  // Contract Q: the usage screen follows the real scene too (a `state` test does not close it).
  switch (g_st.screen.mode.update(sc, xfer, now)) {
    case app::ScreenMode::Back::kTimeout:  usageClosed("timeout"); break;
    case app::ScreenMode::Back::kScene:    usageClosed(app::sceneName(sc)); break;
    case app::ScreenMode::Back::kTransfer: usageClosed("transfer"); break;
    case app::ScreenMode::Back::kNone:     break;
  }
  const bool banner = g_st.screen.mode.doneBanner(now);
  if (banner != g_st.screen.lastBanner) {   // "done" appears or goes: draw it now
    g_st.screen.lastBanner = banner;
    g_st.display.forceFrame = true;
  }
  if (forced) {
    p = g_st.forced.persona;
    // The forced scene; kSceneNone for a forced persona that no scene was named for.
    sc = g_st.forced.scene;
  }
  if (p != g_st.display.lastPersona || sc != g_st.display.lastScene) {
    // One line per change: the scene word, then the persona that draws it.
    hal_serial::printf("[m3] persona %s scene %s\n", app::personaName(p), app::sceneName(sc));
    g_st.display.lastPersona = p;
    g_st.display.lastScene = sc;
    g_st.display.forceFrame = true;
  }
  return forced;
}

// Dark: the user's power key (until a key is pressed), or the blank timer.
// Never while a pet is being received: its progress row must stay visible.
// Returns true while the panel is dark (nothing is drawn); the first lit loop wakes it.
bool darkTick(uint32_t now, bool xfer, bool forced) {
  if (!xfer && (g_st.display.userDark || (!forced && g_st.sm.blank(now)))) {
    if (!g_st.display.blanked) {
      showBlack();
      g_st.display.blanked = true;
      hal_serial::println(g_st.display.userDark ? "[m3] blank (button)" : "[m3] blank (no heartbeat)");
      if (usageOpen()) {                  // the panel wakes on the character screen
        g_st.screen.mode.reset();
        usageClosed("blank");
      }
    }
    return true;
  }
  if (g_st.display.blanked) {
    g_st.display.blanked = false;
    redrawNow();
    pet_view::restart();
    hal_serial::println("[m3] wake");
  }
  return false;
}

}  // namespace

}  // namespace status_app

void setup() {
  using namespace status_app;
  hal_serial::begin(cfg::kRxQueue);   // RX queue for the line protocol, non-blocking TX (hal_serial.h)
  hal_serial::println("[m3] smolino M3: serial heartbeat -> ASCII buddy (no PMU writes)");

  g_st.display.ok = hal_display::begin(cfg::kBrightness);
  if (!g_st.display.ok) hal_serial::println("[m3] display FAILED");

  spr.setColorDepth(16);
  if (!spr.createSprite(cfg::kStripW, cfg::kStripH)) {
    hal_serial::println("[m3] buddy sprite FAILED");
  } else {
    spr.fillSprite(TFT_BLACK);
  }
  buddyInit();
  buddySetPeek(false);   // false -> 2x home-screen art (buddy.cpp buddySetPeek)
  pet_view::begin(extras::petLoader());   // the stored pet when there is one, else the built-in sprout
  hal_serial::printf("[m3] view %s\n", pet_view::viewName());
  audioBegin();          // after the display: a failure here must not keep the screen dark
  extras::begin();       // contract F1: the optional features' buffers and stores
  hal_input::begin();    // three GPIO inputs (0, 18, 16); no PMU access
  // Contract Q: the touch controller, on the I2C bus audioBegin() started (the bring-up
  // order: Wire first, then the controller's reset on its RST pin). It is read only; a
  // failure leaves the board as before, without the usage screen's tap.
  g_st.screen.touchOk = hal_touch::begin();
  if (!g_st.screen.touchOk) hal_serial::println("[m3] touch off: no tap (the `screen` command still works)");
  // Contract O: the accelerometer on the same bus, polled. A failure leaves the picture upright.
  rotation::begin();
  g_st.sm.begin(hal_sys::millis());
  extras::startLink();   // contract BL1: a second line link next to USB, if any; a failure leaves USB as it is
  hal_serial::printf("[m3] species %s, ink box x %d..%d y %d..%d, keep-out %d\n", buddySpeciesName(),
                cfg::kInkX0, cfg::kInkX1 - 1, cfg::kInkY0, cfg::kInkY1 - 1, cfg::kKeepOut);
  printHelp();
}

void loop() {
  using namespace status_app;
  const uint32_t now = hal_sys::millis();
  const bool xfer = inputTick(now);
  extras::loopTick(now);   // contract F1: e.g. the battery reads and the second link
  app::Persona p;
  app::Scene sc;
  const bool forced = sceneTick(now, xfer, p, sc);
  if (extras::takeoverTick(now)) {   // contract BL1: e.g. a pairing's passkey takes the whole panel
    hal_sys::delayMs(1);
    return;
  }
  if (darkTick(now, xfer, forced)) {
    hal_sys::delayMs(5);
    return;
  }
  drawTick(p, sc, now, xfer);
  hal_sys::delayMs(1);
}
