// smolino status app: the frames (refactoring R3, contract S12). Character frame: canvas
// cleared, the pet or the buddy strip at kScale with the burn-in shift, the name and msg rows
// for kTextShowMs after they change, the usage or transfer progress row, then one
// hal_display::push() (rule R2). Usage screen: usage_draw.h.
#pragma once
#include <stdint.h>

#include "heartbeat.h"
#include "persona.h"

namespace status_app {

// The panel black (one push).
void showBlack();

// One animation step, then a frame when one is due. `xfer`: a transfer is running (no
// animation, the progress row every kPetProgressMs).
void drawTick(app::Persona p, app::Scene sc, uint32_t now, bool xfer);

}  // namespace status_app
