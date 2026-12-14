// Host unit tests for src/smolino_apps/heartbeat.cpp, persona.cpp and status_view.cpp (M3 change contract, 2026-11-09;
// M5 usage tests F1-F3, contract 2026-11-10).
// Run: pio test -e native-test -f test_app_logic   (no board needed)
//
// Forbidden result for every invalid input: the parser accepts it, or the
// state (persona, snapshot) changes after feeding it.
#include <stdio.h>
#include <string.h>
#include <unity.h>

#include <string>

#include <ArduinoJson.h>

#include "heartbeat.h"
#include "app_config.h"
#include "persona.h"
#include "pet_pack.h"
#include "status_view.h"
#include "tone.h"

using namespace app;
void setUp() {}
void tearDown() {}

// ---------------------------------------------------------------- helpers
static bool parse(const std::string& s, Snapshot& out) { return parseHeartbeat(s.data(), s.size(), out); }

static Snapshot sentinel() {
  Snapshot s;
  memset(&s, 0xA5, sizeof(s));
  s.msg[sizeof(s.msg) - 1] = '\0';
  return s;
}

// Same steps as status_app.cpp handleLine() for '{' lines (demo off).
struct Pipeline {
  LineReader rd;
  StateMachine sm;
  uint32_t accepted = 0;
  void feed(const std::string& bytes, uint32_t now) {
    for (char c : bytes) {
      if (!rd.feed(c)) continue;
      if (rd.line()[0] != '{') continue;
      Snapshot s;
      if (parseHeartbeat(rd.line(), rd.length(), s)) {
        sm.onHeartbeat(s, now);
        accepted++;
      }
    }
  }
};

static const char* kValid =
    "{\"total\":3,\"running\":1,\"waiting\":1,\"msg\":\"approve: Bash\","
    "\"entries\":[\"10:42 git push\",\"10:41 yarn test\"],\"tokens\":184502,"
    "\"tokens_today\":31200,\"prompt\":{\"id\":\"req_abc123\",\"tool\":\"Bash\",\"hint\":\"rm -rf x\"}}";

// ---------------------------------------------------------------- parser: valid
void test_parse_reference_example() {
  Snapshot s = sentinel();
  TEST_ASSERT_TRUE(parse(kValid, s));
  TEST_ASSERT_EQUAL_UINT8(3, s.total);
  TEST_ASSERT_EQUAL_UINT8(1, s.running);
  TEST_ASSERT_EQUAL_UINT8(1, s.waiting);
  TEST_ASSERT_FALSE(s.completed);
  TEST_ASSERT_EQUAL_STRING("approve: Bash", s.msg);
}

void test_parse_minimal_and_completed() {
  Snapshot s = sentinel();
  TEST_ASSERT_TRUE(parse("{\"total\":0,\"running\":0,\"waiting\":0}", s));
  TEST_ASSERT_FALSE(s.completed);
  TEST_ASSERT_EQUAL_STRING("", s.msg);
  TEST_ASSERT_TRUE(parse("{\"total\":255,\"running\":255,\"waiting\":255,\"completed\":true}", s));
  TEST_ASSERT_EQUAL_UINT8(255, s.total);
  TEST_ASSERT_TRUE(s.completed);
  TEST_ASSERT_TRUE(parse("  {\"total\":1,\"running\":0,\"waiting\":0,\"msg\":null}  ", s));
  TEST_ASSERT_EQUAL_STRING("", s.msg);
}

void test_parse_msg_sanitized_and_cut() {
  Snapshot s;
  // UTF-8 e-acute (2 bytes), a tab escape and a raw 0xFF byte all become '?'.
  std::string line = "{\"total\":1,\"running\":0,\"waiting\":0,\"msg\":\"h\xC3\xA9 \\t\xFFz\"}";
  TEST_ASSERT_TRUE(parse(line, s));
  TEST_ASSERT_EQUAL_STRING("h?? ??z", s.msg);
  TEST_ASSERT_TRUE(parse("{\"total\":1,\"running\":0,\"waiting\":0,\"msg\":\"" + std::string(40, 'x') + "\"}", s));
  TEST_ASSERT_EQUAL_size_t(cfg::kMsgMaxChars, strlen(s.msg));
}

// ---------------------------------------------------------------- parser: invalid
static void expectRejected(const std::string& line) {
  Snapshot s = sentinel();
  const Snapshot before = s;
  const bool ok = parse(line, s);
  if (ok) TEST_FAIL_MESSAGE(("accepted: " + line.substr(0, 80)).c_str());
  TEST_ASSERT_EQUAL_MEMORY_MESSAGE(&before, &s, sizeof(s), line.substr(0, 80).c_str());
}

static std::string hb(const std::string& total, const std::string& extra = "") {
  return "{\"total\":" + total + ",\"running\":0,\"waiting\":0" + extra + "}";
}

void test_reject_broken_json() {
  expectRejected("{\"total\":1,\"running\":0");
  expectRejected("{total:1,running:0,waiting:0}");
  expectRejected("not json");
  expectRejected("{");
  expectRejected("}");
  expectRejected("{\"total\":1,\"running\":0,\"waiting\":0}}");
  expectRejected("{\"total\":1,\"running\":0,\"waiting\":0}x");
  expectRejected("{\"total\":1,\"running\":0,\"waiting\":0}{\"total\":2,\"running\":0,\"waiting\":0}");
  // Forms ArduinoJson alone would accept or that are not RFC 8259 JSON.
  expectRejected("{'total':1,'running':0,'waiting':0}");
  expectRejected(hb("01"));
  expectRejected(hb("+1"));
  expectRejected(hb("1."));
  expectRejected(hb("NaN"));
  expectRejected(hb("Infinity"));
  expectRejected(hb("1", ","));                                   // trailing comma
  expectRejected("{\"total\":1 \"running\":0,\"waiting\":0}");     // missing comma
  expectRejected(hb("1", ",\"msg\":\"a\\x\""));                     // bad escape
  expectRejected(hb("1", ",\"msg\":\"\\u12G4\""));                  // bad \u
  expectRejected(hb("1", ",\"msg\":\"a\tb\""));                     // raw control byte
  expectRejected(hb("1", ",\"msg\":\"abc"));                        // unterminated string
  expectRejected(hb("1", "/*c*/"));                                 // comment
  static const char kNul[] ="{\"total\":1,\"run\0ning\":0,\"waiting\":0}";   // NUL inside a key
  expectRejected(std::string(kNul, sizeof(kNul) - 1));
}

void test_reject_empty_and_blank() {
  expectRejected("");
  expectRejected("   ");
  Snapshot s = sentinel();
  const Snapshot before = s;
  TEST_ASSERT_FALSE(parseHeartbeat(nullptr, 5, s));
  TEST_ASSERT_EQUAL_MEMORY(&before, &s, sizeof(s));
}

void test_reject_too_long() {
  // Valid JSON padded with spaces to exactly kLineCap bytes.
  std::string line = hb("1");
  line.append(cfg::kLineCap - line.size(), ' ');
  TEST_ASSERT_EQUAL_size_t(cfg::kLineCap, line.size());
  expectRejected(line);
  line.append(2000, ' ');
  expectRejected(line);
}

void test_reject_out_of_range() {
  expectRejected(hb("256"));
  expectRejected(hb("-1"));
  expectRejected(hb("1000000"));
  expectRejected(hb("99999999999999999999999"));
  expectRejected(hb("1e3"));
  expectRejected(hb("3.5"));
  expectRejected(hb("3.0"));
  expectRejected("{\"total\":1,\"running\":300,\"waiting\":0}");
  expectRejected("{\"total\":1,\"running\":0,\"waiting\":-5}");
}

void test_reject_type_mismatch() {
  expectRejected(hb("\"3\""));
  expectRejected(hb("true"));
  expectRejected(hb("null"));
  expectRejected(hb("[]"));
  expectRejected(hb("{}"));
  expectRejected(hb("1", ",\"completed\":1"));
  expectRejected(hb("1", ",\"completed\":\"true\""));
  expectRejected(hb("1", ",\"msg\":5"));
  expectRejected(hb("1", ",\"msg\":[\"a\"]"));
  expectRejected(hb("1", ",\"msg\":{\"a\":1}"));
  expectRejected(hb("1", ",\"msg\":true"));
}

void test_reject_wrong_shape() {
  expectRejected("{\"running\":0,\"waiting\":0}");
  expectRejected("{\"total\":1,\"waiting\":0}");
  expectRejected("{\"total\":1,\"running\":0}");
  expectRejected("[1,2,3]");
  expectRejected("\"total\"");
  expectRejected("42");
  expectRejected("{\"time\":[1730000000,32400]}");
  expectRejected("{\"cmd\":\"status\"}");
  expectRejected("{\"cmd\":\"char_begin\",\"name\":\"bufo\",\"total\":184320}");
  // Nesting deeper than ArduinoJson's limit inside an ignored key.
  expectRejected(hb("1", ",\"x\":" + std::string(40, '[') + std::string(40, ']')));
}

// ---------------------------------------------------------------- line reader
void test_line_reader_basic() {
  LineReader rd;
  int lines = 0;
  for (char c : std::string("\r\n\n{\"a\":1}\r\nxy\n")) {
    if (rd.feed(c)) {
      lines++;
      if (lines == 1) TEST_ASSERT_EQUAL_STRING("{\"a\":1}", rd.line());
      if (lines == 2) TEST_ASSERT_EQUAL_STRING("xy", rd.line());
    }
  }
  TEST_ASSERT_EQUAL_INT(2, lines);
}

// reset() (contract BL0): the half line of a link that went away is forgotten; the next
// bytes form a line of their own, also after a reset inside a dropped long line.
void test_line_reader_reset() {
  LineReader rd;
  int lines = 0;
  for (char c : std::string("ble cl")) lines += rd.feed(c);
  rd.reset();
  for (char c : std::string("s\n")) {
    if (rd.feed(c)) {
      lines++;
      TEST_ASSERT_EQUAL_STRING("s", rd.line());
    }
  }
  TEST_ASSERT_EQUAL_INT(1, lines);
  std::string longLine(cfg::kLineCap + 5, 'a');
  for (char c : longLine) lines += rd.feed(c);
  rd.reset();
  for (char c : std::string("h\n")) {
    if (rd.feed(c)) {
      lines++;
      TEST_ASSERT_EQUAL_STRING("h", rd.line());
    }
  }
  TEST_ASSERT_EQUAL_INT(2, lines);
}

void test_line_reader_long_line_dropped_whole() {
  LineReader rd;
  int lines = 0;
  // 1023 bytes fit (boundary), 1024 do not.
  std::string ok(cfg::kLineCap - 1, 'a');
  for (char c : ok + "\n") lines += rd.feed(c);
  TEST_ASSERT_EQUAL_INT(1, lines);
  TEST_ASSERT_EQUAL_size_t(cfg::kLineCap - 1, rd.length());

  lines = 0;
  for (char c : std::string(cfg::kLineCap, 'b') + "\n") lines += rd.feed(c);
  for (char c : std::string(5000, 'c') + "\r\n") lines += rd.feed(c);
  TEST_ASSERT_EQUAL_INT(0, lines);
  TEST_ASSERT_EQUAL_UINT32(2, rd.droppedLongLines());

  for (char c : std::string("next\n")) {
    if (rd.feed(c)) { lines++; TEST_ASSERT_EQUAL_STRING("next", rd.line()); }
  }
  TEST_ASSERT_EQUAL_INT(1, lines);
}

