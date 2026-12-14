// smolino status view helpers (see status_view.h). No Arduino headers: this
// file is also built by env native-test.
#include "status_view.h"

#include <stdio.h>
#include <string.h>


namespace app {

// ================================================================ TextGate
bool TextGate::visible(const char* name, const char* msg, uint32_t now) {
  char cur[sizeof(last_)];
  size_t n = 0;
  for (const char* p = name; p && *p && n < cfg::kNameMaxChars; p++) cur[n++] = *p;
  cur[n++] = '\n';
  for (const char* p = msg; p && *p && n + 1 < sizeof(cur); p++) cur[n++] = *p;
  cur[n] = '\0';
  if (!seen_ || strcmp(cur, last_) != 0) {
    memcpy(last_, cur, n + 1);
    seen_ = true;
    changedMs_ = now;
  }
  return (now - changedMs_) < cfg::kTextShowMs;
}

// ================================================================ usage row
namespace {

// "<key> <pct>% <left>" into dst (cap >= 16); returns the length.
size_t formatWindow(const char* key, const UsageWindow& w, char* dst, size_t cap) {
  char left[8];
  const unsigned min = w.min;
  if (min < 600) {
    snprintf(left, sizeof(left), "%u:%02u", min / 60, min % 60);
  } else if (min < 1440) {
    snprintf(left, sizeof(left), "%uh", min / 60);
  } else {
    snprintf(left, sizeof(left), "%ud", min / 1440);
  }
  const int n = snprintf(dst, cap, "%s %u%% %s", key, static_cast<unsigned>(w.pct), left);
  return n < 0 ? 0 : (static_cast<size_t>(n) < cap ? static_cast<size_t>(n) : cap - 1);
}

}  // namespace

size_t formatUsage(const Snapshot& s, char* out, size_t cap) {
  if (out == nullptr || cap == 0) return 0;
  out[0] = '\0';
  char part[cfg::kUsageWindows][16];
  size_t len[cfg::kUsageWindows] = {};
  int count = 0;
  size_t total = 0;
  for (int i = 0; i < cfg::kUsageWindows; i++) {
    if (!s.usage[i].has) continue;
    len[count] = formatWindow(usageKey(i), s.usage[i], part[count], sizeof(part[count]));
    total += len[count];
    count++;
  }
  if (count == 0) return 0;
  const char* sep = (total + 2 * (count - 1) <= static_cast<size_t>(cfg::kUsageMaxChars)) ? "  " : " ";
  size_t n = 0;
  for (int i = 0; i < count; i++) {
    const char* pieces[2] = {i > 0 ? sep : "", part[i]};
    for (const char* p : pieces) {
      for (; *p && n + 1 < cap && n < static_cast<size_t>(cfg::kUsageMaxChars); p++) out[n++] = *p;
    }
  }
  out[n] = '\0';
  return n;
}

bool UsageGate::visible(const Snapshot& s, uint32_t now) {
  bool any = false;
  bool changed = !seen_;
  for (int i = 0; i < cfg::kUsageWindows; i++) {
    const UsageWindow& w = s.usage[i];
    any = any || w.has;
    if (w.has != has_[i] || (w.has && w.pct != pct_[i])) changed = true;
  }
  if (changed) {
    for (int i = 0; i < cfg::kUsageWindows; i++) {
      has_[i] = s.usage[i].has;
      pct_[i] = s.usage[i].has ? s.usage[i].pct : 0;
    }
    seen_ = true;
    changedMs_ = now;
  }
  if (!any) return false;
  return (now - changedMs_) < cfg::kUsageShowMs || (now % cfg::kUsageEveryMs) < cfg::kUsageShowMs;
}

// ================================================================ shift
Offset shiftOffset(uint32_t now) {
  static const int8_t kSteps[9][2] = {
      {0, 0}, {1, 0}, {1, 1}, {0, 1}, {-1, 1}, {-1, 0}, {-1, -1}, {0, -1}, {1, -1}};
  const uint32_t i = (now / cfg::kShiftPeriodMs) % 9;
  return Offset{kSteps[i][0] * cfg::kShiftMaxPx, kSteps[i][1] * cfg::kShiftMaxPx};
}

// ================================================================ buttons
ButtonAction buttonAction(Key key, bool pressed, bool screenDark) {
  if (!pressed) return ButtonAction::kNone;
  if (key != Key::kMinus && key != Key::kPlus && key != Key::kPower) return ButtonAction::kNone;
  if (screenDark) return ButtonAction::kWake;
  switch (key) {
    case Key::kPlus:  return ButtonAction::kVolumeUp;
    case Key::kMinus: return ButtonAction::kVolumeDown;
    case Key::kPower: return ButtonAction::kScreenOff;
  }
  return ButtonAction::kNone;
}

// ================================================================ pet views
PetView bootPetView(bool storedOk, bool builtinOk) {
  if (storedOk) return PetView::kStored;
  if (builtinOk) return PetView::kBuiltin;
  return PetView::kBuddy;
}

PetView usablePetView(PetView want, bool storedOk, bool builtinOk) {
  if (want == PetView::kStored && storedOk) return want;
  if (want == PetView::kBuiltin && builtinOk) return want;
  return bootPetView(storedOk, builtinOk);
}

PetView nextPetView(PetView cur, bool storedOk, bool builtinOk) {
  if (storedOk && builtinOk) return cur == PetView::kStored ? PetView::kBuiltin : PetView::kStored;
  return bootPetView(storedOk, builtinOk);
}

}  // namespace app
