// smolino screen rotation (contract O, docs/decisions/0006-auto-rotation.md), moved out of
// status_app.cpp in refactoring R3 without a change of behaviour.
//
// The accelerometer (hal_imu) is read every kImuReadMs, also while the panel is dark; the
// filter (orient.h) always follows the board. In auto (the default, step O2) a new side
// turns the picture (hal_display::setRotation()); `rot <n>` locks it until `rot auto` or a
// reset (not kept). A failed IMU leaves the picture upright; `rot` still works.
//
// Serial commands (status_app.cpp hands them over):
//   imu   the last accelerometer sample (g, sensor axes), the side it points to
//         (orient.h candidate, -1 none) and the rotation
//   rot [auto|0|1|2|3]   auto turns the picture to the side the board stands on; a number
//         locks that many 90-degree clockwise turns. `rot` alone prints it.
//
// Called from setup() / loop() only. "Draw again" is returned to the caller, which owns the
// frame timing.
#pragma once
#include <stdint.h>

namespace rotation {

// The accelerometer on the I2C bus that is already up; prints "[m3] imu off ..." on a failure.
void begin();

// One read when kImuReadMs has passed. True: the picture was turned, push a frame.
bool tick(uint32_t now);

// `imu`: prints the last sample.
void printImu(uint32_t now);

// `rot`, `rot auto` or `rot <...>` (the whole line). The caller has checked that the line is
// "rot" or starts with "rot ": line[3] and line + 4 are read without a length check.
// False: the argument was refused (the usage line is printed). `redraw`: set true when the
// picture was turned.
bool command(const char* line, bool& redraw);

// The "[state] imu=..." line of `s`.
void printStatus();

}  // namespace rotation