// ---------------------------------------------------------------- invalid input never changes state
void test_invalid_input_does_not_change_state() {
  Pipeline pl;
  pl.sm.begin(1000);
  pl.feed("{\"total\":2,\"running\":1,\"waiting\":1,\"msg\":\"approve: Bash\"}\n", 1000);
  TEST_ASSERT_EQUAL_UINT32(1, pl.accepted);
  TEST_ASSERT_EQUAL(kAttention, pl.sm.update(1000));
  const Snapshot before = pl.sm.snapshot();

  const std::string bad[] = {
      "{\"total\":1,\"running\":0",                       // broken
      "",                                                 // empty
      "   ",
      std::string(cfg::kLineCap + 10, ' ') + hb("0"),       // too long (valid JSON at the end)
      hb("0") + std::string(cfg::kLineCap, ' '),            // too long (valid JSON at the start)
      hb("256"),                                          // out of range
      "{\"total\":0,\"running\":0,\"waiting\":-1}",
      hb("\"0\""),                                        // type mismatch
      hb("0", ",\"completed\":1"),
      hb("0", ",\"msg\":5"),
      "{\"total\":0,\"running\":0}",                      // missing field
      "{\"time\":[1730000000,32400]}",                    // other message kinds
      "{\"cmd\":\"status\"}",
      hb("0") + "}",                                      // trailing text
  };
  for (const auto& b : bad) pl.feed(b + "\n", 2000);

  TEST_ASSERT_EQUAL_UINT32(1, pl.accepted);
  TEST_ASSERT_EQUAL(kAttention, pl.sm.update(2000));
  TEST_ASSERT_EQUAL_MEMORY(&before, &pl.sm.snapshot(), sizeof(Snapshot));
  // Invalid lines do not count as input for the blank timer either.
  TEST_ASSERT_TRUE(pl.sm.blank(1000 + cfg::kBlankAfterMs));
}

// ---------------------------------------------------------------- state machine
static Snapshot snap(uint8_t total, uint8_t running, uint8_t waiting, bool completed) {
  Snapshot s = {};
  s.total = total; s.running = running; s.waiting = waiting; s.completed = completed;
  return s;
}

void test_derive_priority() {
  StateMachine sm;
  sm.begin(0);
  TEST_ASSERT_EQUAL(kIdle, sm.update(0));                          // not connected
  sm.onHeartbeat(snap(5, 5, 1, true), 10);
  TEST_ASSERT_EQUAL(kAttention, sm.update(10));                    // waiting first
  sm.onHeartbeat(snap(5, 5, 0, true), 20);
  TEST_ASSERT_EQUAL(kCelebrate, sm.update(20));                    // then completed
  TEST_ASSERT_EQUAL_UINT8(1, cfg::kBusyRunningMin);                  // decision 2026-11-09
  sm.onHeartbeat(snap(5, 3, 0, false), 30);
  TEST_ASSERT_EQUAL(kBusy, sm.update(30));                         // then running >= kBusyRunningMin
  sm.onHeartbeat(snap(5, 2, 0, false), 40);
  TEST_ASSERT_EQUAL(kBusy, sm.update(40));                         // was idle with upstream's 3
  sm.onHeartbeat(snap(1, 1, 0, false), 50);
  TEST_ASSERT_EQUAL(kBusy, sm.update(50));                         // one working session
  sm.onHeartbeat(snap(1, 0, 0, false), 60);
  TEST_ASSERT_EQUAL(kIdle, sm.update(60));                         // nothing running
  sm.onHeartbeat(snap(0, 0, 0, false), 70);
  TEST_ASSERT_EQUAL(kSleep, sm.update(70));                        // no session: sleep (upstream: idle)
}

// smolino rule (2026-11-11): sleep = connected and no session at all; idle =
// sessions exist but nothing to show, or not connected.
void test_sleep_and_idle_conditions() {
  StateMachine sm;
  sm.begin(0);
  TEST_ASSERT_EQUAL(kIdle, sm.update(0));                          // boot, not connected: idle, not sleep
  sm.onHeartbeat(snap(0, 0, 0, false), 100);
  TEST_ASSERT_EQUAL(kSleep, sm.update(100));
  sm.onHeartbeat(snap(1, 0, 0, false), 200);
  TEST_ASSERT_EQUAL(kIdle, sm.update(200));                        // one idle session
  sm.onHeartbeat(snap(0, 0, 0, false), 300);
  TEST_ASSERT_EQUAL(kSleep, sm.update(300));
  // counts that should not occur with total 0 still win over sleep
  sm.onHeartbeat(snap(0, 0, 1, false), 400);
  TEST_ASSERT_EQUAL(kAttention, sm.update(400));
  sm.onHeartbeat(snap(0, 0, 0, true), 500);
  TEST_ASSERT_EQUAL(kCelebrate, sm.update(500));
  sm.onHeartbeat(snap(0, 1, 0, false), 600);
  TEST_ASSERT_EQUAL(kBusy, sm.update(600));
  // connection goes stale while asleep: idle ("not connected"), not sleep
  sm.onHeartbeat(snap(0, 0, 0, false), 700);
  TEST_ASSERT_EQUAL(kSleep, sm.update(700 + cfg::kConnectedMs));
  TEST_ASSERT_EQUAL(kIdle, sm.update(700 + cfg::kConnectedMs + 1));
}

static Snapshot snapMsg(uint8_t total, uint8_t running, const char* msg) {
  Snapshot s = snap(total, running, 0, false);
  strncpy(s.msg, msg, sizeof(s.msg) - 1);
  return s;
}

// smolino rule (2026-11-11): a new msg starting with "err:" shows dizzy once.
void test_err_msg_dizzy_one_shot() {
  TEST_ASSERT_EQUAL_STRING("err:", cfg::kErrPrefix);
  StateMachine sm;
  sm.begin(0);
  sm.onHeartbeat(snapMsg(1, 1, "Bash"), 1000);
  TEST_ASSERT_EQUAL(kBusy, sm.update(1000));
  sm.onHeartbeat(snapMsg(1, 1, "err: tool failed"), 2000);
  TEST_ASSERT_EQUAL(kDizzy, sm.update(2000));
  TEST_ASSERT_EQUAL(kDizzy, sm.update(2000 + cfg::kErrDizzyMs - 1));
  TEST_ASSERT_EQUAL(kBusy, sm.update(2000 + cfg::kErrDizzyMs));      // back to the derived state
  // the same msg again (keepalive) does not repeat it
  sm.onHeartbeat(snapMsg(1, 1, "err: tool failed"), 12000);
  TEST_ASSERT_EQUAL(kBusy, sm.update(12000));
  // a different err msg does; it also wins over attention while it lasts
  Snapshot w = snapMsg(1, 0, "err:x");
  w.waiting = 1;
  sm.onHeartbeat(w, 13000);
  TEST_ASSERT_EQUAL(kDizzy, sm.update(13000));
  TEST_ASSERT_EQUAL(kAttention, sm.update(13000 + cfg::kErrDizzyMs));
  // a normal msg in between re-arms the same err msg
  sm.onHeartbeat(snapMsg(1, 1, "Read"), 20000);
  TEST_ASSERT_EQUAL(kBusy, sm.update(20000));
  sm.onHeartbeat(snapMsg(1, 1, "err:x"), 21000);
  TEST_ASSERT_EQUAL(kDizzy, sm.update(21000));
}

void test_err_prefix_must_match_exactly() {
  const char* no[] = {"", "err", "er:", "Err: x", "ERR:x", " err:x", "error", "an err: x", "idle"};
  for (const char* m : no) {
    StateMachine sm;
    sm.begin(0);
    sm.onHeartbeat(snapMsg(1, 0, "idle"), 100);
    sm.onHeartbeat(snapMsg(1, 0, m), 200);
    TEST_ASSERT_EQUAL_MESSAGE(kIdle, sm.update(200), m);
  }
  StateMachine sm;                                                 // first heartbeat ever, bare prefix
  sm.begin(0);
  sm.onHeartbeat(snapMsg(0, 0, "err:"), 100);
  TEST_ASSERT_EQUAL(kDizzy, sm.update(100));
  TEST_ASSERT_EQUAL(kSleep, sm.update(100 + cfg::kErrDizzyMs));
}

// An error wakes a blank panel (the one-shot is a persona change); the
// keepalives repeating it do not keep it lit.
void test_err_msg_wakes_blank_once() {
  StateMachine sm;
  sm.begin(0);
  sm.onHeartbeat(snapMsg(1, 0, "idle"), 10);
  sm.update(10);
  uint32_t t = 10 + cfg::kBlankAfterMs + 1000;
  sm.onHeartbeat(snapMsg(1, 0, "idle"), t);
  sm.update(t);
  TEST_ASSERT_TRUE(sm.blank(t));
  sm.onHeartbeat(snapMsg(1, 0, "err: boom"), t + 10);
  TEST_ASSERT_EQUAL(kDizzy, sm.update(t + 10));
  TEST_ASSERT_FALSE(sm.blank(t + 10));
  uint32_t last = t + 10;                                          // dizzy -> idle is the last activity
  for (uint32_t k = t + 10000; k < t + 10 + cfg::kErrDizzyMs + cfg::kBlankAfterMs + 20000; k += 10000) {
    sm.onHeartbeat(snapMsg(1, 0, "err: boom"), k);
    TEST_ASSERT_EQUAL(kIdle, sm.update(k));
    last = k;
  }
  TEST_ASSERT_TRUE(sm.blank(last));
}

void test_connected_timeout() {
  StateMachine sm;
  sm.begin(0);
  sm.onHeartbeat(snap(1, 0, 1, false), 1000);
  TEST_ASSERT_EQUAL(kAttention, sm.update(1000 + cfg::kConnectedMs));       // <= 30 s: connected
  TEST_ASSERT_EQUAL(kIdle, sm.update(1000 + cfg::kConnectedMs + 1));        // stale -> idle
  TEST_ASSERT_FALSE(sm.connected(1000 + cfg::kConnectedMs + 1));
}

void test_one_shot() {
  StateMachine sm;
  sm.begin(0);
  sm.onHeartbeat(snap(1, 0, 0, false), 0);
  sm.triggerOneShot(kHeart, 2000, 100);
  TEST_ASSERT_EQUAL(kHeart, sm.update(100));
  TEST_ASSERT_EQUAL(kHeart, sm.update(2099));
  TEST_ASSERT_EQUAL(kIdle, sm.update(2100));
  TEST_ASSERT_EQUAL(kIdle, sm.update(2101));
}

void test_blank_timer() {
  StateMachine sm;
  sm.begin(500);
  TEST_ASSERT_FALSE(sm.blank(500 + cfg::kBlankAfterMs - 1));
  TEST_ASSERT_TRUE(sm.blank(500 + cfg::kBlankAfterMs));
  // total/msg-only change (e.g. a new idle session) is not activity
  Snapshot s = snap(1, 0, 0, false);
  strcpy(s.msg, "idle");
  sm.onHeartbeat(s, 500 + cfg::kBlankAfterMs + 5);
  TEST_ASSERT_TRUE(sm.blank(500 + cfg::kBlankAfterMs + 5));
  // running change is activity
  sm.onHeartbeat(snap(1, 1, 0, false), 500 + cfg::kBlankAfterMs + 10);
  TEST_ASSERT_FALSE(sm.blank(500 + cfg::kBlankAfterMs + 10));
}

// Daemon keepalive: the same snapshot every 10 s keeps `connected` true but
// must not keep the panel lit (user decision 2026-11-09).
void test_keepalive_does_not_reset_blank() {
  const uint32_t kKeepaliveMs = 10000;   // daemon KEEPALIVE_MS
  StateMachine sm;
  sm.begin(0);
  sm.onHeartbeat(snap(1, 1, 0, false), 0);              // running 0 -> 1: activity
  TEST_ASSERT_EQUAL(kBusy, sm.update(0));               // persona idle -> busy: activity
  uint32_t t = 0;
  for (t = kKeepaliveMs; t < cfg::kBlankAfterMs; t += kKeepaliveMs) {
    sm.onHeartbeat(snap(1, 1, 0, false), t);            // identical keepalive
    TEST_ASSERT_EQUAL(kBusy, sm.update(t));
    TEST_ASSERT_FALSE(sm.blank(t));
  }
  sm.onHeartbeat(snap(1, 1, 0, false), cfg::kBlankAfterMs);
  TEST_ASSERT_EQUAL(kBusy, sm.update(cfg::kBlankAfterMs));
  TEST_ASSERT_TRUE(sm.connected(cfg::kBlankAfterMs));     // still connected ...
  TEST_ASSERT_TRUE(sm.blank(cfg::kBlankAfterMs));         // ... but blank after 5 min
  // keepalives keep coming: stays blank
  sm.onHeartbeat(snap(1, 1, 0, false), cfg::kBlankAfterMs + kKeepaliveMs);
  sm.update(cfg::kBlankAfterMs + kKeepaliveMs);
  TEST_ASSERT_TRUE(sm.blank(cfg::kBlankAfterMs + kKeepaliveMs));
}

