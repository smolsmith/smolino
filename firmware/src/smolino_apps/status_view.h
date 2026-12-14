// smolino status view helpers — what is drawn around the character and when,
// plain C++ (no Arduino, no drawing), host-tested in test/test_app_logic. Times
// are millis() values passed in by the caller; unsigned differences, wrap-safe.
//
//   TextGate        status text visible for kTextShowMs after it changes
//   formatUsage     usage windows -> one row of text (M5)
//   UsageGate       when the usage row is drawn (M5, decision D2 (b))
//   shiftOffset     burn-in pixel shift
//   buttonAction    what a button press does (contract B, 2026-11-16)
//   PetView         which character is on show (contract BS, 2026-12-05)
#pragma once
#include <stddef.h>
#include <stdint.h>

#include "heartbeat.h"
#include "app_config.h"

namespace app {

class TextGate {
 public:
  // Returns true while the text (name + msg) is within kTextShowMs of its last change.
  bool visible(const char* name, const char* msg, uint32_t now);

 private:
  char     last_[cfg::kNameMaxChars + 1 + cfg::kMsgMaxChars + 1] = {};
  bool     seen_ = false;
  uint32_t changedMs_ = 0;
};

// Writes the usage row, e.g. "5h 24% 2:14  7d 41% 3d", into out (NUL-terminated,
// at most kUsageMaxChars characters). Per window: "<key> <pct>% <left>", where
// <left> is "H:MM" below 10 h, "<h>h" below 1 day, else "<d>d" (all rounded
// down). Windows are joined by two spaces, or one if two would not fit. Empty
// string when no window is present. Returns the length.
size_t formatUsage(const Snapshot& s, char* out, size_t cap);

class UsageGate {
 public:
  // True while the usage row should be drawn: some window is present, and
  // either now is within kUsageShowMs of a percent change (or of the first
  // call), or within the first kUsageShowMs of a kUsageEveryMs period.
  // A change of the minute countdown alone is not a change.
  bool visible(const Snapshot& s, uint32_t now);

 private:
  bool     seen_ = false;
  bool     has_[cfg::kUsageWindows] = {};
  uint8_t  pct_[cfg::kUsageWindows] = {};
  uint32_t changedMs_ = 0;
};

struct Offset { int dx; int dy; };
// Cycles through 9 positions (centre and the 8 neighbours at kShiftMaxPx),
// one step every kShiftPeriodMs. |dx|, |dy| <= kShiftMaxPx always.
Offset shiftOffset(uint32_t now);

// The three buttons, in hal_input::Button order (status_app.cpp static_asserts
// it): "BOOT/-", "+/KEY", "PWR".
enum class Key : uint8_t { kMinus = 0, kPlus = 1, kPower = 2 };
enum class ButtonAction : uint8_t { kNone, kWake, kVolumeUp, kVolumeDown, kScreenOff };
// Contract B (2026-11-16). Only a press does something; a release, and a key
// outside the enum, do nothing. While the screen is dark every key only wakes
// it (the volume does not change on that press). Lit: "+" volume up, "-"
// volume down, power = screen off. There is no long press and no combination.
ButtonAction buttonAction(Key key, bool pressed, bool screenDark);

// Contract BS (2026-12-05): the character views of pet_view.h. kStored is the pet
// `pet use` stored on the board, kBuiltin the sprout pack in the firmware image, kBuddy
// the upstream ASCII buddy. A pack view is usable when its pack passed Pack::open().
enum class PetView : uint8_t { kStored = 0, kBuiltin = 1, kBuddy = 2 };
constexpr size_t kPetViewCount = 3;
// What to show when nothing else was asked for (boot, the stored pet deleted or rejected):
// the stored pet, else the built-in sprout, else the buddy.
PetView bootPetView(bool storedOk, bool builtinOk);
// `want` when it is a usable pack view, else bootPetView(). The buddy is never kept by
// asking for it while a pack is usable: it is only the last fallback.
PetView usablePetView(PetView want, bool storedOk, bool builtinOk);
// The serial `pet` command: the other usable pack (stored <-> built-in); with one usable
// pack, that one; with none, the buddy. The buddy is not in the cycle.
PetView nextPetView(PetView cur, bool storedOk, bool builtinOk);

}  // namespace app
