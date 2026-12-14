// Contract Q (host): usage screen logic and the heartbeat "q" (docs/decisions/0005-usage-screen.md).
//   F1  q parser: kept when right, dropped alone when wrong, the rest of the line still taken
//   F3  ScreenMode: tap, wake, auto return, scene interrupts, done banner, transfer
//   F4  TapDetector: a report after kTapQuietMs of quiet, once per touch
//   F5  rows: age, reset, percent, context, sessions, tools (<= kUsageMaxChars), bars
//   F6  composeUsage (step Q3): header priority and fit, missing windows, stale, PC off
// The shared vectors (test/vectors/heartbeat.jsonl) are checked in test_app_logic.
// Forbidden: a bad q rejecting the line or changing the state; a byte outside 0x20-0x7E kept;
// a tap opening the usage screen on a dark panel or during a transfer; the usage screen
// staying open past kUsageScreenMs or through permission / notify / error; a row longer
// than kUsageMaxChars.
#include <stdio.h>
#include <string.h>
#include <unity.h>

#include <string>

#include "app_config.h"
#include "heartbeat.h"
#include "usage_screen.h"

using namespace app;

void setUp() {}
void tearDown() {}

static const std::string kHead =
    "{\"total\":2,\"running\":1,\"waiting\":1,\"completed\":false,\"msg\":\"approve: Bash\",\"st\":\"permission\",\"sub\":0";

static bool parseQ(const std::string& q, Snapshot& s) {
  const std::string line = kHead + ",\"q\":" + q + "}";
  return parseHeartbeat(line.data(), line.size(), s);
}

static bool emptyQ(const Quick& q) { return !q.hasAge && !q.hasCtx && q.mdl[0] == '\0' && q.tools == 0; }

void test_q_kept() {
  Snapshot s;
  TEST_ASSERT_TRUE(parseQ("{\"age\":37,\"ctx\":61,\"mdl\":\"Opus 5.5\",\"tl\":[[\"Bash\",41],[\"Edit\",18]]}", s));
  TEST_ASSERT_TRUE(s.q.hasAge);
  TEST_ASSERT_EQUAL_UINT32(37, s.q.age);
  TEST_ASSERT_TRUE(s.q.hasCtx);
  TEST_ASSERT_EQUAL(61, s.q.ctx);
  TEST_ASSERT_EQUAL_STRING("Opus 5.5", s.q.mdl);
  TEST_ASSERT_EQUAL(2, s.q.tools);
  TEST_ASSERT_EQUAL_STRING("Edit", s.q.toolName[1]);
  TEST_ASSERT_EQUAL(18, s.q.toolCount[1]);
  TEST_ASSERT_TRUE(parseQ("{}", s));
  TEST_ASSERT_TRUE(emptyQ(s.q));
  TEST_ASSERT_TRUE(parseQ("{\"tl\":[]}", s));
  TEST_ASSERT_TRUE(emptyQ(s.q));
  TEST_ASSERT_TRUE(parseQ("null", s));
  TEST_ASSERT_TRUE(emptyQ(s.q));
  TEST_ASSERT_TRUE(parseQ("{\"age\":86400,\"ctx\":0,\"mdl\":\"123456789012\",\"tl\":[[\"Notebook\",65535]]}", s));
  TEST_ASSERT_EQUAL_UINT32(86400, s.q.age);
  TEST_ASSERT_EQUAL_STRING("123456789012", s.q.mdl);
  TEST_ASSERT_EQUAL(65535, s.q.toolCount[0]);
}