void test_state_change_wakes() {
  const uint32_t tb = cfg::kBlankAfterMs;                 // blank since boot at 0
  struct Case { Snapshot next; Persona p; };
  const Case cases[] = {
      {snap(1, 0, 1, false), kAttention},               // waiting change
      {snap(1, 0, 0, true), kCelebrate},                // completed change
      {snap(1, 2, 0, false), kBusy},                    // running change
  };
  for (const Case& c : cases) {
    StateMachine sm;
    sm.begin(0);
    sm.onHeartbeat(snap(1, 0, 0, false), 0);
    sm.update(0);
    for (uint32_t t = 10000; t <= tb; t += 10000) {
      sm.onHeartbeat(snap(1, 0, 0, false), t);          // idle keepalive
      sm.update(t);
    }
    TEST_ASSERT_TRUE(sm.blank(tb));
    sm.onHeartbeat(c.next, tb + 1);
    TEST_ASSERT_FALSE(sm.blank(tb + 1));                // heartbeat change wakes
    TEST_ASSERT_EQUAL(c.p, sm.update(tb + 1));
    TEST_ASSERT_FALSE(sm.blank(tb + 1 + cfg::kBlankAfterMs - 1));
    TEST_ASSERT_TRUE(sm.blank(tb + 1 + cfg::kBlankAfterMs));
  }
}

// busy -> idle when heartbeats stop (connection stale) is a persona change,
// so the 5 min count restarts there.
void test_persona_change_is_activity() {
  StateMachine sm;
  sm.begin(0);
  sm.onHeartbeat(snap(1, 1, 0, false), 0);
  TEST_ASSERT_EQUAL(kBusy, sm.update(0));
  const uint32_t stale = cfg::kConnectedMs + 1;
  TEST_ASSERT_EQUAL(kIdle, sm.update(stale));
  TEST_ASSERT_FALSE(sm.blank(stale + cfg::kBlankAfterMs - 1));
  TEST_ASSERT_TRUE(sm.blank(stale + cfg::kBlankAfterMs));
  TEST_ASSERT_EQUAL(kIdle, sm.update(stale + cfg::kBlankAfterMs));   // no change: stays blank
  TEST_ASSERT_TRUE(sm.blank(stale + cfg::kBlankAfterMs));
}

void test_millis_wraparound() {
  StateMachine sm;
  const uint32_t t0 = 0xFFFFF000u;
  sm.begin(t0);
  sm.onHeartbeat(snap(1, 0, 1, false), t0);
  const uint32_t t1 = t0 + 10000;   // wrapped past 0
  TEST_ASSERT_TRUE(t1 < t0);
  TEST_ASSERT_TRUE(sm.connected(t1));
  TEST_ASSERT_EQUAL(kAttention, sm.update(t1));
  TEST_ASSERT_FALSE(sm.blank(t1));
  sm.triggerOneShot(kDizzy, 2000, t0 + 3000);
  TEST_ASSERT_EQUAL(kDizzy, sm.update(t0 + 4999));
  TEST_ASSERT_EQUAL(kAttention, sm.update(t0 + 5000));
}

// ---------------------------------------------------------------- text gate
void test_text_gate() {
  TextGate g;
  TEST_ASSERT_TRUE(g.visible("idle", "hi", 1000));
  TEST_ASSERT_TRUE(g.visible("idle", "hi", 1000 + cfg::kTextShowMs - 1));
  TEST_ASSERT_FALSE(g.visible("idle", "hi", 1000 + cfg::kTextShowMs));
  TEST_ASSERT_TRUE(g.visible("busy", "hi", 9000));                  // name changed
  TEST_ASSERT_FALSE(g.visible("busy", "hi", 9000 + cfg::kTextShowMs));
  TEST_ASSERT_TRUE(g.visible("busy", "ho", 20000));                 // msg changed
  std::string longMsg(100, 'm');
  TEST_ASSERT_TRUE(g.visible("celebrate", longMsg.c_str(), 30000)); // no overflow
}

// ---------------------------------------------------------------- shift and safe area
static bool hitsCorner(int x0, int y0, int x1, int y1) {   // [x0,x1) x [y0,y1)
  const int k = cfg::kKeepOut, w = cfg::kPanelW, h = cfg::kPanelH;
  const int cx[2][2] = {{0, k}, {w - k, w}};
  const int cy[2][2] = {{0, k}, {h - k, h}};
  for (auto& xs : cx)
    for (auto& ys : cy)
      if (x0 < xs[1] && xs[0] < x1 && y0 < ys[1] && ys[0] < y1) return true;
  return false;
}

void test_shift_offsets() {
  int seen[3][3] = {};
  for (uint32_t i = 0; i < 18; i++) {
    const Offset o = shiftOffset(i * cfg::kShiftPeriodMs + 123);
    TEST_ASSERT_TRUE(o.dx >= -cfg::kShiftMaxPx && o.dx <= cfg::kShiftMaxPx);
    TEST_ASSERT_TRUE(o.dy >= -cfg::kShiftMaxPx && o.dy <= cfg::kShiftMaxPx);
    seen[o.dx / cfg::kShiftMaxPx + 1][o.dy / cfg::kShiftMaxPx + 1]++;
  }
  for (auto& r : seen)
    for (int n : r) TEST_ASSERT_EQUAL_INT(2, n);   // all 9 positions, evenly
  const Offset a = shiftOffset(cfg::kShiftPeriodMs - 1), b = shiftOffset(cfg::kShiftPeriodMs);
  TEST_ASSERT_TRUE(a.dx == 0 && a.dy == 0);
  TEST_ASSERT_TRUE(b.dx != 0 || b.dy != 0);
}

void test_layout_safe_area() {
  TEST_ASSERT_EQUAL_INT(78, cfg::kKeepOut);
  TEST_ASSERT_EQUAL_INT(270, cfg::kCharBoxW);
  TEST_ASSERT_EQUAL_INT(328, cfg::kCharBoxH);
  // M5: usage row above the character; content re-centred (was x 94..386, y 46..434).
  TEST_ASSERT_EQUAL_INT(42, cfg::kUsageY0);
  TEST_ASSERT_EQUAL_INT(66, cfg::kCharY0);
  TEST_ASSERT_EQUAL_INT(82, cfg::kInkX0);
  TEST_ASSERT_EQUAL_INT(398, cfg::kInkX1);
  TEST_ASSERT_EQUAL_INT(34, cfg::kInkY0);
  TEST_ASSERT_EQUAL_INT(446, cfg::kInkY1);
  for (uint32_t i = 0; i < 9; i++) {
    const Offset o = shiftOffset(i * cfg::kShiftPeriodMs);
    const int cx = cfg::kCharX0 + o.dx, cy = cfg::kCharY0 + o.dy;
    TEST_ASSERT_FALSE(hitsCorner(cx, cy, cx + cfg::kCharBoxW, cy + cfg::kCharBoxH));
    for (int len = 0; len <= cfg::kMsgMaxChars; len++) {
      const int w = len * cfg::kCharW, x = (cfg::kPanelW - w) / 2 + o.dx;
      TEST_ASSERT_FALSE(hitsCorner(x, cfg::kNameY0 + o.dy, x + w, cfg::kNameY0 + o.dy + cfg::kCharH));
      TEST_ASSERT_FALSE(hitsCorner(x, cfg::kMsgY0 + o.dy, x + w, cfg::kMsgY0 + o.dy + cfg::kCharH));
      TEST_ASSERT_TRUE(x >= 0 && x + w <= cfg::kPanelW);
    }
    for (int len = 0; len <= cfg::kUsageMaxChars; len++) {
      const int w = len * cfg::kCharW, x = (cfg::kPanelW - w) / 2 + o.dx, y = cfg::kUsageY0 + o.dy;
      TEST_ASSERT_FALSE(hitsCorner(x, y, x + w, y + cfg::kCharH));
      TEST_ASSERT_TRUE(x >= 0 && x + w <= cfg::kPanelW && y >= 0);
      TEST_ASSERT_TRUE(y + cfg::kCharH <= cy);                 // row does not overlap the character
    }
    TEST_ASSERT_TRUE(cy >= 0 && cfg::kMsgY0 + o.dy + cfg::kCharH <= cfg::kPanelH);
  }
}

// ---------------------------------------------------------------- M5 usage
static const std::string kUsage5h7d = ",\"usage\":{\"5h\":{\"pct\":24,\"min\":134},\"7d\":{\"pct\":41,\"min\":5012}}";

// F1: valid usage objects
void test_parse_usage() {
  Snapshot s = sentinel();
  TEST_ASSERT_TRUE(parse(hb("1", kUsage5h7d), s));
  TEST_ASSERT_TRUE(s.usage[0].has);
  TEST_ASSERT_EQUAL_UINT8(24, s.usage[0].pct);
  TEST_ASSERT_EQUAL_UINT16(134, s.usage[0].min);
  TEST_ASSERT_TRUE(s.usage[1].has);
  TEST_ASSERT_EQUAL_UINT8(41, s.usage[1].pct);
  TEST_ASSERT_EQUAL_UINT16(5012, s.usage[1].min);

  s = sentinel();
  TEST_ASSERT_TRUE(parse(hb("1"), s));                                   // no usage key
  TEST_ASSERT_FALSE(s.usage[0].has);
  TEST_ASSERT_FALSE(s.usage[1].has);

  TEST_ASSERT_TRUE(parse(hb("1", ",\"usage\":{\"7d\":{\"pct\":0,\"min\":0}}"), s));   // one window
  TEST_ASSERT_FALSE(s.usage[0].has);
  TEST_ASSERT_TRUE(s.usage[1].has);
  TEST_ASSERT_EQUAL_UINT8(0, s.usage[1].pct);

  TEST_ASSERT_TRUE(parse(hb("1", ",\"usage\":{}"), s));
  TEST_ASSERT_FALSE(s.usage[0].has || s.usage[1].has);
  TEST_ASSERT_TRUE(parse(hb("1", ",\"usage\":null"), s));
  TEST_ASSERT_FALSE(s.usage[0].has || s.usage[1].has);

  // boundaries, null window = absent, unknown members ignored
  TEST_ASSERT_TRUE(parse(hb("1", ",\"usage\":{\"5h\":{\"pct\":100,\"min\":20160,\"x\":\"y\"},\"7d\":null,\"spend\":{\"a\":[1]}}"), s));
  TEST_ASSERT_EQUAL_UINT8(100, s.usage[0].pct);
  TEST_ASSERT_EQUAL_UINT16(cfg::kUsageMinMax, s.usage[0].min);
  TEST_ASSERT_FALSE(s.usage[1].has);
}

// F1 forbidden result: a malformed usage is accepted or changes `out`.
void test_reject_usage() {
  const std::string bad[] = {
      ",\"usage\":1",
      ",\"usage\":\"5h\"",
      ",\"usage\":[]",
      ",\"usage\":true",
      ",\"usage\":{\"5h\":1}",
      ",\"usage\":{\"5h\":[24,134]}",
      ",\"usage\":{\"5h\":{\"pct\":24}}",
      ",\"usage\":{\"5h\":{\"min\":134}}",
      ",\"usage\":{\"5h\":{\"pct\":101,\"min\":1}}",
      ",\"usage\":{\"5h\":{\"pct\":-1,\"min\":1}}",
      ",\"usage\":{\"5h\":{\"pct\":1.5,\"min\":1}}",
      ",\"usage\":{\"5h\":{\"pct\":\"24\",\"min\":1}}",
      ",\"usage\":{\"5h\":{\"pct\":true,\"min\":1}}",
      ",\"usage\":{\"5h\":{\"pct\":24,\"min\":20161}}",
      ",\"usage\":{\"5h\":{\"pct\":24,\"min\":-1}}",
      ",\"usage\":{\"5h\":{\"pct\":24,\"min\":2.5}}",
      ",\"usage\":{\"5h\":{\"pct\":24,\"min\":70000}}",
      ",\"usage\":{\"5h\":{\"pct\":24,\"min\":1},\"7d\":{\"pct\":500,\"min\":1}}",   // second window bad
  };
  for (const auto& b : bad) expectRejected(hb("1", b));
}

