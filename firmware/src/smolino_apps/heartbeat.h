// smolino heartbeat input — bytes from USB serial to a checked Snapshot, plain
// C++ (no Arduino), host-tested in test/test_app_logic.
//
//   LineReader      bytes -> lines (upstream data.h _LineBuf behaviour, except
//                   that an over-long line is dropped whole instead of truncated)
//   parseHeartbeat  one heartbeat line -> Snapshot (new parser: five upstream
//                   fields plus the optional M5 "usage" object and, from line
//                   protocol 2, the optional "st" and "sub")
//   isHello / formatHello   the protocol question and its answer (P4 step 9)
//
// The daemon writes these lines (daemon/src/heartbeat.ts); the two sides are
// compared by test/vectors/heartbeat.jsonl.
#pragma once
#include <stddef.h>
#include <stdint.h>

#include "app_config.h"

namespace app {

// One limit window from the heartbeat "usage" object (M5).
struct UsageWindow {
  bool     has;   // false: the window was not in the heartbeat
  uint8_t  pct;   // 0..100
  uint16_t min;   // minutes until the window resets, 0..kUsageMinMax
};

// What the agent is doing, as the daemon names it in the heartbeat "st" field
// (line protocol 2, contract H 2026-11-16; daemon/src/sessions.ts STATES has
// the same names). kSceneNone is 0 so that a zeroed Snapshot means "the
// heartbeat did not say": the state machine then works from the counts alone,
// as it did with protocol 1.
enum Scene : uint8_t {
  kSceneNone, kScSleep, kScIdle, kScThinking, kScWorking, kScSubagent, kScCompact,
  kScPermission, kScNotify, kScDone, kScError, kSceneCount
};
// The heartbeat word of a scene ("?" for kSceneNone and out-of-range values).
const char* sceneName(Scene s);
// kSceneNone for a word this firmware does not know (a later daemon's new state).
Scene sceneFromName(const char* name);

// The heartbeat "q" object (contract Q, docs/decisions/0005-usage-screen.md): what the usage
// screen shows besides the windows. All zero = no "q", or one the parser dropped.
struct Quick {
  bool     hasAge;
  uint32_t age;      // seconds since the PC got the usage numbers, 0..kUsageAgeMaxS
  bool     hasCtx;
  uint8_t  ctx;      // context window percent of the session that reported last, 0..100
  char     mdl[cfg::kModelMaxChars + 1];   // its model name, printable ASCII; "" = absent
  uint8_t  tools;    // 0..kToolTop entries below, largest first
  char     toolName[cfg::kToolTop][cfg::kToolLabelMaxChars + 1];   // [A-Za-z]
  uint16_t toolCount[cfg::kToolTop];
};

struct Snapshot {
  uint8_t total;
  uint8_t running;
  uint8_t waiting;
  bool    completed;
  uint8_t scene;  // a Scene; kSceneNone when the heartbeat had no (known) "st"
  uint8_t sub;    // live subagents ("sub"), 0 when absent
  char    msg[cfg::kMsgMaxChars + 1];   // printable ASCII only, NUL-terminated
  UsageWindow usage[cfg::kUsageWindows]; // [0] "5h", [1] "7d"
  Quick   q;      // contract Q
};

// Heartbeat key of each usage slot.
const char* usageKey(int i);

// ---------------------------------------------------------------- lines
class LineReader {
 public:
  // Feeds one byte. Returns true when a complete line is ready in line().
  // '\n' and '\r' end a line; empty lines are skipped. A line longer than
  // kLineCap - 1 bytes is dropped up to its line end.
  bool feed(char c);
  // Forgets the bytes of an unfinished line (its source went away, hal_serial
  // takeLineDropped()); the next byte starts a new line.
  void reset() { len_ = 0; ready_ = false; overflow_ = false; }
  const char* line() const { return buf_; }
  size_t length() const { return len_; }
  uint32_t droppedLongLines() const { return dropped_; }

 private:
  char     buf_[cfg::kLineCap] = {};
  size_t   len_ = 0;
  bool     ready_ = false;
  bool     overflow_ = false;
  uint32_t dropped_ = 0;
};

// ---------------------------------------------------------------- parser
// Accepts a JSON object with "total", "running" and "waiting" as integers in
// 0..255, optional "completed" (bool) and optional "msg" (string, cut to
// kMsgMaxChars bytes, bytes outside 0x20-0x7E become '?'). Other keys are
// ignored. Any other shape (broken JSON, missing count, wrong type, number out
// of range, line too long) returns false and leaves `out` untouched.
// Lines such as {"time":[...]} or {"cmd":...} therefore never change state.
// Optional "usage" (M5): an object; its "5h" and "7d" members, when present,
// must be objects with "pct" (integer 0..100) and "min" (integer
// 0..kUsageMinMax). Any other shape of a present "usage", "5h" or "7d" rejects
// the whole line. Other members of "usage" are ignored.
// Optional "st" (protocol 2): a string; a word this firmware does not know is
// taken as absent (kSceneNone), any other type rejects the line. Optional
// "sub": an integer in 0..255, any other shape rejects the line.
// Optional "q" (contract Q): an object with optional "age" (integer 0..kUsageAgeMaxS),
// "ctx" (integer 0..100), "mdl" (string of 1..kModelMaxChars bytes 0x20-0x7E) and "tl" (an
// array of at most kToolTop pairs [label of 1..kToolLabelMaxChars letters A-Z a-z, integer
// 0..65535]); other members are ignored. Unlike "usage", a "q" of any other shape does NOT
// reject the line: q alone is dropped (all zero) and the rest is taken, so the usage screen
// can never break the state display.
bool parseHeartbeat(const char* line, size_t len, Snapshot& out);

// ---------------------------------------------------------------- hello
// True for the line "hello" and for "hello <anything>" (the PC's own protocol
// number follows; the board answers the same whatever it is).
bool isHello(const char* line);

// Writes "@hello <cfg::kLineProtocol> <cfg::kFirmwareTag> pet=<petProtocol>
// pack=<packVersion> snd=<soundVersion> sfx=<sfxVersion> use=<useVersion> ble=<bleAvail>" (one line, no line end) and returns
// its length; 0 and an empty string when `cap` is too small. pack = the
// newest pet pack version this firmware opens (pet_pack.h); snd = 1 when it
// takes the `snd` settings line (tone.h parseSnd), contract S3; sfx = 1 when
// it takes the user's sound pack (sfx_pack.h), contract SF; use = 1 when it reads the
// heartbeat "q" for the usage screen, contract Q. A PC that reads no
// "pack" / "snd" / "sfx" / "use" takes them as 1 / 0 / 0 / 0.
// Contract BL1: ble = Bluetooth on this board, 0 none, 1 off, 2 on (ble_policy.h Avail).
// Contract U1: `elfSha256` is the running build's ELF sha256 (32 bytes, the app
// description's app_elf_sha256). The answer then ends in " elf=" and its first
// kHelloElfChars / 2 bytes as lower-case hex. nullptr or an all-zero start (no id in
// the image) leaves the field out. The PC compares it with the image it carries.
// The PC side is daemon/src/hello.ts.
size_t formatHello(char* out, size_t cap, int petProtocol, int packVersion, int soundVersion, int sfxVersion,
                   int useVersion, int bleAvail, const uint8_t* elfSha256);

}  // namespace app