void test_q_dropped_alone() {
  const char* bad[] = {
      "[1]", "5", "\"q\"", "true", "{\"age\":-1}", "{\"age\":86401}", "{\"age\":1.5}", "{\"age\":\"9\"}",
      "{\"ctx\":101}", "{\"ctx\":-1}", "{\"ctx\":true}", "{\"mdl\":\"\"}", "{\"mdl\":\"1234567890123\"}",
      "{\"mdl\":\"a\\u0007b\"}", "{\"mdl\":\"caf\\u00e9\"}", "{\"mdl\":7}", "{\"tl\":{}}", "{\"tl\":[[\"Bash\"]]}",
      "{\"tl\":[[\"Bash\",1,2]]}", "{\"tl\":[[\"Bash\",-1]]}", "{\"tl\":[[\"Bash\",65536]]}", "{\"tl\":[[\"Bash\",1.5]]}",
      "{\"tl\":[[\"\",1]]}", "{\"tl\":[[\"Notebooks\",1]]}", "{\"tl\":[[\"Web_1\",1]]}", "{\"tl\":[[7,1]]}",
      "{\"tl\":[[\"A\",1],[\"B\",1],[\"C\",1],[\"D\",1]]}", "{\"tl\":[\"Bash\"]}",
      "{\"age\":5,\"ctx\":61,\"mdl\":\"ok\",\"tl\":[[\"Bash\",1],[\"Bad Name\",2]]}",
  };
  for (const char* q : bad) {
    Snapshot s;
    memset(&s, 0xA5, sizeof(s));
    TEST_ASSERT_TRUE_MESSAGE(parseQ(q, s), q);   // the line is taken
    TEST_ASSERT_TRUE_MESSAGE(emptyQ(s.q), q);    // q is not
    TEST_ASSERT_EQUAL_MESSAGE(2, s.total, q);
    TEST_ASSERT_EQUAL_MESSAGE(1, s.waiting, q);
    TEST_ASSERT_EQUAL_MESSAGE(kScPermission, s.scene, q);
    TEST_ASSERT_EQUAL_STRING_MESSAGE("approve: Bash", s.msg, q);
  }
  // A line that is wrong elsewhere is still rejected whole, q or not.
  Snapshot s;
  memset(&s, 0x5A, sizeof(s));
  const Snapshot before = s;
  const std::string line = "{\"total\":256,\"running\":0,\"waiting\":0,\"q\":{\"age\":1}}";
  TEST_ASSERT_FALSE(parseHeartbeat(line.data(), line.size(), s));
  TEST_ASSERT_EQUAL_MEMORY(&before, &s, sizeof(s));
  // Without q (every daemon before contract Q): no q.
  const std::string old = kHead + "}";
  TEST_ASSERT_TRUE(parseHeartbeat(old.data(), old.size(), s));
  TEST_ASSERT_TRUE(emptyQ(s.q));
}

void test_tap_detector() {
  TapDetector t;
  TEST_ASSERT_TRUE(t.onReport(true, 1000));          // the first report ever
  TEST_ASSERT_FALSE(t.onReport(true, 1020));         // the same touch: reports keep coming
  TEST_ASSERT_FALSE(t.onReport(true, 1300));
  TEST_ASSERT_FALSE(t.onReport(false, 1350));        // the lift, if the controller reports it
  TEST_ASSERT_FALSE(t.onReport(true, 1350 + cfg::kTapQuietMs - 1));   // too soon after it
  TEST_ASSERT_TRUE(t.onReport(true, 1350 + 2 * cfg::kTapQuietMs));
  TEST_ASSERT_FALSE(t.onReport(false, 9000));        // a quiet "not touched" report is no tap
  TapDetector w;                                     // millis() wrap
  TEST_ASSERT_TRUE(w.onReport(true, 0xFFFFFF00u));
  TEST_ASSERT_FALSE(w.onReport(true, 0xFFFFFF00u + 100));
  TEST_ASSERT_TRUE(w.onReport(true, 0xFFFFFF00u + 100 + cfg::kTapQuietMs));
}