void test_invalid_usage_does_not_change_state() {
  Pipeline pl;
  pl.sm.begin(1000);
  pl.feed(hb("1", kUsage5h7d) + "\n", 1000);
  TEST_ASSERT_EQUAL_UINT32(1, pl.accepted);
  const Snapshot before = pl.sm.snapshot();
  pl.feed(hb("1", ",\"usage\":{\"5h\":{\"pct\":101,\"min\":1}}") + "\n", 2000);
  pl.feed(hb("2", ",\"usage\":[1]") + "\n", 2000);
  TEST_ASSERT_EQUAL_UINT32(1, pl.accepted);
  TEST_ASSERT_EQUAL_MEMORY(&before, &pl.sm.snapshot(), sizeof(Snapshot));
}

// F2 forbidden result: a usage-only change (minute countdown, or a percent
// change) restarts the blank timer, so the panel would never go dark (81df4d1).
static Snapshot withUsage(Snapshot s, uint8_t pct, uint16_t min) {
  s.usage[0] = UsageWindow{true, pct, min};
  s.usage[1] = UsageWindow{true, 41, static_cast<uint16_t>(min + 3000)};
  return s;
}

void test_usage_change_is_not_activity() {
  StateMachine sm;
  sm.begin(0);
  sm.onHeartbeat(withUsage(snap(1, 0, 0, false), 10, 300), 0);
  sm.update(0);
  uint16_t min = 300;
  uint8_t pct = 10;
  for (uint32_t t = 10000; t <= cfg::kBlankAfterMs; t += 10000) {
    if (t % 60000 == 0) min--;          // countdown every minute
    if (t % 90000 == 0) pct++;          // and a percent change now and then
    sm.onHeartbeat(withUsage(snap(1, 0, 0, false), pct, min), t);
    sm.update(t);
  }
  TEST_ASSERT_TRUE(sm.connected(cfg::kBlankAfterMs));
  TEST_ASSERT_TRUE(sm.blank(cfg::kBlankAfterMs));
  TEST_ASSERT_EQUAL_UINT8(pct, sm.snapshot().usage[0].pct);   // values still taken over
  // a real state change still wakes
  sm.onHeartbeat(withUsage(snap(1, 1, 0, false), pct, min), cfg::kBlankAfterMs + 1);
  TEST_ASSERT_FALSE(sm.blank(cfg::kBlankAfterMs + 1));
}

// F3: usage row text
static std::string fmt(const Snapshot& s) {
  char buf[64];
  const size_t n = formatUsage(s, buf, sizeof(buf));
  TEST_ASSERT_EQUAL_size_t(strlen(buf), n);
  TEST_ASSERT_TRUE(n <= static_cast<size_t>(cfg::kUsageMaxChars));
  return std::string(buf);
}

static Snapshot usageSnap(bool h5, uint8_t p5, uint16_t m5, bool d7, uint8_t p7, uint16_t m7) {
  Snapshot s = {};
  s.usage[0] = UsageWindow{h5, p5, m5};
  s.usage[1] = UsageWindow{d7, p7, m7};
  return s;
}

void test_format_usage() {
  TEST_ASSERT_EQUAL_STRING("5h 24% 2:14  7d 41% 3d", fmt(usageSnap(true, 24, 134, true, 41, 5012)).c_str());
  TEST_ASSERT_EQUAL_STRING("", fmt(usageSnap(false, 0, 0, false, 0, 0)).c_str());
  TEST_ASSERT_EQUAL_STRING("7d 0% 0:00", fmt(usageSnap(false, 0, 0, true, 0, 0)).c_str());
  TEST_ASSERT_EQUAL_STRING("5h 5% 0:59", fmt(usageSnap(true, 5, 59, false, 0, 0)).c_str());
  TEST_ASSERT_EQUAL_STRING("5h 1% 9:59", fmt(usageSnap(true, 1, 599, false, 0, 0)).c_str());
  TEST_ASSERT_EQUAL_STRING("7d 1% 10h", fmt(usageSnap(false, 0, 0, true, 1, 600)).c_str());
  TEST_ASSERT_EQUAL_STRING("7d 1% 23h", fmt(usageSnap(false, 0, 0, true, 1, 1439)).c_str());
  TEST_ASSERT_EQUAL_STRING("7d 1% 1d", fmt(usageSnap(false, 0, 0, true, 1, 1440)).c_str());
  TEST_ASSERT_EQUAL_STRING("7d 1% 14d", fmt(usageSnap(false, 0, 0, true, 1, cfg::kUsageMinMax)).c_str());
  // worst case: two spaces would make 26 characters, so one space is used
  TEST_ASSERT_EQUAL_STRING("5h 100% 4:59 7d 100% 9:59", fmt(usageSnap(true, 100, 299, true, 100, 599)).c_str());
  TEST_ASSERT_EQUAL_STRING("5h 100% 4:59  7d 100% 6d", fmt(usageSnap(true, 100, 299, true, 100, 9000)).c_str());
  // small buffers never overflow
  char tiny[4];
  formatUsage(usageSnap(true, 100, 299, true, 100, 599), tiny, sizeof(tiny));
  TEST_ASSERT_EQUAL_STRING("5h ", tiny);
  TEST_ASSERT_EQUAL_size_t(0, formatUsage(usageSnap(true, 1, 1, true, 1, 1), nullptr, 10));
}

// D2 (b): 5 s every 30 s, and 5 s after a percent change; never without data.
void test_usage_gate() {
  UsageGate g;
  const Snapshot none = usageSnap(false, 0, 0, false, 0, 0);
  TEST_ASSERT_FALSE(g.visible(none, 1000));
  TEST_ASSERT_FALSE(g.visible(none, 30000));                 // period start, but no data

  const Snapshot a = usageSnap(true, 24, 134, true, 41, 5012);
  TEST_ASSERT_TRUE(g.visible(a, 40000));                      // data appeared: change
  TEST_ASSERT_TRUE(g.visible(a, 40000 + cfg::kUsageShowMs - 1));
  TEST_ASSERT_FALSE(g.visible(a, 40000 + cfg::kUsageShowMs));   // 45 s: hidden
  TEST_ASSERT_FALSE(g.visible(a, 59999));
  TEST_ASSERT_TRUE(g.visible(a, 60000));                      // period start
  TEST_ASSERT_TRUE(g.visible(a, 64999));
  TEST_ASSERT_FALSE(g.visible(a, 65000));

  const Snapshot countdown = usageSnap(true, 24, 133, true, 41, 5011);
  TEST_ASSERT_FALSE(g.visible(countdown, 70000));             // minutes only: no change
  const Snapshot more = usageSnap(true, 25, 133, true, 41, 5011);
  TEST_ASSERT_TRUE(g.visible(more, 75000));                   // percent change
  TEST_ASSERT_TRUE(g.visible(more, 79999));
  TEST_ASSERT_FALSE(g.visible(more, 80000));
  const Snapshot gone = usageSnap(false, 0, 0, true, 41, 5011);
  TEST_ASSERT_TRUE(g.visible(gone, 85000));                   // a window disappearing is a change
  TEST_ASSERT_FALSE(g.visible(none, 90000));                  // nothing left: hidden even at period start

  // Duty cycle over 10 minutes without changes: at most kUsageShowMs / kUsageEveryMs.
  UsageGate h;
  h.visible(a, 0);
  uint32_t on = 0;
  for (uint32_t t = 1000000; t < 1600000; t += 100) on += h.visible(a, t);
  TEST_ASSERT_EQUAL_UINT32(6000 * cfg::kUsageShowMs / cfg::kUsageEveryMs, on);
}

void test_persona_names() {
  TEST_ASSERT_EQUAL_STRING("attention", personaName(kAttention));
  TEST_ASSERT_EQUAL_STRING("idle", personaName(static_cast<Persona>(200)));
  for (int p = 0; p < kPersonaCount; p++)
    TEST_ASSERT_TRUE(strlen(personaName(static_cast<Persona>(p))) <= static_cast<size_t>(cfg::kNameMaxChars));
}

// ---------------------------------------------------------------- shared vectors
// test/vectors/heartbeat.jsonl is read by this test and by the daemon's
// test/contract.test.ts: the lines the daemon writes are the lines the board
// accepts. Forbidden result: the file is missing or short and the test passes.
static FILE* openVector(const char* name) {
  // Next to this test's folder; __FILE__ is relative to the project or absolute.
  std::string dir = __FILE__;
  for (int up = 0; up < 2; up++) {
    const size_t cut = dir.find_last_of("/\\");
    dir = cut == std::string::npos ? std::string(".") : dir.substr(0, cut);
  }
  FILE* f = fopen((dir + "/vectors/" + name).c_str(), "rb");
  if (!f) f = fopen((std::string("test/vectors/") + name).c_str(), "rb");
  return f;
}

