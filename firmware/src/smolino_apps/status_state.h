// smolino status app: the state its parts share (refactoring R3, contract S10).
//
// status_app.cpp (boot order, loop() stages), status_cmds.cpp (serial lines),
// status_input.cpp (keys, tap) and status_render.cpp (frames) read and write this one
// instance; before R3 these were the globals of status_app.cpp. Module state that only one
// part needs stays in that module (demo, rotation, sfx_player, pet_view).
//
// Who writes what (read by everyone):
//   sm, reader, counters        serial lines (status_cmds), keys and tap (poke, presses)
//   display.blanked, userDark   loop() dark stage; keys, tap and `screen usage` wake
//   display.forceFrame          anyone who needs a frame now; drawTick() clears it
//   display.last*               loop() scene stage and drawTick() (frame timing)
//   forced                      `state` (status_cmds)
//   lastXfer                    loop() input stage (extras::transferActive())
//   screen                      the usage screen: tap, keys, `screen`, loop() stages
// The optional features keep their own state behind extras.h (contract F1).
//
// Called from setup() / loop() only.
#pragma once
#include <stdint.h>

#include "heartbeat.h"
#include "persona.h"
#include "status_view.h"
#include "usage_screen.h"

namespace status_app {

struct Counters {
  uint32_t hbOk, hbRejected, hbIgnoredDemo, cmds, unknownCmds;
  uint32_t buttonPresses;
  uint32_t touchReports;
  uint32_t taps;
};

// The panel and the frame.
struct Display {
  uint32_t lastFrameMs = 0;
  uint32_t lastPushUs = 0;
  uint32_t lastComposeUs = 0;
  app::Persona lastPersona = app::kPersonaCount;
  app::Scene   lastScene = app::kSceneNone;
  bool ok = false;
  bool blanked = false;
  bool forceFrame = true;
  // The user turned the screen off with the power key; only a key turns it on again.
  bool userDark = false;
};

// Usage screen (contract Q).
struct Screen {
  app::TapDetector tap;
  app::ScreenMode  mode;
  const char* back = "-";   // why the usage screen last closed (status line)
  bool touchOk = false;
  bool lastBanner = false;  // mode.doneBanner() at the last loop()
};

// The `state` test command.
struct Forced {
  app::Persona persona = app::kPersonaCount;   // kPersonaCount = follow the state machine
  app::Scene   scene = app::kSceneNone;        // `state <scene>`; kSceneNone = not forced
};

struct State {
  app::LineReader   reader;
  app::StateMachine sm;
  app::TextGate     text;
  app::UsageGate    usage;
  Counters counters = {};
  Display  display;
  Screen   screen;
  Forced   forced;
  bool     lastXfer = false;   // extras::transferActive() at the last loop()
};

extern State g_st;

bool usageOpen();

// The character changed or must be drawn again: the buddy redraws its strip
// and the next loop() pushes a frame without waiting for the frame time.
void redrawNow();

// The usage screen has closed (screen.mode already says character) / has opened.
void usageClosed(const char* why);
void usageOpened(const char* why);

}  // namespace status_app