void test_screen_tap_and_timeout() {
  ScreenMode m;
  TEST_ASSERT_EQUAL(Screen::kCharacter, m.screen());
  TEST_ASSERT_EQUAL(ScreenMode::Tap::kWake, m.onTap(true, false, 100));
  TEST_ASSERT_EQUAL(Screen::kCharacter, m.screen());           // a dark panel wakes on the character
  TEST_ASSERT_EQUAL(ScreenMode::Tap::kIgnored, m.onTap(false, true, 100));
  TEST_ASSERT_EQUAL(Screen::kCharacter, m.screen());           // not during a transfer
  TEST_ASSERT_EQUAL(ScreenMode::Tap::kToUsage, m.onTap(false, false, 1000));
  TEST_ASSERT_EQUAL(Screen::kUsage, m.screen());
  TEST_ASSERT_EQUAL(ScreenMode::Back::kNone, m.update(kScIdle, false, 1000 + cfg::kUsageScreenMs - 1));
  m.onKey(5000);                                               // a volume key restarts the time
  TEST_ASSERT_EQUAL(ScreenMode::Back::kNone, m.update(kScIdle, false, 1000 + cfg::kUsageScreenMs));
  TEST_ASSERT_EQUAL(ScreenMode::Back::kTimeout, m.update(kScIdle, false, 5000 + cfg::kUsageScreenMs));
  TEST_ASSERT_EQUAL(Screen::kCharacter, m.screen());
  TEST_ASSERT_EQUAL(ScreenMode::Tap::kToUsage, m.onTap(false, false, 30000));
  TEST_ASSERT_EQUAL(ScreenMode::Tap::kToCharacter, m.onTap(false, false, 31000));
  TEST_ASSERT_EQUAL(ScreenMode::Tap::kToUsage, m.onTap(false, false, 32000));
  TEST_ASSERT_EQUAL(ScreenMode::Tap::kToCharacter, m.onTap(false, true, 33000));   // closing works during a transfer
  m.onTap(false, false, 34000);
  TEST_ASSERT_EQUAL(ScreenMode::Back::kTransfer, m.update(kScIdle, true, 34001));
  m.onTap(false, false, 35000);
  m.reset();                                                   // the power key
  TEST_ASSERT_EQUAL(Screen::kCharacter, m.screen());
  m.onKey(36000);                                              // keys on the character screen change nothing
  TEST_ASSERT_EQUAL(Screen::kCharacter, m.screen());
  ScreenMode w;                                                // millis() wrap
  w.onTap(false, false, 0xFFFFF000u);
  TEST_ASSERT_EQUAL(ScreenMode::Back::kNone, w.update(kScIdle, false, 0xFFFFF000u + cfg::kUsageScreenMs - 1));
  TEST_ASSERT_EQUAL(ScreenMode::Back::kTimeout, w.update(kScIdle, false, 0xFFFFF000u + cfg::kUsageScreenMs));
}

void test_screen_scene_interrupts() {
  const Scene back[] = {kScPermission, kScNotify, kScError};
  for (Scene sc : back) {
    ScreenMode m;
    m.update(kScWorking, false, 0);
    m.onTap(false, false, 100);
    TEST_ASSERT_EQUAL(ScreenMode::Back::kNone, m.update(kScWorking, false, 200));
    TEST_ASSERT_EQUAL_MESSAGE(ScreenMode::Back::kScene, m.update(sc, false, 300), sceneName(sc));
    TEST_ASSERT_EQUAL(Screen::kCharacter, m.screen());
    // Opened while that scene is already on show: it stays open until the scene comes again.
    m.onTap(false, false, 400);
    TEST_ASSERT_EQUAL(ScreenMode::Back::kNone, m.update(sc, false, 500));
    TEST_ASSERT_EQUAL(Screen::kUsage, m.screen());
    m.update(kScWorking, false, 600);
    TEST_ASSERT_EQUAL(ScreenMode::Back::kScene, m.update(sc, false, 700));
  }
  // The scene is followed on the character screen too: no stale "entered" when it opens.
  ScreenMode m;
  m.update(kScPermission, false, 0);
  m.onTap(false, false, 10);
  TEST_ASSERT_EQUAL(ScreenMode::Back::kNone, m.update(kScPermission, false, 20));
  // Other scenes leave it open.
  const Scene stay[] = {kScIdle, kScThinking, kScWorking, kScSubagent, kScCompact, kScSleep};
  for (Scene sc : stay) TEST_ASSERT_EQUAL_MESSAGE(ScreenMode::Back::kNone, m.update(sc, false, 30), sceneName(sc));
}

void test_screen_done_banner() {
  ScreenMode m;
  m.update(kScWorking, false, 0);
  m.onTap(false, false, 1000);
  TEST_ASSERT_FALSE(m.doneBanner(1000));
  TEST_ASSERT_EQUAL(ScreenMode::Back::kNone, m.update(kScDone, false, 2000));
  TEST_ASSERT_EQUAL(Screen::kUsage, m.screen());
  TEST_ASSERT_TRUE(m.doneBanner(2000));
  TEST_ASSERT_TRUE(m.doneBanner(2000 + cfg::kDoneBannerMs - 1));
  TEST_ASSERT_FALSE(m.doneBanner(2000 + cfg::kDoneBannerMs));
  m.update(kScIdle, false, 2100);
  m.update(kScDone, false, 2200);
  m.onTap(false, false, 2300);                                 // closed by a tap: no banner left
  TEST_ASSERT_FALSE(m.doneBanner(2300));
  ScreenMode c;                                                // done on the character screen: no banner
  c.update(kScDone, false, 0);
  c.onTap(false, false, 10);
  TEST_ASSERT_FALSE(c.doneBanner(10));
}