void test_shared_heartbeat_vectors() {
  FILE* f = openVector("heartbeat.jsonl");
  TEST_ASSERT_NOT_NULL_MESSAGE(f, "test/vectors/heartbeat.jsonl not found");
  static char buf[8192];
  int count = 0, accepted = 0, rejected = 0, withState = 0, withQ = 0, badQ = 0;
  while (fgets(buf, sizeof(buf), f)) {
    if (buf[0] != '{') continue;
    JsonDocument v;
    TEST_ASSERT_FALSE_MESSAGE(static_cast<bool>(deserializeJson(v, buf)), "vector line is not JSON");
    const char* name = v["name"] | "?";
    std::string line = v["line"] | "";
    const size_t padTo = v["padTo"] | 0;
    if (padTo > line.size()) line.append(padTo - line.size(), ' ');   // trailing JSON whitespace
    const bool accept = v["accept"] | false;
    count++;

    Snapshot s = sentinel();
    const Snapshot before = s;
    TEST_ASSERT_EQUAL_MESSAGE(accept, parse(line, s), name);
    Pipeline p;                                   // the same through the line reader
    p.feed(line + "\n", 1000);
    TEST_ASSERT_EQUAL_UINT32_MESSAGE(accept ? 1 : 0, p.accepted, name);
    if (!accept) {
      TEST_ASSERT_EQUAL_MEMORY_MESSAGE(&before, &s, sizeof(s), name);
      rejected++;
      continue;
    }
    accepted++;
    if (strstr(name, "bad q dropped") != nullptr) badQ++;
    JsonObjectConst e = v["expect"];
    TEST_ASSERT_EQUAL_MESSAGE(e["total"].as<int>(), s.total, name);
    TEST_ASSERT_EQUAL_MESSAGE(e["running"].as<int>(), s.running, name);
    TEST_ASSERT_EQUAL_MESSAGE(e["waiting"].as<int>(), s.waiting, name);
    TEST_ASSERT_EQUAL_MESSAGE(e["completed"].as<bool>(), s.completed, name);
    TEST_ASSERT_EQUAL_STRING_MESSAGE(e["msg"] | "", s.msg, name);
    TEST_ASSERT_TRUE_MESSAGE(strlen(s.msg) <= static_cast<size_t>(cfg::kMsgMaxChars), name);
    // "state" in a vector: the scene the board must read ("?" = none). Absent = none.
    TEST_ASSERT_EQUAL_STRING_MESSAGE(e["state"] | "?", sceneName(static_cast<Scene>(s.scene)), name);
    TEST_ASSERT_EQUAL_MESSAGE(e["sub"] | 0, s.sub, name);
    if (!e["state"].isNull()) withState++;
    for (int i = 0; i < cfg::kUsageWindows; i++) {
      JsonVariantConst w = e["usage"][usageKey(i)];
      TEST_ASSERT_EQUAL_MESSAGE(!w.isNull(), s.usage[i].has, name);
      if (w.isNull()) continue;
      TEST_ASSERT_EQUAL_MESSAGE(w["pct"].as<int>(), s.usage[i].pct, name);
      TEST_ASSERT_EQUAL_MESSAGE(w["min"].as<int>(), s.usage[i].min, name);
      if (v["usageLimits"] | false) {
        TEST_ASSERT_EQUAL_MESSAGE(100, s.usage[i].pct, name);
        TEST_ASSERT_EQUAL_MESSAGE(cfg::kUsageMinMax, s.usage[i].min, name);
      }
    }
    // Contract Q: "q" in expect = what the board keeps; absent = none kept (no q, or a bad one dropped).
    JsonVariantConst eq = e["q"];
    if (eq.isNull()) {
      TEST_ASSERT_FALSE_MESSAGE(s.q.hasAge || s.q.hasCtx || s.q.mdl[0] != '\0' || s.q.tools != 0, name);
    } else {
      withQ++;
      TEST_ASSERT_EQUAL_MESSAGE(!eq["age"].isNull(), s.q.hasAge, name);
      if (s.q.hasAge) TEST_ASSERT_EQUAL_UINT32_MESSAGE(eq["age"].as<uint32_t>(), s.q.age, name);
      TEST_ASSERT_EQUAL_MESSAGE(!eq["ctx"].isNull(), s.q.hasCtx, name);
      if (s.q.hasCtx) TEST_ASSERT_EQUAL_MESSAGE(eq["ctx"].as<int>(), s.q.ctx, name);
      TEST_ASSERT_EQUAL_STRING_MESSAGE(eq["mdl"] | "", s.q.mdl, name);
      JsonArrayConst tl = eq["tl"];
      TEST_ASSERT_EQUAL_MESSAGE(tl.size(), s.q.tools, name);
      for (size_t i = 0; i < tl.size(); i++) {
        TEST_ASSERT_EQUAL_STRING_MESSAGE(tl[i][0].as<const char*>(), s.q.toolName[i], name);
        TEST_ASSERT_EQUAL_MESSAGE(tl[i][1].as<int>(), s.q.toolCount[i], name);
      }
    }
    if (v["err"] | false) {
      TEST_ASSERT_EQUAL_INT_MESSAGE(0, strncmp(s.msg, cfg::kErrPrefix, sizeof(cfg::kErrPrefix) - 1), name);
    }
    if (padTo > 0) TEST_ASSERT_EQUAL_MESSAGE(cfg::kLineCap - 1, padTo, name);   // the longest accepted line
  }
  fclose(f);
  TEST_ASSERT_TRUE_MESSAGE(count >= 18, "heartbeat.jsonl is shorter than expected");
  TEST_ASSERT_TRUE(accepted >= 12 && rejected >= 6);
  TEST_ASSERT_TRUE_MESSAGE(withState >= kSceneCount - 1, "every scene needs a vector");
  TEST_ASSERT_TRUE_MESSAGE(withQ >= 4, "contract Q: q vectors are missing");
  TEST_ASSERT_TRUE_MESSAGE(badQ >= 7, "contract Q: dropped-q vectors are missing");
}

// Contract H step 3. Pass: every scene has a word no longer than the name row,
// words map back to their scene, unknown words are "none".
// Forbidden: a zeroed Snapshot reads as a real scene.
void test_scene_names() {
  for (int i = kScSleep; i < kSceneCount; i++) {
    const Scene sc = static_cast<Scene>(i);
    TEST_ASSERT_EQUAL(sc, sceneFromName(sceneName(sc)));
    TEST_ASSERT_TRUE(strlen(sceneName(sc)) <= static_cast<size_t>(cfg::kNameMaxChars));
  }
  TEST_ASSERT_EQUAL(kSceneNone, sceneFromName("?"));
  TEST_ASSERT_EQUAL(kSceneNone, sceneFromName(""));
  TEST_ASSERT_EQUAL(kSceneNone, sceneFromName("Working"));
  TEST_ASSERT_EQUAL(kSceneNone, sceneFromName("working "));
  TEST_ASSERT_EQUAL(kSceneNone, sceneFromName(nullptr));
  TEST_ASSERT_EQUAL_STRING("?", sceneName(static_cast<Scene>(200)));
  Snapshot zero = {};
  TEST_ASSERT_EQUAL(kSceneNone, zero.scene);
}

// ---------------------------------------------------------------- contract H step 4
static Snapshot snapScene(Scene sc, uint8_t total = 1, uint8_t running = 0, uint8_t waiting = 0, bool completed = false) {
  Snapshot s = {};
  s.total = total; s.running = running; s.waiting = waiting; s.completed = completed;
  s.scene = sc;
  return s;
}

// Pass: every scene is drawn by the persona in the approved table.
// Forbidden: a value outside the enum returns anything but idle.
void test_scene_persona_table() {
  TEST_ASSERT_EQUAL(kSleep, scenePersona(kScSleep));
  TEST_ASSERT_EQUAL(kIdle, scenePersona(kScIdle));
  TEST_ASSERT_EQUAL(kBusy, scenePersona(kScThinking));
  TEST_ASSERT_EQUAL(kBusy, scenePersona(kScWorking));
  TEST_ASSERT_EQUAL(kBusy, scenePersona(kScSubagent));
  TEST_ASSERT_EQUAL(kBusy, scenePersona(kScCompact));
  TEST_ASSERT_EQUAL(kAttention, scenePersona(kScPermission));
  TEST_ASSERT_EQUAL(kAttention, scenePersona(kScNotify));
  TEST_ASSERT_EQUAL(kCelebrate, scenePersona(kScDone));
  TEST_ASSERT_EQUAL(kDizzy, scenePersona(kScError));
  TEST_ASSERT_EQUAL(kIdle, scenePersona(kSceneNone));
  TEST_ASSERT_EQUAL(kIdle, scenePersona(static_cast<Scene>(200)));
}

// Contract H step 5. Pass: five scenes have a pack slot of their own, the
// other five use their persona's. Forbidden: a slot outside the v2 table.
void test_scene_pack_state_table() {
  TEST_ASSERT_EQUAL(pet::kStThinking, scenePackState(kScThinking));
  TEST_ASSERT_EQUAL(pet::kStSubagent, scenePackState(kScSubagent));
  TEST_ASSERT_EQUAL(pet::kStCompact, scenePackState(kScCompact));
  TEST_ASSERT_EQUAL(pet::kStPermission, scenePackState(kScPermission));
  TEST_ASSERT_EQUAL(pet::kStNotify, scenePackState(kScNotify));
  TEST_ASSERT_EQUAL(kBusy, scenePackState(kScWorking));
  TEST_ASSERT_EQUAL(kCelebrate, scenePackState(kScDone));
  TEST_ASSERT_EQUAL(kDizzy, scenePackState(kScError));
  TEST_ASSERT_EQUAL(kSleep, scenePackState(kScSleep));
  TEST_ASSERT_EQUAL(kIdle, scenePackState(kScIdle));
  TEST_ASSERT_EQUAL(kIdle, scenePackState(kSceneNone));
  for (int i = 0; i < 256; i++) {
    const int slot = scenePackState(static_cast<Scene>(i));
    TEST_ASSERT_TRUE(slot >= 0 && slot < pet::kStatesV2);
  }
}

// Pass: with "st" the scene is the heartbeat's, whatever the counts say; the
// persona is its fallback. Forbidden: the counts override a named scene.
void test_scene_from_heartbeat_wins() {
  StateMachine sm;
  sm.begin(0);
  for (int i = kScSleep; i < kSceneCount; i++) {
    const Scene sc = static_cast<Scene>(i);
    // Counts that alone would say "permission" (waiting > 0).
    sm.onHeartbeat(snapScene(sc, 3, 1, 1, true), 1000);
    TEST_ASSERT_EQUAL(scenePersona(sc), sm.update(1000));
    TEST_ASSERT_EQUAL(sc, sm.scene());
  }
}

// Pass: without "st" (protocol 1, or a word this firmware does not know) the
// counts decide exactly as before, and the scene names what they mean.
void test_scene_from_counts_without_st() {
  StateMachine sm;
  sm.begin(0);
  TEST_ASSERT_EQUAL(kIdle, sm.update(0));               // not connected
  TEST_ASSERT_EQUAL(kScIdle, sm.scene());
  struct { uint8_t total, running, waiting; bool completed; Persona p; Scene sc; } const cases[] = {
      {0, 0, 0, false, kSleep, kScSleep},     {1, 0, 0, false, kIdle, kScIdle},
      {1, 1, 0, false, kBusy, kScWorking},    {2, 1, 1, false, kAttention, kScPermission},
      {1, 0, 0, true, kCelebrate, kScDone},   {2, 1, 1, true, kAttention, kScPermission},
  };
  for (const auto& c : cases) {
    sm.onHeartbeat(snapScene(kSceneNone, c.total, c.running, c.waiting, c.completed), 1000);
    TEST_ASSERT_EQUAL(c.p, sm.update(1000));
    TEST_ASSERT_EQUAL(c.sc, sm.scene());
  }
  // Stale connection: back to idle, whatever the last heartbeat named.
  sm.onHeartbeat(snapScene(kScWorking, 1, 1), 2000);
  TEST_ASSERT_EQUAL(kBusy, sm.update(2000));
  TEST_ASSERT_EQUAL(kIdle, sm.update(2000 + cfg::kConnectedMs + 1));
  TEST_ASSERT_EQUAL(kScIdle, sm.scene());
}

// Pass: an "err:" msg gives the dizzy one-shot only for a heartbeat without
// "st"; with "st" the daemon's error scene is the only source.
// Forbidden: dizzy shown while the daemon says thinking.
void test_error_one_shot_only_without_st() {
  StateMachine legacy;
  legacy.begin(0);
  Snapshot a = snapScene(kSceneNone);
  strcpy(a.msg, "err:rate_limit");
  legacy.onHeartbeat(a, 1000);
  TEST_ASSERT_EQUAL(kDizzy, legacy.update(1000));
  TEST_ASSERT_EQUAL(kScError, legacy.scene());
  TEST_ASSERT_EQUAL(kIdle, legacy.update(1000 + cfg::kErrDizzyMs));

  StateMachine named;
  named.begin(0);
  Snapshot b = snapScene(kScThinking, 1, 1);
  strcpy(b.msg, "err:rate_limit");
  named.onHeartbeat(b, 1000);
  TEST_ASSERT_EQUAL(kBusy, named.update(1000));
  TEST_ASSERT_EQUAL(kScThinking, named.scene());
  Snapshot c = snapScene(kScError);
  strcpy(c.msg, "err:rate_limit");
  named.onHeartbeat(c, 2000);
  TEST_ASSERT_EQUAL(kDizzy, named.update(2000));
  TEST_ASSERT_EQUAL(kScError, named.scene());
  Snapshot d = snapScene(kScIdle);
  strcpy(d.msg, "err:rate_limit");
  named.onHeartbeat(d, 4000);
  TEST_ASSERT_EQUAL(kIdle, named.update(4000));           // the daemon ended it; no second dizzy
}

// Pass: a scene change that keeps the persona and the counts (thinking ->
// working) is activity; an identical heartbeat is not.
// Forbidden: a dark panel while the scene still changes.
void test_scene_change_is_activity() {
  StateMachine sm;
  sm.begin(0);
  sm.onHeartbeat(snapScene(kScThinking, 1, 1), 1000);
  sm.update(1000);
  const uint32_t t1 = 1000 + cfg::kBlankAfterMs - 1000;
  sm.onHeartbeat(snapScene(kScThinking, 1, 1), t1);       // keepalive: not activity
  sm.update(t1);
  TEST_ASSERT_TRUE(sm.blank(1000 + cfg::kBlankAfterMs));
  StateMachine sm2;
  sm2.begin(0);
  sm2.onHeartbeat(snapScene(kScThinking, 1, 1), 1000);
  sm2.update(1000);
  sm2.onHeartbeat(snapScene(kScWorking, 1, 1), t1);       // same persona (busy), other scene
  TEST_ASSERT_EQUAL(kBusy, sm2.update(t1));
  TEST_ASSERT_FALSE(sm2.blank(1000 + cfg::kBlankAfterMs));
  TEST_ASSERT_TRUE(sm2.blank(t1 + cfg::kBlankAfterMs));
}

