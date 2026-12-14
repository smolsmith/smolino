// smolino usage screen logic (see usage_screen.h). No Arduino headers: this file is also
// built by env native-test.
#include "usage_screen.h"

#include <stdio.h>
#include <string.h>

namespace app {

// ================================================================ taps
bool TapDetector::onReport(bool touched, uint32_t now) {
  const bool quiet = !seen_ || (now - lastMs_) >= cfg::kTapQuietMs;
  seen_ = true;
  lastMs_ = now;
  return touched && quiet;
}

// ================================================================ screen
ScreenMode::Tap ScreenMode::onTap(bool dark, bool transfer, uint32_t now) {
  if (dark) {
    reset();
    return Tap::kWake;
  }
  if (screen_ == Screen::kUsage) {
    reset();
    return Tap::kToCharacter;
  }
  if (transfer) return Tap::kIgnored;
  screen_ = Screen::kUsage;
  inputMs_ = now;
  banner_ = false;
  return Tap::kToUsage;
}

void ScreenMode::onKey(uint32_t now) {
  if (screen_ == Screen::kUsage) inputMs_ = now;
}

void ScreenMode::reset() {
  screen_ = Screen::kCharacter;
  banner_ = false;
}

ScreenMode::Back ScreenMode::update(Scene sc, bool transfer, uint32_t now) {
  const bool entered = sc != lastScene_;
  lastScene_ = sc;
  if (screen_ != Screen::kUsage) return Back::kNone;
  Back why = Back::kNone;
  if (transfer) {
    why = Back::kTransfer;
  } else if (entered && (sc == kScPermission || sc == kScNotify || sc == kScError)) {
    why = Back::kScene;
  } else if ((now - inputMs_) >= cfg::kUsageScreenMs) {
    why = Back::kTimeout;
  }
  if (why != Back::kNone) {
    reset();
    return why;
  }
  if (entered && sc == kScDone) {
    banner_ = true;
    bannerMs_ = now;
  }
  return Back::kNone;
}

bool ScreenMode::doneBanner(uint32_t now) const {
  return screen_ == Screen::kUsage && banner_ && (now - bannerMs_) < cfg::kDoneBannerMs;
}

// ================================================================ text
namespace {

// snprintf into out; "" and 0 when it does not fit.
size_t put(char* out, size_t cap, int n) {
  if (cap == 0) return 0;
  if (n < 0 || static_cast<size_t>(n) >= cap) {
    out[0] = '\0';
    return 0;
  }
  return static_cast<size_t>(n);
}

// "12m" below an hour, else "3h" (rounded down).
int duration(char* out, size_t cap, uint32_t s) {
  return s < 3600 ? snprintf(out, cap, "%lum", (unsigned long)(s / 60)) : snprintf(out, cap, "%luh", (unsigned long)(s / 3600));
}

// Joins `parts` with two spaces, or one when two do not fit kUsageMaxChars; drops parts from
// the end until it fits. The result also fits `cap`.
size_t joinFit(char* out, size_t cap, const char parts[][cfg::kUsageMaxChars + 1], int count) {
  if (cap == 0) return 0;
  out[0] = '\0';
  for (int n = count; n > 0; n--) {
    for (int gap = 2; gap >= 1; gap--) {
      size_t len = 0;
      for (int i = 0; i < n; i++) len += strlen(parts[i]) + (i > 0 ? gap : 0);
      if (len > static_cast<size_t>(cfg::kUsageMaxChars) || len >= cap) continue;
      size_t at = 0;
      for (int i = 0; i < n; i++) {
        if (i > 0) for (int g = 0; g < gap; g++) out[at++] = ' ';
        const size_t l = strlen(parts[i]);
        memcpy(out + at, parts[i], l);
        at += l;
      }
      out[at] = '\0';
      return at;
    }
  }
  return 0;
}

}  // namespace

bool usageAgeS(const Snapshot& s, bool hadHeartbeat, uint32_t lastHbMs, uint32_t now, uint32_t& ageS) {
  if (!hadHeartbeat || !s.q.hasAge) return false;
  const uint32_t since = (now - lastHbMs) / 1000;
  const uint32_t a = s.q.age + since;
  ageS = a < s.q.age ? UINT32_MAX : a;   // no wrap
  return true;
}

size_t formatFreshness(char* out, size_t cap, bool connected, bool hadHeartbeat, uint32_t lastHbMs,
                       bool ageKnown, uint32_t ageS, uint32_t now, bool& stale) {
  char d[12];
  if (!connected) {
    stale = true;
    if (!hadHeartbeat) return put(out, cap, snprintf(out, cap, "PC off"));
    duration(d, sizeof(d), (now - lastHbMs) / 1000);
    return put(out, cap, snprintf(out, cap, "PC off %s", d));
  }
  if (!ageKnown) {
    stale = false;
    return put(out, cap, snprintf(out, cap, "age ?"));
  }
  stale = ageS >= cfg::kUsageStaleS;
  if (ageS < cfg::kUsageFreshS) return put(out, cap, snprintf(out, cap, "now"));
  duration(d, sizeof(d), ageS);
  return put(out, cap, snprintf(out, cap, stale ? "stale %s" : "%s ago", d));
}

uint16_t minutesLeft(const UsageWindow& w, uint32_t lastHbMs, uint32_t now) {
  const uint32_t gone = (now - lastHbMs) / 60000;
  return gone >= w.min ? 0 : static_cast<uint16_t>(w.min - gone);
}

size_t formatReset(char* out, size_t cap, uint16_t min) {
  if (min == 0) return put(out, cap, snprintf(out, cap, "resets now"));
  if (min < 600) return put(out, cap, snprintf(out, cap, "resets %u:%02u", min / 60u, min % 60u));
  if (min < 1440) return put(out, cap, snprintf(out, cap, "resets %uh", min / 60u));
  return put(out, cap, snprintf(out, cap, "resets %ud %uh", min / 1440u, (min % 1440u) / 60u));
}

size_t formatPercent(char* out, size_t cap, const UsageWindow& w) {
  return w.has ? put(out, cap, snprintf(out, cap, "%u%%", w.pct)) : put(out, cap, snprintf(out, cap, "--"));
}

size_t formatContext(char* out, size_t cap, const Quick& q) {
  char pct[8];
  if (q.hasCtx) snprintf(pct, sizeof(pct), "%u%%", q.ctx); else snprintf(pct, sizeof(pct), "--");
  if (q.mdl[0] == '\0') return put(out, cap, snprintf(out, cap, "ctx %s", pct));
  return put(out, cap, snprintf(out, cap, "ctx %s  %s", pct, q.mdl));
}

size_t formatSessions(char* out, size_t cap, const Snapshot& s) {
  char parts[4][cfg::kUsageMaxChars + 1];
  snprintf(parts[0], sizeof(parts[0]), "sess %u", s.total);
  snprintf(parts[1], sizeof(parts[1]), "run %u", s.running);
  snprintf(parts[2], sizeof(parts[2]), "wait %u", s.waiting);
  snprintf(parts[3], sizeof(parts[3]), "sub %u", s.sub);
  return joinFit(out, cap, parts, 4);
}

size_t formatTools(char* out, size_t cap, const Quick& q) {
  char parts[cfg::kToolTop][cfg::kUsageMaxChars + 1];
  const int n = q.tools <= cfg::kToolTop ? q.tools : cfg::kToolTop;
  for (int i = 0; i < n; i++) snprintf(parts[i], sizeof(parts[i]), "%s %u", q.toolName[i], q.toolCount[i]);
  if (n == 0) {
    if (cap > 0) out[0] = '\0';
    return 0;
  }
  return joinFit(out, cap, parts, n);
}

// ================================================================ bars
int barFillPx(uint8_t pct, int widthPx) {
  if (widthPx <= 0) return 0;
  const int p = pct > 100 ? 100 : pct;
  return p * widthPx / 100;
}

int pacePx(int window, uint16_t minLeft, int widthPx) {
  if (window < 0 || window >= cfg::kUsageWindows || widthPx <= 0) return 0;
  const uint32_t len = cfg::kUsageWindowMin[window];
  const uint32_t left = minLeft > len ? len : minLeft;
  return static_cast<int>((len - left) * static_cast<uint32_t>(widthPx) / len);
}

int barLevel(uint8_t pct) { return pct >= 90 ? 2 : pct >= 70 ? 1 : 0; }

// ================================================================ the whole screen
void composeUsage(UsageView& v, const Snapshot& s, bool connected, bool hadHeartbeat, uint32_t lastHbMs,
                  const char* volumeText, bool doneBanner, uint32_t now) {
  memset(&v, 0, sizeof(v));
  const char* left = volumeText ? volumeText : doneBanner ? "done" : "USAGE";
  snprintf(v.left, sizeof(v.left), "%s", left);   // cut to kUsageMaxChars
  v.banner = volumeText || doneBanner;

  uint32_t ageS = 0;
  const bool ageKnown = usageAgeS(s, hadHeartbeat, lastHbMs, now, ageS);
  bool stale = false;
  formatFreshness(v.right, sizeof(v.right), connected, hadHeartbeat, lastHbMs, ageKnown, ageS, now, stale);
  if (strlen(v.left) + 1 + strlen(v.right) > static_cast<size_t>(cfg::kUsageMaxChars)) v.right[0] = '\0';
  v.dim = stale;

  for (int i = 0; i < cfg::kUsageWindows; i++) {
    const UsageWindow& w = s.usage[i];
    UsageWindowView& o = v.win[i];
    o.has = w.has;
    formatPercent(o.pct, sizeof(o.pct), w);
    if (!w.has) continue;
    v.anyWindow = true;
    const uint16_t minLeft = minutesLeft(w, lastHbMs, now);
    formatReset(o.reset, sizeof(o.reset), minLeft);
    o.fillPx = barFillPx(w.pct, cfg::kUsBarInnerW);
    o.pacePx = pacePx(i, minLeft, cfg::kUsBarInnerW);
    o.level = barLevel(w.pct);
  }
  formatContext(v.ctx, sizeof(v.ctx), s.q);
  formatSessions(v.sessions, sizeof(v.sessions), s);
  formatTools(v.tools, sizeof(v.tools), s.q);
}

}  // namespace app