static std::string fresh(bool connected, bool had, uint32_t lastHb, bool known, uint32_t age, uint32_t now, bool& stale) {
  char out[cfg::kUsageMaxChars + 1];
  formatFreshness(out, sizeof(out), connected, had, lastHb, known, age, now, stale);
  return out;
}

void test_freshness() {
  bool stale = true;
  TEST_ASSERT_EQUAL_STRING("now", fresh(true, true, 0, true, 0, 0, stale).c_str());
  TEST_ASSERT_FALSE(stale);
  TEST_ASSERT_EQUAL_STRING("now", fresh(true, true, 0, true, cfg::kUsageFreshS - 1, 0, stale).c_str());
  TEST_ASSERT_EQUAL_STRING("2m ago", fresh(true, true, 0, true, cfg::kUsageFreshS, 0, stale).c_str());
  TEST_ASSERT_EQUAL_STRING("29m ago", fresh(true, true, 0, true, cfg::kUsageStaleS - 1, 0, stale).c_str());
  TEST_ASSERT_FALSE(stale);
  TEST_ASSERT_EQUAL_STRING("stale 30m", fresh(true, true, 0, true, cfg::kUsageStaleS, 0, stale).c_str());
  TEST_ASSERT_TRUE(stale);
  TEST_ASSERT_EQUAL_STRING("stale 1h", fresh(true, true, 0, true, 3600, 0, stale).c_str());
  TEST_ASSERT_EQUAL_STRING("stale 24h", fresh(true, true, 0, true, cfg::kUsageAgeMaxS, 0, stale).c_str());
  TEST_ASSERT_EQUAL_STRING("age ?", fresh(true, true, 0, false, 0, 0, stale).c_str());
  TEST_ASSERT_FALSE(stale);
  TEST_ASSERT_EQUAL_STRING("PC off", fresh(false, false, 0, false, 0, 99999, stale).c_str());
  TEST_ASSERT_TRUE(stale);
  TEST_ASSERT_EQUAL_STRING("PC off 12m", fresh(false, true, 1000, true, 5, 1000 + 12 * 60000 + 59000, stale).c_str());
  TEST_ASSERT_EQUAL_STRING("PC off 3h", fresh(false, true, 0, true, 5, 3 * 3600000 + 5, stale).c_str());

  Snapshot s = {};
  uint32_t age = 0;
  TEST_ASSERT_FALSE(usageAgeS(s, true, 0, 0, age));            // no age in q
  s.q.hasAge = true;
  s.q.age = 37;
  TEST_ASSERT_FALSE(usageAgeS(s, false, 0, 0, age));           // no heartbeat yet
  TEST_ASSERT_TRUE(usageAgeS(s, true, 5000, 5000 + 25999, age));
  TEST_ASSERT_EQUAL_UINT32(62, age);                           // counted on since that heartbeat
  TEST_ASSERT_TRUE(usageAgeS(s, true, 0xFFFFFF00u, 0xFFFFFF00u + 1000, age));
  TEST_ASSERT_EQUAL_UINT32(38, age);
}

static std::string row(size_t (*f)(char*, size_t, uint16_t), uint16_t v) {
  char out[cfg::kUsageMaxChars + 1];
  f(out, sizeof(out), v);
  return out;
}