// ---------------------------------------------------------------- contract S step S2 minimal
// Pass: one second of 880 Hz that starts and ends at zero, never above the
// low peak, rising and falling smoothly.
// Forbidden: a sample above kPeak (loud), a step at either end (pop noise),
// anything but silence after the end.
void test_tone_samples() {
  TEST_ASSERT_EQUAL_UINT32(16000, testtone::kRate);
  TEST_ASSERT_EQUAL_UINT32(testtone::kRate, testtone::kFrames);
  TEST_ASSERT_TRUE(testtone::kPeak <= 32767 / 4);          // a quarter of full scale at most
  TEST_ASSERT_EQUAL_INT16(0, testtone::sample(0));
  TEST_ASSERT_EQUAL_INT16(0, testtone::sample(testtone::kFrames - 1));
  TEST_ASSERT_EQUAL_INT16(0, testtone::sample(testtone::kFrames));
  TEST_ASSERT_EQUAL_INT16(0, testtone::sample(0xFFFFFFFFu));
  int maxAbs = 0, maxStep = 0, crossings = 0;
  int prev = 0;
  for (uint32_t n = 0; n < testtone::kFrames; n++) {
    const int v = testtone::sample(n);
    const int a = v < 0 ? -v : v;
    if (a > maxAbs) maxAbs = a;
    const int step = v > prev ? v - prev : prev - v;
    if (step > maxStep) maxStep = step;
    if (n > 0 && ((prev < 0 && v >= 0) || (prev >= 0 && v < 0))) crossings++;
    prev = v;
  }
  TEST_ASSERT_TRUE(maxAbs <= testtone::kPeak);
  TEST_ASSERT_TRUE(maxAbs >= testtone::kPeak * 95 / 100);   // the middle is at full (low) level
  // The largest step of an 880 Hz sine at this peak and rate is
  // 2*pi*880/16000 * kPeak = 2765; nothing may jump more than that.
  TEST_ASSERT_TRUE(maxStep <= 2775);
  // 880 Hz for one second crosses zero 1760 times (a few less with the fades' rounding).
  TEST_ASSERT_INT_WITHIN(8, 1760, crossings);
  // The fade: inside the first and last 30 ms the level stays below the line.
  for (uint32_t n = 0; n < testtone::kFadeFrames; n++) {
    const int limit = static_cast<int>(static_cast<uint64_t>(testtone::kPeak) * n / testtone::kFadeFrames) + 1;
    const int head = testtone::sample(n), tail = testtone::sample(testtone::kFrames - 1 - n);
    TEST_ASSERT_TRUE((head < 0 ? -head : head) <= limit);
    TEST_ASSERT_TRUE((tail < 0 ? -tail : tail) <= limit);
  }
}

// Volume test (2026-11-16). Pass: only a plain number up to the limit.
// Forbidden: a value above the limit, or text that is not a number, is played.
void test_tone_volume_argument() {
  TEST_ASSERT_EQUAL_INT(0, testtone::parseVolume("0", 77));
  TEST_ASSERT_EQUAL_INT(50, testtone::parseVolume("50", 77));
  TEST_ASSERT_EQUAL_INT(77, testtone::parseVolume("77", 77));
  TEST_ASSERT_EQUAL_INT(7, testtone::parseVolume("007", 77));
  const char* const bad[] = {"", " ", "78", "85", "100", "999", "1000", "0077", "-1", "+5", "5 ", " 5", "5.0",
                             "7a", "a7", "0x10", "77\n", "seven"};
  for (const char* b : bad) TEST_ASSERT_EQUAL_INT_MESSAGE(-1, testtone::parseVolume(b, 77), b);
  TEST_ASSERT_EQUAL_INT(-1, testtone::parseVolume(nullptr, 77));
  TEST_ASSERT_EQUAL_INT(-1, testtone::parseVolume("61", 60));
}

// ---------------------------------------------------------------- contract S3: clips
using testtone::Clip;

// Pass: every clip starts and ends at zero, never exceeds the low peak, the
// test tone has no step larger than its 880 Hz can make, and the three state
// sounds are within their limit and differ from each other.
// Forbidden: a loud sample, a click at either end, sound after the end, two
// equal clips. (Since 2026-12-07 the four built-in clips are sound files.)
void test_clips() {
  const Clip all[] = {Clip::kDone, Clip::kPermission, Clip::kNotify, Clip::kBlip, Clip::kTest};
  for (Clip c : all) {
    const uint32_t frames = testtone::clipFrames(c);
    TEST_ASSERT_TRUE(frames > 0);
    TEST_ASSERT_EQUAL_INT16(0, testtone::clipSample(c, 0));
    TEST_ASSERT_EQUAL_INT16(0, testtone::clipSample(c, frames - 1));
    TEST_ASSERT_EQUAL_INT16(0, testtone::clipSample(c, frames));
    TEST_ASSERT_EQUAL_INT16(0, testtone::clipSample(c, 0xFFFFFFFFu));
    int prev = 0, maxAbs = 0, maxStep = 0;
    for (uint32_t n = 0; n < frames; n++) {
      const int v = testtone::clipSample(c, n);
      if ((v < 0 ? -v : v) > maxAbs) maxAbs = v < 0 ? -v : v;
      const int step = v > prev ? v - prev : prev - v;
      if (step > maxStep) maxStep = step;
      prev = v;
    }
    TEST_ASSERT_TRUE(maxAbs <= testtone::kPeak);
    TEST_ASSERT_TRUE(maxAbs >= testtone::kPeak * 9 / 10);
    // The test tone is 880 Hz: 2*pi*880/16000 * kPeak = 2765 per sample at most.
    if (c == Clip::kTest) TEST_ASSERT_TRUE(maxStep <= 2775);
  }
  for (Clip c : {Clip::kDone, Clip::kPermission, Clip::kNotify}) {
    TEST_ASSERT_TRUE(testtone::clipFrames(c) <= testtone::kStateClipMaxFrames);
  }
  TEST_ASSERT_TRUE(testtone::clipFrames(Clip::kBlip) <= testtone::kBlipMaxFrames);
  TEST_ASSERT_EQUAL_UINT32(testtone::kFrames, testtone::clipFrames(Clip::kTest));
  TEST_ASSERT_EQUAL_UINT32(0, testtone::clipFrames(Clip::kCount));
  TEST_ASSERT_EQUAL_UINT32(0, testtone::clipFrames(Clip::kNone));
  TEST_ASSERT_EQUAL_INT16(0, testtone::clipSample(Clip::kNone, 5));
  // Told apart: by length, or by content where the length is the same.
  auto differs = [](Clip a, Clip b) {
    if (testtone::clipFrames(a) != testtone::clipFrames(b)) return true;
    for (uint32_t n = 0; n < testtone::clipFrames(a); n++)
      if (testtone::clipSample(a, n) != testtone::clipSample(b, n)) return true;
    return false;
  };
  TEST_ASSERT_TRUE(differs(Clip::kDone, Clip::kPermission));
  TEST_ASSERT_TRUE(differs(Clip::kDone, Clip::kNotify));
  TEST_ASSERT_TRUE(differs(Clip::kPermission, Clip::kNotify));
}

// Pass: a sound only on entering done / permission / notify.
// Forbidden: a sound at boot, while muted, on staying in a scene, for any
// other scene; done or notify inside the cooldown; a permission sound lost
// to the cooldown.
void test_sound_policy() {
  testtone::SoundPolicy p;
  TEST_ASSERT_TRUE(Clip::kNone == p.onScene(kScDone, 0, false));            // the first scene after boot
  TEST_ASSERT_TRUE(Clip::kNone == p.onScene(kScDone, 100, false));          // staying
  TEST_ASSERT_TRUE(Clip::kNone == p.onScene(kScThinking, 200, false));
  TEST_ASSERT_TRUE(Clip::kNone == p.onScene(kScWorking, 300, false));
  TEST_ASSERT_TRUE(Clip::kDone == p.onScene(kScDone, 1000, false));
  TEST_ASSERT_TRUE(Clip::kNone == p.onScene(kScDone, 1100, false));         // no repeat
  TEST_ASSERT_TRUE(Clip::kNone == p.onScene(kScIdle, 2000, false));
  // notify 4 s after the done sound: inside the cooldown
  TEST_ASSERT_TRUE(Clip::kNone == p.onScene(kScNotify, 5000, false));
  TEST_ASSERT_TRUE(Clip::kNone == p.onScene(kScIdle, 6000, false));
  // permission inside the cooldown is still played
  TEST_ASSERT_TRUE(Clip::kPermission == p.onScene(kScPermission, 7000, false));
  TEST_ASSERT_TRUE(Clip::kNone == p.onScene(kScThinking, 7500, false));
  TEST_ASSERT_TRUE(Clip::kPermission == p.onScene(kScPermission, 8000, false));   // a second request
  TEST_ASSERT_TRUE(Clip::kNone == p.onScene(kScWorking, 8500, false));
  // The cooldown counts from the last sound played (8000), to the millisecond.
  TEST_ASSERT_TRUE(Clip::kNone == p.onScene(kScDone, 8000 + testtone::kCooldownMs - 1, false));
  TEST_ASSERT_TRUE(Clip::kNone == p.onScene(kScIdle, 8000 + testtone::kCooldownMs, false));
  TEST_ASSERT_TRUE(Clip::kNotify == p.onScene(kScNotify, 8000 + testtone::kCooldownMs + 1, false));
  // No other scene makes a sound.
  for (Scene sc : {kScSleep, kScIdle, kScThinking, kScWorking, kScSubagent, kScCompact, kScError, kSceneNone}) {
    testtone::SoundPolicy q;
    q.onScene(kScDone, 0, false);
    TEST_ASSERT_TRUE(Clip::kNone == q.onScene(sc, 100000, false));
  }
  // Muted: nothing, and the scene entered while muted does not sound later.
  testtone::SoundPolicy m;
  m.onScene(kScIdle, 0, false);
  TEST_ASSERT_TRUE(Clip::kNone == m.onScene(kScPermission, 100000, true));
  TEST_ASSERT_TRUE(Clip::kNone == m.onScene(kScPermission, 100100, false));   // unmuted, same scene
  TEST_ASSERT_TRUE(Clip::kNone == m.onScene(kScThinking, 100200, false));
  TEST_ASSERT_TRUE(Clip::kPermission == m.onScene(kScPermission, 100300, false));
  // millis() wrap-around inside the cooldown.
  testtone::SoundPolicy w;
  w.onScene(kScIdle, 0xFFFFF000u, false);
  TEST_ASSERT_TRUE(Clip::kDone == w.onScene(kScDone, 0xFFFFFF00u, false));
  w.onScene(kScIdle, 0xFFFFFF80u, false);
  TEST_ASSERT_TRUE(Clip::kNone == w.onScene(kScNotify, 0x00000100u, false));   // 512 ms later
}

