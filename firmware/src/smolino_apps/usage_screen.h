// smolino usage screen logic (contract Q, docs/decisions/0005-usage-screen.md) — which screen
// is on show and the text of the usage screen. Plain C++ (no Arduino, no drawing),
// host-tested in test/test_usage_screen. Times are millis() values passed in by the caller;
// unsigned differences, wrap-safe.
//
//   TapDetector    touch reports -> taps (the first report after kTapQuietMs of quiet)
//   ScreenMode     character <-> usage: tap, auto return, scene interrupts, done banner
//   format*        rows of the usage screen, each at most kUsageMaxChars characters
//   bar helpers    filled width, pace mark and colour level of a window's bar
//   composeUsage   all of the above for one frame of the usage screen (UsageView)
#pragma once
#include <stddef.h>
#include <stdint.h>

#include "heartbeat.h"
#include "app_config.h"

namespace app {

// hal_touch::poll() reads the controller only after its interrupt, and whether it also
// interrupts when the finger lifts is not known [unconfirmed], so a tap is decided at the
// press: a report that says "touched" after kTapQuietMs without any report. Holding or
// dragging (reports keep coming) is one tap.
class TapDetector {
 public:
  // One report from the controller. True when it is a tap.
  bool onReport(bool touched, uint32_t now);

 private:
  bool     seen_ = false;
  uint32_t lastMs_ = 0;
};

enum class Screen : uint8_t { kCharacter, kUsage };

class ScreenMode {
 public:
  enum class Tap : uint8_t { kWake, kToUsage, kToCharacter, kIgnored };
  enum class Back : uint8_t { kNone, kTimeout, kScene, kTransfer };

  // A tap. dark: the panel is black (blank timer or the power key) -> only wakes it, and the
  // character screen is what wakes. transfer: a pet or sound pack is being received -> the
  // usage screen does not open (the progress row must stay in view).
  Tap onTap(bool dark, bool transfer, uint32_t now);
  // A button press: on the usage screen it restarts the auto return time.
  void onKey(uint32_t now);
  // Back to the character screen without a reason to report (the power key, a wake).
  void reset();
  // Every loop, with the scene the state machine works out (not a `state` test). Returns
  // why the usage screen closed in this call, or kNone. The scene is followed on both
  // screens, so a scene that was already on show when the usage screen opened does not
  // close it; entering permission, notify or error does, entering done shows the banner.
  Back update(Scene sc, bool transfer, uint32_t now);
  Screen screen() const { return screen_; }
  bool doneBanner(uint32_t now) const;

 private:
  Screen   screen_ = Screen::kCharacter;
  Scene    lastScene_ = kSceneNone;
  uint32_t inputMs_ = 0;
  bool     banner_ = false;
  uint32_t bannerMs_ = 0;
};

// The age of the usage numbers now (seconds): the heartbeat's "age" plus the time since that
// heartbeat came. False when it is not known (no "q" age, no heartbeat yet).
bool usageAgeS(const Snapshot& s, bool hadHeartbeat, uint32_t lastHbMs, uint32_t now, uint32_t& ageS);

// The header row's right part: "now", "3m ago", "stale 45m", "stale 2h", "age ?", or, when
// the PC is gone, "PC off 12m" (since the last heartbeat) or "PC off" (never one). `stale`
// is set when the numbers should be dimmed (stale or PC off). Returns the length.
size_t formatFreshness(char* out, size_t cap, bool connected, bool hadHeartbeat, uint32_t lastHbMs,
                       bool ageKnown, uint32_t ageS, uint32_t now, bool& stale);

// Minutes until a window resets now: the heartbeat's "min" less the minutes since that
// heartbeat came (the board counts on while the PC is gone). 0 at the earliest.
uint16_t minutesLeft(const UsageWindow& w, uint32_t lastHbMs, uint32_t now);

// "resets 2:14" (below 10 h), "resets 14h" (below a day), "resets 3d 4h", "resets now" (0).
size_t formatReset(char* out, size_t cap, uint16_t min);

// The big number: "47%", or "--" for a window that is not known.
size_t formatPercent(char* out, size_t cap, const UsageWindow& w);

// "ctx 61%  Opus 5.5"; "ctx --" without a percent; the model only when known.
size_t formatContext(char* out, size_t cap, const Quick& q);

// "sess 2  run 1  wait 0  sub 1": two spaces between parts, one when two do not fit, and
// parts dropped from the end when even that does not fit kUsageMaxChars.
size_t formatSessions(char* out, size_t cap, const Snapshot& s);

// "Bash 41  Edit 18  Read 12", same fitting rule; "" when no tool ran today.
size_t formatTools(char* out, size_t cap, const Quick& q);

// Bar of `widthPx`: the filled part (rounded down), and the pace mark, the share of the
// window already gone, from the minutes left (kUsageWindowMin), in 0..widthPx.
int barFillPx(uint8_t pct, int widthPx);
int pacePx(int window, uint16_t minLeft, int widthPx);
// 0 below 70 %, 1 for 70..89 %, 2 from 90 %.
int barLevel(uint8_t pct);

// ================================================================ the whole screen (step Q3)
// Everything the usage screen shows, worked out without drawing; usage_draw.cpp paints it.
struct UsageWindowView {
  bool has;                              // false: "--", an empty bar, no reset row
  char pct[8];                           // "47%" or "--"
  char reset[cfg::kUsageMaxChars + 1];   // "resets 2:14", "" when the window is not known
  int  fillPx;                           // 0..kUsBarInnerW
  int  pacePx;                           // 0..kUsBarInnerW
  int  level;                            // barLevel()
};

struct UsageView {
  char left[cfg::kUsageMaxChars + 1];    // header: the volume text, else "done", else "USAGE"
  char right[cfg::kUsageMaxChars + 1];   // formatFreshness(); "" when it does not fit beside left
  bool banner;                           // left is the volume text or "done" (drawn brighter)
  bool dim;                             // stale numbers or PC off: numbers and bars drawn grey
  bool anyWindow;                        // false: "no usage data" instead of the two blocks
  UsageWindowView win[cfg::kUsageWindows];
  char ctx[cfg::kUsageMaxChars + 1];
  char sessions[cfg::kUsageMaxChars + 1];
  char tools[cfg::kUsageMaxChars + 1];
};

// What the PC and the board know now. volumeText: the "vol N" text while it is shown, else
// null. doneBanner: ScreenMode::doneBanner(). The header's left and right parts together
// with one space between are at most kUsageMaxChars; the right part is left out otherwise.
void composeUsage(UsageView& v, const Snapshot& s, bool connected, bool hadHeartbeat, uint32_t lastHbMs,
                  const char* volumeText, bool doneBanner, uint32_t now);

}  // namespace app