void test_reset_and_percent() {
  TEST_ASSERT_EQUAL_STRING("resets now", row(formatReset, 0).c_str());
  TEST_ASSERT_EQUAL_STRING("resets 0:01", row(formatReset, 1).c_str());
  TEST_ASSERT_EQUAL_STRING("resets 2:14", row(formatReset, 134).c_str());
  TEST_ASSERT_EQUAL_STRING("resets 9:59", row(formatReset, 599).c_str());
  TEST_ASSERT_EQUAL_STRING("resets 10h", row(formatReset, 600).c_str());
  TEST_ASSERT_EQUAL_STRING("resets 23h", row(formatReset, 1439).c_str());
  TEST_ASSERT_EQUAL_STRING("resets 1d 0h", row(formatReset, 1440).c_str());
  TEST_ASSERT_EQUAL_STRING("resets 3d 11h", row(formatReset, 5012).c_str());
  TEST_ASSERT_EQUAL_STRING("resets 14d 0h", row(formatReset, cfg::kUsageMinMax).c_str());

  UsageWindow w = {true, 0, 134};   // {has, pct, min}
  TEST_ASSERT_EQUAL_UINT16(134, minutesLeft(w, 1000, 1000 + 59999));
  TEST_ASSERT_EQUAL_UINT16(133, minutesLeft(w, 1000, 1000 + 60000));
  TEST_ASSERT_EQUAL_UINT16(0, minutesLeft(w, 1000, 1000 + 200 * 60000));   // never below 0

  char out[8];
  formatPercent(out, sizeof(out), UsageWindow{true, 47, 1});
  TEST_ASSERT_EQUAL_STRING("47%", out);
  formatPercent(out, sizeof(out), UsageWindow{true, 0, 1});
  TEST_ASSERT_EQUAL_STRING("0%", out);
  formatPercent(out, sizeof(out), UsageWindow{false, 0, 0});
  TEST_ASSERT_EQUAL_STRING("--", out);
}

void test_rows_fit() {
  char out[cfg::kUsageMaxChars + 1];
  Quick q = {};
  formatContext(out, sizeof(out), q);
  TEST_ASSERT_EQUAL_STRING("ctx --", out);
  q.hasCtx = true;
  q.ctx = 61;
  strcpy(q.mdl, "Opus 5.5");
  formatContext(out, sizeof(out), q);
  TEST_ASSERT_EQUAL_STRING("ctx 61%  Opus 5.5", out);
  q.ctx = 100;
  strcpy(q.mdl, "123456789012");
  TEST_ASSERT_TRUE(formatContext(out, sizeof(out), q) <= static_cast<size_t>(cfg::kUsageMaxChars));
  TEST_ASSERT_EQUAL_STRING("ctx 100%  123456789012", out);

  Snapshot s = {};
  s.total = 2; s.running = 1; s.waiting = 0; s.sub = 1;
  formatSessions(out, sizeof(out), s);
  TEST_ASSERT_EQUAL_STRING("sess 2 run 1 wait 0 sub 1", out);   // two spaces would be 28
  s.total = 1; s.running = 0; s.sub = 0;
  formatSessions(out, sizeof(out), s);
  TEST_ASSERT_EQUAL_STRING("sess 1 run 0 wait 0 sub 0", out);
  s.total = 255; s.running = 255; s.waiting = 255; s.sub = 255;
  const size_t n = formatSessions(out, sizeof(out), s);
  TEST_ASSERT_TRUE(n <= static_cast<size_t>(cfg::kUsageMaxChars));
  TEST_ASSERT_EQUAL_STRING("sess 255 run 255 wait 255", out);      // sub dropped, then one space fits

  Quick t = {};
  formatTools(out, sizeof(out), t);
  TEST_ASSERT_EQUAL_STRING("", out);
  t.tools = 3;
  strcpy(t.toolName[0], "Bash"); t.toolCount[0] = 41;
  strcpy(t.toolName[1], "Edit"); t.toolCount[1] = 18;
  strcpy(t.toolName[2], "Read"); t.toolCount[2] = 12;
  formatTools(out, sizeof(out), t);
  TEST_ASSERT_EQUAL_STRING("Bash 41  Edit 18  Read 12", out);   // exactly 25
  for (int i = 0; i < 3; i++) { strcpy(t.toolName[i], "Notebook"); t.toolCount[i] = 65535; }
  TEST_ASSERT_TRUE(formatTools(out, sizeof(out), t) <= static_cast<size_t>(cfg::kUsageMaxChars));
  TEST_ASSERT_EQUAL_STRING("Notebook 65535", out);
  char tiny[4];
  TEST_ASSERT_EQUAL_UINT(0, formatTools(tiny, sizeof(tiny), t));   // never past the buffer
  TEST_ASSERT_EQUAL_STRING("", tiny);
}