// Contract V. Pass: the steps off, 20, 30 ... 100; a value between steps moves
// to the next step. Forbidden: a value outside 0..100 comes out.
void test_volume_steps() {
  TEST_ASSERT_EQUAL_INT(100, testtone::kVolumeTop);
  TEST_ASSERT_EQUAL_INT(10, testtone::kVolumeStepCount);
  const int up[][2] = {{0, 20}, {20, 30}, {30, 40}, {60, 70}, {90, 100}, {100, 100}, {55, 60}, {1, 20}, {99, 100},
                       {-5, 0}, {200, 100}};
  for (const auto& c : up) TEST_ASSERT_EQUAL_INT(c[1], testtone::volumeStep(c[0], true));
  const int down[][2] = {{100, 90}, {70, 60}, {30, 20}, {20, 0}, {0, 0}, {55, 50}, {1, 0}, {200, 100}, {-5, 0}};
  for (const auto& c : down) TEST_ASSERT_EQUAL_INT(c[1], testtone::volumeStep(c[0], false));
  for (int v = -10; v <= 300; v++) {
    TEST_ASSERT_TRUE(testtone::volumeStep(v, true) >= 0 && testtone::volumeStep(v, true) <= 100);
    TEST_ASSERT_TRUE(testtone::volumeStep(v, false) >= 0 && testtone::volumeStep(v, false) <= 100);
  }
}

// Contract V. Pass: each step plays at its codec volume (100 -> 77, 70 -> 70,
// 20 -> 55, off -> 0); the codec volume never goes down as the volume goes up.
// Forbidden: any volume gives a codec volume above 77 (hal_audio::kVolumeMax,
// static_asserted against kCodecTop in status_app.cpp), or a volume above 0
// gives silence.
void test_codec_volume() {
  TEST_ASSERT_EQUAL_INT(77, testtone::kCodecTop);
  const int want[][2] = {{0, 0}, {20, 55}, {30, 58}, {40, 61}, {50, 64}, {60, 67}, {70, 70}, {80, 72}, {90, 75},
                         {100, 77}, {-5, 0}, {1, 55}, {19, 55}, {25, 57}, {75, 71}, {95, 76}, {101, 77}, {255, 77}};
  for (const auto& c : want) TEST_ASSERT_EQUAL_INT_MESSAGE(c[1], testtone::codecVolume(c[0]), "codecVolume");
  for (int i = 0; i < testtone::kVolumeStepCount; i++)
    TEST_ASSERT_EQUAL_INT(testtone::kCodecSteps[i], testtone::codecVolume(testtone::kVolumeSteps[i]));
  int last = 0;
  for (int v = -10; v <= 300; v++) {
    const int c = testtone::codecVolume(v);
    TEST_ASSERT_TRUE(c >= last && c <= 77);
    TEST_ASSERT_TRUE(v <= 0 ? c == 0 : c >= 55);
    last = c;
  }
}

// Contract V. Pass: a codec volume stored by older firmware ("vol", 0..70)
// becomes the nearest step; 0 stays off, any sound stays a sound.
// Forbidden: a stored sound turns into off, or a value outside 0..100 is taken.
void test_volume_from_codec() {
  const int want[][2] = {{0, 0}, {20, 20}, {40, 20}, {50, 20}, {55, 20}, {56, 20}, {57, 30}, {60, 40}, {64, 50},
                         {70, 70}, {71, 70}, {77, 100}, {100, 100}};
  for (const auto& c : want) TEST_ASSERT_EQUAL_INT_MESSAGE(c[1], testtone::volumeFromCodec(c[0]), "volumeFromCodec");
  TEST_ASSERT_EQUAL_INT(-1, testtone::volumeFromCodec(-1));
  TEST_ASSERT_EQUAL_INT(-1, testtone::volumeFromCodec(101));
  for (int i = 0; i < testtone::kVolumeStepCount; i++)
    TEST_ASSERT_EQUAL_INT(testtone::kVolumeSteps[i], testtone::volumeFromCodec(testtone::kCodecSteps[i]));
  for (int c = 1; c <= 100; c++) TEST_ASSERT_TRUE(testtone::volumeFromCodec(c) >= 20);
}

// Pass: vol and/or mute, each once, any order. Forbidden: a volume above the
// limit, or any other text, changes a value.
void test_snd_line() {
  int v = 33; bool m = false;
  TEST_ASSERT_TRUE(testtone::parseSnd("vol=60", 100, v, m));
  TEST_ASSERT_EQUAL_INT(60, v); TEST_ASSERT_FALSE(m);
  TEST_ASSERT_TRUE(testtone::parseSnd("mute=1", 100, v, m));
  TEST_ASSERT_EQUAL_INT(60, v); TEST_ASSERT_TRUE(m);                 // vol kept
  TEST_ASSERT_TRUE(testtone::parseSnd("vol=0 mute=0", 100, v, m));
  TEST_ASSERT_EQUAL_INT(0, v); TEST_ASSERT_FALSE(m);
  TEST_ASSERT_TRUE(testtone::parseSnd("mute=1 vol=100", 100, v, m));
  TEST_ASSERT_EQUAL_INT(100, v); TEST_ASSERT_TRUE(m);
  const char* const bad[] = {"", " ", "vol=", "vol=101", "vol=200", "vol=999", "vol=0070", "vol=-1", "vol=6a", "vol= 60",
                             "mute=2", "mute=", "mute=01", "mute=true", "vol=60 ", " vol=60", "vol=60  mute=1",
                             "vol=60 vol=50", "mute=1 mute=0", "vol=60,mute=1", "VOL=60", "volume=60", "vol=60 x=1",
                             "vol=60\tmute=1", "60"};
  for (const char* b : bad) {
    int v2 = 33; bool m2 = true;
    TEST_ASSERT_FALSE_MESSAGE(testtone::parseSnd(b, 100, v2, m2), b);
    TEST_ASSERT_EQUAL_INT_MESSAGE(33, v2, b);
    TEST_ASSERT_TRUE_MESSAGE(m2, b);
  }
  int v3 = 33; bool m3 = false;
  TEST_ASSERT_FALSE(testtone::parseSnd(nullptr, 100, v3, m3));
  TEST_ASSERT_FALSE(testtone::parseSnd("vol=61", 60, v3, m3));
  char out[32];
  TEST_ASSERT_EQUAL_UINT(18, testtone::formatSnd(out, sizeof(out), 60, false));
  TEST_ASSERT_EQUAL_STRING("@snd vol=60 mute=0", out);
  testtone::formatSnd(out, sizeof(out), 0, true);
  TEST_ASSERT_EQUAL_STRING("@snd vol=0 mute=1", out);
  char small[10];
  TEST_ASSERT_EQUAL_UINT(0, testtone::formatSnd(small, sizeof(small), 60, false));
  TEST_ASSERT_EQUAL_STRING("", small);
}

// ---------------------------------------------------------------- contract BS: pet views
// Contract BS (2026-12-05) T1/T2: the built-in sprout replaces the buddy whenever a pack is
// usable. Forbidden: the buddy on show, or in the `pet` cycle, while any pack is usable.
void test_pet_view_boot() {
  using app::PetView;
  TEST_ASSERT_TRUE(app::bootPetView(true, true) == PetView::kStored);
  TEST_ASSERT_TRUE(app::bootPetView(true, false) == PetView::kStored);
  TEST_ASSERT_TRUE(app::bootPetView(false, true) == PetView::kBuiltin);
  TEST_ASSERT_TRUE(app::bootPetView(false, false) == PetView::kBuddy);
}

void test_pet_view_usable() {
  using app::PetView;
  const PetView all[] = {PetView::kStored, PetView::kBuiltin, PetView::kBuddy};
  for (const PetView want : all) {
    for (int m = 0; m < 4; m++) {
      const bool stored = m & 1, builtin = m & 2;
      const PetView got = app::usablePetView(want, stored, builtin);
      if (stored || builtin) TEST_ASSERT_TRUE(got != PetView::kBuddy);
      else TEST_ASSERT_TRUE(got == PetView::kBuddy);
      if (got == PetView::kStored) TEST_ASSERT_TRUE(stored);
      if (got == PetView::kBuiltin) TEST_ASSERT_TRUE(builtin);
    }
  }
  TEST_ASSERT_TRUE(app::usablePetView(PetView::kBuiltin, true, true) == PetView::kBuiltin);
  TEST_ASSERT_TRUE(app::usablePetView(PetView::kStored, false, true) == PetView::kBuiltin);   // pet deleted
  TEST_ASSERT_TRUE(app::usablePetView(PetView::kBuiltin, true, false) == PetView::kStored);
}

void test_pet_view_cycle() {
  using app::PetView;
  TEST_ASSERT_TRUE(app::nextPetView(PetView::kStored, true, true) == PetView::kBuiltin);
  TEST_ASSERT_TRUE(app::nextPetView(PetView::kBuiltin, true, true) == PetView::kStored);
  TEST_ASSERT_TRUE(app::nextPetView(PetView::kBuddy, true, true) == PetView::kStored);
  TEST_ASSERT_TRUE(app::nextPetView(PetView::kBuiltin, false, true) == PetView::kBuiltin);
  TEST_ASSERT_TRUE(app::nextPetView(PetView::kBuddy, false, true) == PetView::kBuiltin);
  TEST_ASSERT_TRUE(app::nextPetView(PetView::kStored, true, false) == PetView::kStored);
  TEST_ASSERT_TRUE(app::nextPetView(PetView::kBuddy, false, false) == PetView::kBuddy);
  // From any start, ten presses never reach the buddy while a pack is usable.
  for (int m = 1; m < 4; m++) {
    const bool stored = m & 1, builtin = m & 2;
    PetView v = app::bootPetView(stored, builtin);
    for (int i = 0; i < 10; i++) {
      v = app::nextPetView(v, stored, builtin);
      TEST_ASSERT_TRUE(v != PetView::kBuddy);
    }
  }
}

// ---------------------------------------------------------------- contract B: buttons
// Pass: the table in status_view.h. Forbidden: a release or an unknown key
// does something; a key on a dark screen changes the volume or turns it off.
void test_button_actions() {
  const Key keys[] = {Key::kMinus, Key::kPlus, Key::kPower};
  for (Key k : keys) {
    TEST_ASSERT_TRUE(ButtonAction::kNone == buttonAction(k, false, false));    // release
    TEST_ASSERT_TRUE(ButtonAction::kNone == buttonAction(k, false, true));
    TEST_ASSERT_TRUE(ButtonAction::kWake == buttonAction(k, true, true));      // dark: wake only
  }
  TEST_ASSERT_TRUE(ButtonAction::kVolumeUp == buttonAction(Key::kPlus, true, false));
  TEST_ASSERT_TRUE(ButtonAction::kVolumeDown == buttonAction(Key::kMinus, true, false));
  TEST_ASSERT_TRUE(ButtonAction::kScreenOff == buttonAction(Key::kPower, true, false));
  for (int k = 3; k < 256; k++) {
    TEST_ASSERT_TRUE(ButtonAction::kNone == buttonAction(static_cast<Key>(k), true, false));
    TEST_ASSERT_TRUE(ButtonAction::kNone == buttonAction(static_cast<Key>(k), true, true));
  }
}

// Pass: a key press starts the blank timer over and wakes a blank panel.
void test_poke_is_activity() {
  StateMachine sm;
  sm.begin(0);
  sm.update(0);
  TEST_ASSERT_TRUE(sm.blank(cfg::kBlankAfterMs));
  sm.poke(cfg::kBlankAfterMs + 5);
  TEST_ASSERT_FALSE(sm.blank(cfg::kBlankAfterMs + 5));
  TEST_ASSERT_FALSE(sm.blank(2 * cfg::kBlankAfterMs + 4));
  TEST_ASSERT_TRUE(sm.blank(2 * cfg::kBlankAfterMs + 5));
}

// P4 step 9. Pass: the answer is exactly the line daemon/src/hello.ts reads
// (daemon/test/hello.test.ts has the same string); only "hello" and
// "hello <something>" are the question.
// Forbidden: an answer cut short in a small buffer; another word taken as hello.
void test_hello_question() {
  TEST_ASSERT_TRUE(app::isHello("hello"));
  TEST_ASSERT_TRUE(app::isHello("hello 1"));
  TEST_ASSERT_TRUE(app::isHello("hello 99 later-field"));
  TEST_ASSERT_TRUE(app::isHello("hello "));
  TEST_ASSERT_FALSE(app::isHello("hellox"));
  TEST_ASSERT_FALSE(app::isHello("hello1"));
  TEST_ASSERT_FALSE(app::isHello("hell"));
  TEST_ASSERT_FALSE(app::isHello(" hello"));
  TEST_ASSERT_FALSE(app::isHello("HELLO"));
  TEST_ASSERT_FALSE(app::isHello(""));
  TEST_ASSERT_FALSE(app::isHello("h"));
}

