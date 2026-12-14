// smolino status app: the three keys (contract B) and the touch tap (contract Q)
// (refactoring R3, contract S12).
#pragma once
#include <stdint.h>

namespace status_app {

// Every key event since the last loop(): volume up / down, screen off, or wake.
void buttonsTick(uint32_t now);

// One touch report, when there is one; a tap switches screens or wakes. `xfer`: a pet or
// sound pack is coming in (the tap is ignored).
void touchTick(uint32_t now, bool xfer);

}  // namespace status_app