void test_bars() {
  TEST_ASSERT_EQUAL(0, barFillPx(0, 292));
  TEST_ASSERT_EQUAL(137, barFillPx(47, 292));
  TEST_ASSERT_EQUAL(292, barFillPx(100, 292));
  TEST_ASSERT_EQUAL(292, barFillPx(250, 292));
  TEST_ASSERT_EQUAL(0, barFillPx(50, 0));
  TEST_ASSERT_EQUAL(0, pacePx(0, 300, 292));                 // window just started
  TEST_ASSERT_EQUAL(146, pacePx(0, 150, 292));               // half the 5 h gone
  TEST_ASSERT_EQUAL(292, pacePx(0, 0, 292));
  TEST_ASSERT_EQUAL(0, pacePx(0, 999, 292));                 // more left than the window: start
  TEST_ASSERT_EQUAL(146, pacePx(1, 5040, 292));              // half the 7 d gone
  TEST_ASSERT_EQUAL(0, pacePx(2, 10, 292));                  // no such window
  TEST_ASSERT_EQUAL(0, barLevel(69));
  TEST_ASSERT_EQUAL(1, barLevel(70));
  TEST_ASSERT_EQUAL(1, barLevel(89));
  TEST_ASSERT_EQUAL(2, barLevel(90));
  TEST_ASSERT_EQUAL(2, barLevel(100));
}

// F6 (step Q3): the whole screen.
static Snapshot full() {
  Snapshot s = {};
  s.total = 2; s.running = 1; s.sub = 1;
  s.usage[0] = UsageWindow{true, 47, 134};
  s.usage[1] = UsageWindow{true, 92, 5040};
  s.q.hasAge = true; s.q.age = 37;
  s.q.hasCtx = true; s.q.ctx = 61;
  strcpy(s.q.mdl, "Opus 5.5");
  s.q.tools = 1;
  strcpy(s.q.toolName[0], "Bash"); s.q.toolCount[0] = 41;
  return s;
}

static void assertFits(const UsageView& v) {
  const char* rows[] = {v.left, v.right, v.win[0].pct, v.win[0].reset, v.win[1].pct, v.win[1].reset,
                        v.ctx, v.sessions, v.tools};
  for (const char* r : rows) TEST_ASSERT_TRUE_MESSAGE(strlen(r) <= static_cast<size_t>(cfg::kUsageMaxChars), r);
  if (v.right[0] != '\0') TEST_ASSERT_TRUE(strlen(v.left) + 1 + strlen(v.right) <= static_cast<size_t>(cfg::kUsageMaxChars));
  for (const UsageWindowView& w : v.win) {
    TEST_ASSERT_TRUE(w.fillPx >= 0 && w.fillPx <= cfg::kUsBarInnerW);
    TEST_ASSERT_TRUE(w.pacePx >= 0 && w.pacePx <= cfg::kUsBarInnerW);
  }
}

void test_compose_full() {
  UsageView v;
  const Snapshot s = full();
  composeUsage(v, s, true, true, 1000, nullptr, false, 1000);
  assertFits(v);
  TEST_ASSERT_EQUAL_STRING("USAGE", v.left);
  TEST_ASSERT_FALSE(v.banner);
  TEST_ASSERT_EQUAL_STRING("now", v.right);
  TEST_ASSERT_FALSE(v.dim);
  TEST_ASSERT_TRUE(v.anyWindow);
  TEST_ASSERT_EQUAL_STRING("47%", v.win[0].pct);
  TEST_ASSERT_EQUAL_STRING("resets 2:14", v.win[0].reset);
  TEST_ASSERT_EQUAL(47 * cfg::kUsBarInnerW / 100, v.win[0].fillPx);
  TEST_ASSERT_EQUAL((300 - 134) * cfg::kUsBarInnerW / 300, v.win[0].pacePx);
  TEST_ASSERT_EQUAL(0, v.win[0].level);
  TEST_ASSERT_EQUAL_STRING("92%", v.win[1].pct);
  TEST_ASSERT_EQUAL_STRING("resets 3d 12h", v.win[1].reset);
  TEST_ASSERT_EQUAL(2, v.win[1].level);
  TEST_ASSERT_EQUAL_STRING("ctx 61%  Opus 5.5", v.ctx);
  TEST_ASSERT_EQUAL_STRING("sess 2 run 1 wait 0 sub 1", v.sessions);
  TEST_ASSERT_EQUAL_STRING("Bash 41", v.tools);
  // The board counts on: 10 minutes later the countdown and the age have moved.
  composeUsage(v, s, true, true, 1000, nullptr, false, 1000 + 10 * 60000);
  TEST_ASSERT_EQUAL_STRING("resets 2:04", v.win[0].reset);
  TEST_ASSERT_EQUAL_STRING("10m ago", v.right);
}

