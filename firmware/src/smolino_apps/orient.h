// smolino: which way up the board stands, from the accelerometer (contract O step O2,
// docs/decisions/0006-auto-rotation.md). Plain C++, host-tested in test/test_orient.
//
// The answer is a quarter turn for hal_display::setRotation(): the picture is turned that
// many times 90 degrees clockwise. Axis to quarter was measured on the board (0006 B3,
// 2026-11-23): gravity on +Y -> 0 (buttons up), +X -> 1 (buttons left), -X -> 3 (buttons
// right); -Y -> 2 (buttons down) follows from the other three [weak, checked in B4].
#pragma once
#include <stdint.h>

namespace app {

// The `rot <n>` argument (status_app.cpp): exactly one digit 0..3 -> that quarter, else -1.
int parseQuarter(const char* arg);

class OrientFilter {
 public:
  // The quarter one sample points to, or -1: one of X/Y carries at least kOrientOnG, the
  // other at most kOrientOffG, and the whole vector is kOrientMagMinG..kOrientMagMaxG (not
  // being shaken). Lying flat (gravity on Z) and steep tilts between two sides give -1.
  static int candidate(float ax, float ay, float az);

  // One sample at `now` (ms). Returns the new quarter when it changes, else -1. A quarter is
  // taken once the same candidate has held for kOrientHoldMs; a sample with no candidate
  // keeps the current quarter and starts the hold over.
  int update(float ax, float ay, float az, uint32_t now);

  // The quarter last taken, or -1 before the first.
  int current() const { return current_; }

 private:
  int current_ = -1;
  int pending_ = -1;
  uint32_t pendingSinceMs_ = 0;
};

}  // namespace app