void test_hello_answer() {
  char out[cfg::kHelloReplyBytes];
  const size_t n = app::formatHello(out, sizeof(out), 1, 2, 1, 1, 1, 2, nullptr);
  TEST_ASSERT_EQUAL_STRING("@hello 2 u1 pet=1 pack=2 snd=1 sfx=1 use=1 ble=2", out);
  TEST_ASSERT_EQUAL_UINT(strlen(out), n);
  TEST_ASSERT_EQUAL_INT(2, cfg::kLineProtocol);
  // The tag is 1..16 of [a-z0-9.-] (the PC refuses anything else).
  const size_t tagLen = strlen(cfg::kFirmwareTag);
  TEST_ASSERT_TRUE(tagLen >= 1 && tagLen <= 16);
  for (size_t i = 0; i < tagLen; i++) {
    const char c = cfg::kFirmwareTag[i];
    TEST_ASSERT_TRUE((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '-');
  }
  // The longest possible answer fits the buffer the app uses.
  TEST_ASSERT_TRUE(strlen("@hello 2147483647 ") + 16 + strlen(" pet=2147483647 pack=2147483647 snd=2147483647 sfx=2147483647 use=2147483647 ble=2147483647") +
                   strlen(" elf=") + cfg::kHelloElfChars < cfg::kHelloReplyBytes);
  TEST_ASSERT_EQUAL_UINT(16, cfg::kHelloElfChars);   // the PC reads at most 16 value characters
  // Contract BL1: "ble=" is 0 (no Bluetooth), 1 (off) or 2 (on), always there.
  app::formatHello(out, sizeof(out), 1, 2, 1, 1, 1, 0, nullptr);
  TEST_ASSERT_EQUAL_STRING("@hello 2 u1 pet=1 pack=2 snd=1 sfx=1 use=1 ble=0", out);
  app::formatHello(out, sizeof(out), 1, 2, 1, 1, 1, 1, nullptr);
  TEST_ASSERT_EQUAL_STRING("@hello 2 u1 pet=1 pack=2 snd=1 sfx=1 use=1 ble=1", out);

  char small[10];
  memset(small, 'x', sizeof(small));
  TEST_ASSERT_EQUAL_UINT(0, app::formatHello(small, sizeof(small), 1, 2, 1, 1, 1, 2, nullptr));
  TEST_ASSERT_EQUAL_STRING("", small);
  TEST_ASSERT_EQUAL_UINT(0, app::formatHello(small, 0, 1, 2, 1, 1, 1, 2, nullptr));
  char exact[49];   // the 48 characters plus NUL
  TEST_ASSERT_EQUAL_UINT(48, app::formatHello(exact, sizeof(exact), 1, 2, 1, 1, 1, 2, nullptr));
  char oneShort[48];
  TEST_ASSERT_EQUAL_UINT(0, app::formatHello(oneShort, sizeof(oneShort), 1, 2, 1, 1, 1, 2, nullptr));
}

// Contract U1: " elf=<first 8 bytes of the ELF sha256 as 16 lower-case hex digits>", nothing
// without an id. Forbidden: upper case or another length in the answer (the PC refuses
// the whole line then), a cut-off answer.
void test_hello_answer_elf() {
  // The amoled216-m3 build of 2026-11-24: app_elf_sha256 starts a4 19 98 d1 1c 44 a8 e5.
  uint8_t sha[32] = {0xa4, 0x19, 0x98, 0xd1, 0x1c, 0x44, 0xa8, 0xe5, 0xdd, 0x71};
  char out[cfg::kHelloReplyBytes];
  size_t n = app::formatHello(out, sizeof(out), 1, 2, 1, 1, 1, 2, sha);
  TEST_ASSERT_EQUAL_STRING("@hello 2 u1 pet=1 pack=2 snd=1 sfx=1 use=1 ble=2 elf=a41998d11c44a8e5", out);
  TEST_ASSERT_EQUAL_UINT(strlen(out), n);
  // Every nibble value, both halves: 00..ff come out as two lower-case digits.
  const uint8_t all[32] = {0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef};
  app::formatHello(out, sizeof(out), 1, 2, 1, 1, 1, 2, all);
  TEST_ASSERT_EQUAL_STRING("@hello 2 u1 pet=1 pack=2 snd=1 sfx=1 use=1 ble=2 elf=0123456789abcdef", out);
  const uint8_t ff[32] = {0xff, 0xfe, 0x10, 0x00, 0x00, 0x00, 0x00, 0x00};
  app::formatHello(out, sizeof(out), 1, 2, 1, 1, 1, 2, ff);
  TEST_ASSERT_EQUAL_STRING("@hello 2 u1 pet=1 pack=2 snd=1 sfx=1 use=1 ble=2 elf=fffe100000000000", out);
  // Only the first 8 bytes count: a later byte alone is no id.
  const uint8_t late[32] = {0, 0, 0, 0, 0, 0, 0, 0, 0x55};
  app::formatHello(out, sizeof(out), 1, 2, 1, 1, 1, 2, late);
  TEST_ASSERT_EQUAL_STRING("@hello 2 u1 pet=1 pack=2 snd=1 sfx=1 use=1 ble=2", out);
  // No id: nullptr, or all zero (an image whose description was never filled in).
  const uint8_t zero[32] = {};
  n = app::formatHello(out, sizeof(out), 1, 2, 1, 1, 1, 2, zero);
  TEST_ASSERT_EQUAL_STRING("@hello 2 u1 pet=1 pack=2 snd=1 sfx=1 use=1 ble=2", out);
  TEST_ASSERT_EQUAL_UINT(strlen(out), n);

  // Too small for the elf field: nothing at all, not an answer without it.
  char exact[70];   // 69 characters plus NUL
  TEST_ASSERT_EQUAL_UINT(69, app::formatHello(exact, sizeof(exact), 1, 2, 1, 1, 1, 2, all));
  char oneShort[69];
  TEST_ASSERT_EQUAL_UINT(0, app::formatHello(oneShort, sizeof(oneShort), 1, 2, 1, 1, 1, 2, all));
  TEST_ASSERT_EQUAL_STRING("", oneShort);
}

// ---------------------------------------------------------------- `state` test command (R3)
// What status_app.cpp handleLine() did inline before refactoring R3: a persona name first,
// then a scene name, then "auto". Forbidden: a scene word read as its persona's name (sleep
// and idle excepted), an unknown word accepted, the outputs changed by a refused word.
void test_state_argument() {
  Persona p = kHeart;
  Scene sc = kScDone;
  // Personas: forced as themselves, no scene (sleep and idle too: persona first).
  const char* const personas[] = {"sleep", "idle", "busy", "attention", "celebrate", "dizzy", "heart"};
  for (int i = 0; i < kPersonaCount; i++) {
    TEST_ASSERT_TRUE(parseStateArg(personas[i], p, sc));
    TEST_ASSERT_EQUAL_INT(i, p);
    TEST_ASSERT_EQUAL_INT(kSceneNone, sc);
    TEST_ASSERT_EQUAL_STRING(personas[i], forcedName(p, sc));
  }
  // Scenes that are not persona names: the scene and the persona that draws it.
  struct { const char* word; Scene scene; Persona persona; } const scenes[] = {
      {"thinking", kScThinking, kBusy},        {"working", kScWorking, kBusy},
      {"subagent", kScSubagent, kBusy},        {"compact", kScCompact, kBusy},
      {"permission", kScPermission, kAttention}, {"notify", kScNotify, kAttention},
      {"done", kScDone, kCelebrate},           {"error", kScError, kDizzy},
  };
  for (const auto& c : scenes) {
    TEST_ASSERT_TRUE(parseStateArg(c.word, p, sc));
    TEST_ASSERT_EQUAL_INT(c.scene, sc);
    TEST_ASSERT_EQUAL_INT(c.persona, p);
    TEST_ASSERT_EQUAL_STRING(c.word, forcedName(p, sc));
  }
  TEST_ASSERT_TRUE(parseStateArg("auto", p, sc));
  TEST_ASSERT_EQUAL_INT(kPersonaCount, p);
  TEST_ASSERT_EQUAL_INT(kSceneNone, sc);
  TEST_ASSERT_EQUAL_STRING("auto", forcedName(p, sc));
  // Refused: nothing changes.
  p = kHeart;
  sc = kScDone;
  const char* const bad[] = {"", "Auto", "idle ", " idle", "?", "none", "sleeping", "heartx"};
  for (const char* w : bad) {
    TEST_ASSERT_FALSE_MESSAGE(parseStateArg(w, p, sc), w);
    TEST_ASSERT_EQUAL_INT(kHeart, p);
    TEST_ASSERT_EQUAL_INT(kScDone, sc);
  }
}

int main() {
  UNITY_BEGIN();
  RUN_TEST(test_parse_reference_example);
  RUN_TEST(test_parse_minimal_and_completed);
  RUN_TEST(test_parse_msg_sanitized_and_cut);
  RUN_TEST(test_reject_broken_json);
  RUN_TEST(test_reject_empty_and_blank);
  RUN_TEST(test_reject_too_long);
  RUN_TEST(test_reject_out_of_range);
  RUN_TEST(test_reject_type_mismatch);
  RUN_TEST(test_reject_wrong_shape);
  RUN_TEST(test_line_reader_basic);
  RUN_TEST(test_line_reader_long_line_dropped_whole);
  RUN_TEST(test_line_reader_reset);
  RUN_TEST(test_invalid_input_does_not_change_state);
  RUN_TEST(test_derive_priority);
  RUN_TEST(test_sleep_and_idle_conditions);
  RUN_TEST(test_err_msg_dizzy_one_shot);
  RUN_TEST(test_err_prefix_must_match_exactly);
  RUN_TEST(test_err_msg_wakes_blank_once);
  RUN_TEST(test_connected_timeout);
  RUN_TEST(test_one_shot);
  RUN_TEST(test_blank_timer);
  RUN_TEST(test_keepalive_does_not_reset_blank);
  RUN_TEST(test_state_change_wakes);
  RUN_TEST(test_persona_change_is_activity);
  RUN_TEST(test_millis_wraparound);
  RUN_TEST(test_text_gate);
  RUN_TEST(test_shift_offsets);
  RUN_TEST(test_layout_safe_area);
  RUN_TEST(test_persona_names);
  RUN_TEST(test_parse_usage);
  RUN_TEST(test_reject_usage);
  RUN_TEST(test_invalid_usage_does_not_change_state);
  RUN_TEST(test_usage_change_is_not_activity);
  RUN_TEST(test_format_usage);
  RUN_TEST(test_usage_gate);
  RUN_TEST(test_shared_heartbeat_vectors);
  RUN_TEST(test_scene_names);
  RUN_TEST(test_scene_persona_table);
  RUN_TEST(test_scene_pack_state_table);
  RUN_TEST(test_scene_from_heartbeat_wins);
  RUN_TEST(test_scene_from_counts_without_st);
  RUN_TEST(test_error_one_shot_only_without_st);
  RUN_TEST(test_scene_change_is_activity);
  RUN_TEST(test_tone_samples);
  RUN_TEST(test_tone_volume_argument);
  RUN_TEST(test_clips);
  RUN_TEST(test_sound_policy);
  RUN_TEST(test_volume_steps);
  RUN_TEST(test_codec_volume);
  RUN_TEST(test_volume_from_codec);
  RUN_TEST(test_snd_line);
  RUN_TEST(test_button_actions);
  RUN_TEST(test_pet_view_boot);
  RUN_TEST(test_pet_view_usable);
  RUN_TEST(test_pet_view_cycle);
  RUN_TEST(test_poke_is_activity);
  RUN_TEST(test_hello_question);
  RUN_TEST(test_hello_answer);
  RUN_TEST(test_hello_answer_elf);
  RUN_TEST(test_state_argument);
  return UNITY_END();
}