void test_compose_header() {
  UsageView v;
  const Snapshot s = full();
  composeUsage(v, s, true, true, 0, nullptr, true, 0);
  TEST_ASSERT_EQUAL_STRING("done", v.left);
  TEST_ASSERT_TRUE(v.banner);
  composeUsage(v, s, true, true, 0, "vol 60", true, 0);
  TEST_ASSERT_EQUAL_STRING("vol 60", v.left);                 // the key just pressed comes first
  TEST_ASSERT_TRUE(v.banner);
  TEST_ASSERT_EQUAL_STRING("now", v.right);
  // The longest volume text and the longest freshness do not fit together: the right part goes.
  composeUsage(v, s, false, true, 0, "vol 100 (muted)", false, 59 * 60000);
  assertFits(v);
  TEST_ASSERT_EQUAL_STRING("vol 100 (muted)", v.left);
  TEST_ASSERT_EQUAL_STRING("", v.right);
  composeUsage(v, s, false, true, 0, "vol 60 (muted)", false, 59 * 60000);
  TEST_ASSERT_EQUAL_STRING("PC off 59m", v.right);            // 14 + 1 + 10 = 25 fits
  TEST_ASSERT_TRUE(v.dim);
  composeUsage(v, s, true, true, 0, "0123456789012345678901234567890", false, 0);
  assertFits(v);                                              // a long text is cut, never past the row
}

void test_compose_missing_and_stale() {
  UsageView v;
  Snapshot s = {};
  composeUsage(v, s, false, false, 0, nullptr, false, 5000);  // nothing ever came
  assertFits(v);
  TEST_ASSERT_FALSE(v.anyWindow);
  TEST_ASSERT_EQUAL_STRING("PC off", v.right);
  TEST_ASSERT_EQUAL_STRING("--", v.win[0].pct);
  TEST_ASSERT_EQUAL_STRING("", v.win[0].reset);
  TEST_ASSERT_EQUAL(0, v.win[0].fillPx);
  TEST_ASSERT_EQUAL_STRING("ctx --", v.ctx);
  TEST_ASSERT_EQUAL_STRING("", v.tools);
  s = full();
  s.usage[1] = UsageWindow{false, 0, 0};                      // one window missing
  s.q.hasAge = false;                                         // an older daemon: no age
  composeUsage(v, s, true, true, 0, nullptr, false, 0);
  TEST_ASSERT_TRUE(v.anyWindow);
  TEST_ASSERT_EQUAL_STRING("age ?", v.right);
  TEST_ASSERT_FALSE(v.dim);
  TEST_ASSERT_FALSE(v.win[1].has);
  TEST_ASSERT_EQUAL_STRING("--", v.win[1].pct);
  TEST_ASSERT_EQUAL(0, v.win[1].pacePx);
  s = full();
  s.q.age = cfg::kUsageStaleS;
  composeUsage(v, s, true, true, 0, nullptr, false, 0);
  TEST_ASSERT_EQUAL_STRING("stale 30m", v.right);
  TEST_ASSERT_TRUE(v.dim);
}

int main() {
  UNITY_BEGIN();
  RUN_TEST(test_q_kept);
  RUN_TEST(test_q_dropped_alone);
  RUN_TEST(test_tap_detector);
  RUN_TEST(test_screen_tap_and_timeout);
  RUN_TEST(test_screen_scene_interrupts);
  RUN_TEST(test_screen_done_banner);
  RUN_TEST(test_freshness);
  RUN_TEST(test_reset_and_percent);
  RUN_TEST(test_rows_fit);
  RUN_TEST(test_bars);
  RUN_TEST(test_compose_full);
  RUN_TEST(test_compose_header);
  RUN_TEST(test_compose_missing_and_stale);
  return UNITY_END();
}
