// smolino status app: the serial lines (heartbeats, transfers, commands) (refactoring R3,
// contract S11; transfers and their steps are extras since contract F1). The commands are listed in the
// status_app.cpp header comment; each prints its own answers.
#pragma once
#include <stdint.h>

namespace status_app {

// Reads every byte waiting on USB serial; each complete line is handled at once.
void pollSerial(uint32_t now);

// The `h` answer (also printed once at boot).
void printHelp();

}  // namespace status_app
