// smolino demo mode, moved out of status_app.cpp in refactoring R3 without a change of
// behaviour.
//
// Serial command (status_app.cpp hands it over):
//   demo  toggle demo: 10 scenarios, one per scene, kDemoStepMs (8 s) each, fed to the state
//         machine as heartbeats; live heartbeats are ignored meanwhile (status_app.cpp).
//
// Called from loop() only.
#pragma once
#include <stdint.h>

#include "persona.h"

namespace demo {

bool active();

// `demo`: on from the first scenario, or off; prints "[m3] demo on|off".
void toggle(uint32_t now);

// While on: the next scenario into `sm` when its time has come.
void tick(uint32_t now, app::StateMachine& sm);

}  // namespace demo
