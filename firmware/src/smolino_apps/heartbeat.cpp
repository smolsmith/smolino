// smolino heartbeat input (see heartbeat.h). No Arduino headers: this file is
// also built by env native-test.
#include "heartbeat.h"

#include <stdio.h>
#include <string.h>

#include <ArduinoJson.h>

namespace app {

const char* usageKey(int i) {
  static const char* const kKeys[cfg::kUsageWindows] = {"5h", "7d"};
  return (i >= 0 && i < cfg::kUsageWindows) ? kKeys[i] : "";
}

// ================================================================ LineReader
bool LineReader::feed(char c) {
  if (ready_) {           // previous line was handed out; start a new one
    ready_ = false;
    len_ = 0;
  }
  if (c == '\n' || c == '\r') {
    if (overflow_) {      // end of a dropped long line
      overflow_ = false;
      len_ = 0;
      return false;
    }
    if (len_ == 0) return false;
    buf_[len_] = '\0';
    ready_ = true;
    return true;
  }
  if (overflow_) return false;
  if (len_ >= cfg::kLineCap - 1) {
    overflow_ = true;
    len_ = 0;
    dropped_++;
    return false;
  }
  buf_[len_++] = c;
  return false;
}

// ================================================================ parser
namespace {

bool readCount(JsonObjectConst o, const char* key, uint8_t& out) {
  JsonVariantConst v = o[key];
  // is<uint8_t>() is false for null, bool, string, float and integers outside 0..255
  // (checked by test_app_logic for this ArduinoJson version).
  if (!v.is<uint8_t>()) return false;
  out = v.as<uint8_t>();
  return true;
}

// Strict RFC 8259 syntax check of [p, end): exactly one value plus whitespace.
// ArduinoJson is lenient (it accepts unquoted keys such as {total:1}, found by
// test_app_logic), so a line must pass this check before it is parsed.
// Recursion is bounded by kMaxDepth (ArduinoJson's default nesting limit is 10).
class StrictJson {
 public:
  StrictJson(const char* p, const char* end) : p_(p), end_(end) {}
  bool document() {
    ws();
    if (!value(0)) return false;
    ws();
    return p_ == end_;
  }

 private:
  static constexpr int kMaxDepth = 10;
  const char* p_;
  const char* end_;

  bool at(char c) const { return p_ < end_ && *p_ == c; }
  bool digit() const { return p_ < end_ && *p_ >= '0' && *p_ <= '9'; }
  void digits() { while (digit()) p_++; }
  void ws() { while (p_ < end_ && (*p_ == ' ' || *p_ == '\t' || *p_ == '\n' || *p_ == '\r')) p_++; }

  bool value(int depth) {
    if (p_ >= end_) return false;
    switch (*p_) {
      case '{': return object(depth + 1);
      case '[': return array(depth + 1);
      case '"': return string();
      case 't': return literal("true");
      case 'f': return literal("false");
      case 'n': return literal("null");
      default:  return number();
    }
  }
  bool object(int depth) {
    if (depth > kMaxDepth) return false;
    p_++;
    ws();
    if (at('}')) { p_++; return true; }
    for (;;) {
      if (!at('"') || !string()) return false;
      ws();
      if (!at(':')) return false;
      p_++;
      ws();
      if (!value(depth)) return false;
      ws();
      if (at(',')) { p_++; ws(); continue; }
      if (at('}')) { p_++; return true; }
      return false;
    }
  }
  bool array(int depth) {
    if (depth > kMaxDepth) return false;
    p_++;
    ws();
    if (at(']')) { p_++; return true; }
    for (;;) {
      if (!value(depth)) return false;
      ws();
      if (at(',')) { p_++; ws(); continue; }
      if (at(']')) { p_++; return true; }
      return false;
    }
  }
  bool string() {
    p_++;   // opening quote
    while (p_ < end_) {
      const unsigned char c = static_cast<unsigned char>(*p_++);
      if (c == '"') return true;
      if (c < 0x20) return false;   // raw control byte (NUL included)
      if (c != '\\') continue;
      if (p_ >= end_) return false;
      const char e = *p_++;
      if (e == '"' || e == '\\' || e == '/' || e == 'b' || e == 'f' || e == 'n' || e == 'r' || e == 't') continue;
      if (e != 'u') return false;
      for (int i = 0; i < 4; i++, p_++) {
        if (p_ >= end_) return false;
        const char h = *p_;
        const bool hex = (h >= '0' && h <= '9') || (h >= 'a' && h <= 'f') || (h >= 'A' && h <= 'F');
        if (!hex) return false;
      }
    }
    return false;
  }
  bool number() {
    if (at('-')) p_++;
    if (at('0')) {
      p_++;
    } else if (digit()) {
      digits();
    } else {
      return false;
    }
    if (at('.')) {
      p_++;
      if (!digit()) return false;
      digits();
    }
    if (at('e') || at('E')) {
      p_++;
      if (at('+') || at('-')) p_++;
      if (!digit()) return false;
      digits();
    }
    return true;
  }
  bool literal(const char* w) {
    for (; *w; w++, p_++) {
      if (p_ >= end_ || *p_ != *w) return false;
    }
    return true;
  }
};

// One usage window: absent (null) is fine; otherwise an object with integer
// "pct" 0..100 and integer "min" 0..kUsageMinMax.
bool readUsageWindow(JsonVariantConst v, UsageWindow& out) {
  if (v.isNull()) {
    out = UsageWindow{false, 0, 0};
    return true;
  }
  if (!v.is<JsonObjectConst>()) return false;
  JsonVariantConst p = v["pct"];
  JsonVariantConst m = v["min"];
  // Same is<uintN_t>() range/type check as readCount() (false for float, bool,
  // string, null and out-of-range integers).
  if (!p.is<uint8_t>() || !m.is<uint16_t>()) return false;
  const uint8_t pct = p.as<uint8_t>();
  const uint16_t min = m.as<uint16_t>();
  if (pct > 100 || min > cfg::kUsageMinMax) return false;
  out = UsageWindow{true, pct, min};
  return true;
}

// The heartbeat "q" (contract Q). False for any shape other than heartbeat.h describes;
// the caller then keeps an all-zero Quick.
bool isLabel(const char* s) {
  size_t n = 0;
  for (; s[n] != '\0'; n++) {
    const char c = s[n];
    if (!((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z'))) return false;
  }
  return n >= 1 && n <= static_cast<size_t>(cfg::kToolLabelMaxChars);
}

bool isPrintable(const char* s, size_t maxLen) {
  size_t n = 0;
  for (; s[n] != '\0'; n++) {
    const unsigned char c = static_cast<unsigned char>(s[n]);
    if (c < 0x20 || c > 0x7E) return false;
  }
  return n >= 1 && n <= maxLen;
}

bool readQuick(JsonVariantConst v, Quick& out) {
  Quick q = {};
  if (!v.is<JsonObjectConst>()) return false;
  JsonVariantConst age = v["age"];
  if (!age.isNull()) {
    if (!age.is<uint32_t>() || age.as<uint32_t>() > cfg::kUsageAgeMaxS) return false;
    q.hasAge = true;
    q.age = age.as<uint32_t>();
  }
  JsonVariantConst ctx = v["ctx"];
  if (!ctx.isNull()) {
    if (!ctx.is<uint8_t>() || ctx.as<uint8_t>() > 100) return false;
    q.hasCtx = true;
    q.ctx = ctx.as<uint8_t>();
  }
  JsonVariantConst mdl = v["mdl"];
  if (!mdl.isNull()) {
    if (!mdl.is<const char*>() || !isPrintable(mdl.as<const char*>(), cfg::kModelMaxChars)) return false;
    strncpy(q.mdl, mdl.as<const char*>(), sizeof(q.mdl) - 1);
  }
  JsonVariantConst tl = v["tl"];
  if (!tl.isNull()) {
    if (!tl.is<JsonArrayConst>()) return false;
    JsonArrayConst a = tl.as<JsonArrayConst>();
    if (a.size() > static_cast<size_t>(cfg::kToolTop)) return false;
    for (JsonVariantConst pair : a) {
      if (!pair.is<JsonArrayConst>() || pair.size() != 2) return false;
      JsonVariantConst name = pair[0];
      JsonVariantConst count = pair[1];
      if (!name.is<const char*>() || !isLabel(name.as<const char*>()) || !count.is<uint16_t>()) return false;
      strncpy(q.toolName[q.tools], name.as<const char*>(), sizeof(q.toolName[0]) - 1);
      q.toolCount[q.tools] = count.as<uint16_t>();
      q.tools++;
    }
  }
  out = q;
  return true;
}

void copyPrintable(const char* s, char* dst, size_t cap) {
  size_t n = 0;
  for (; s[n] != '\0' && n + 1 < cap; n++) {
    const unsigned char ch = static_cast<unsigned char>(s[n]);
    dst[n] = (ch >= 0x20 && ch <= 0x7E) ? static_cast<char>(ch) : '?';
  }
  dst[n] = '\0';
}

}  // namespace

bool parseHeartbeat(const char* line, size_t len, Snapshot& out) {
  if (line == nullptr || len == 0 || len >= cfg::kLineCap) return false;
  if (!StrictJson(line, line + len).document()) return false;

  // Keep only the five fields, "st", "sub", "usage" and "q"; everything else (entries, prompt,
  // tokens, ...) is skipped by the parser and never stored.
  JsonDocument filter;
  filter["total"] = true;
  filter["running"] = true;
  filter["waiting"] = true;
  filter["completed"] = true;
  filter["msg"] = true;
  filter["usage"] = true;
  filter["st"] = true;
  filter["sub"] = true;
  filter["q"] = true;

  JsonDocument doc;
  if (deserializeJson(doc, line, len, DeserializationOption::Filter(filter))) return false;
  if (!doc.is<JsonObjectConst>()) return false;
  JsonObjectConst o = doc.as<JsonObjectConst>();

  Snapshot s = {};
  if (!readCount(o, "total", s.total)) return false;
  if (!readCount(o, "running", s.running)) return false;
  if (!readCount(o, "waiting", s.waiting)) return false;

  JsonVariantConst c = o["completed"];
  if (c.isNull()) {
    s.completed = false;
  } else if (c.is<bool>()) {
    s.completed = c.as<bool>();
  } else {
    return false;
  }

  JsonVariantConst m = o["msg"];
  if (m.isNull()) {
    s.msg[0] = '\0';
  } else if (m.is<const char*>()) {
    copyPrintable(m.as<const char*>(), s.msg, sizeof(s.msg));
  } else {
    return false;
  }

  JsonVariantConst st = o["st"];
  if (st.isNull()) {
    s.scene = kSceneNone;
  } else if (st.is<const char*>()) {
    s.scene = sceneFromName(st.as<const char*>());
  } else {
    return false;
  }

  JsonVariantConst sub = o["sub"];
  if (sub.isNull()) {
    s.sub = 0;
  } else if (sub.is<uint8_t>()) {
    s.sub = sub.as<uint8_t>();
  } else {
    return false;
  }

  JsonVariantConst u = o["usage"];
  if (!u.isNull()) {
    if (!u.is<JsonObjectConst>()) return false;
    for (int i = 0; i < cfg::kUsageWindows; i++) {
      if (!readUsageWindow(u[usageKey(i)], s.usage[i])) return false;
    }
  }

  // Contract Q: a bad "q" is dropped alone (s.q stays all zero), the line is still taken.
  JsonVariantConst q = o["q"];
  if (!q.isNull() && !readQuick(q, s.q)) s.q = Quick{};

  out = s;
  return true;
}

namespace {
// Index = Scene. The words of daemon/src/sessions.ts STATES.
const char* const kSceneNames[kSceneCount] = {
    "?", "sleep", "idle", "thinking", "working", "subagent", "compact",
    "permission", "notify", "done", "error"};
}  // namespace

const char* sceneName(Scene s) { return s < kSceneCount ? kSceneNames[s] : "?"; }

Scene sceneFromName(const char* name) {
  if (name == nullptr) return kSceneNone;
  for (int i = kScSleep; i < kSceneCount; i++) {
    if (strcmp(name, kSceneNames[i]) == 0) return static_cast<Scene>(i);
  }
  return kSceneNone;
}

bool isHello(const char* line) {
  return strncmp(line, "hello", 5) == 0 && (line[5] == '\0' || line[5] == ' ');
}

size_t formatHello(char* out, size_t cap, int petProtocol, int packVersion, int soundVersion, int sfxVersion,
                   int useVersion, int bleAvail, const uint8_t* elfSha256) {
  if (cap == 0) return 0;
  // " elf=" + the first bytes in lower-case hex, or "" without an id.
  static const char kHex[] = "0123456789abcdef";
  constexpr size_t kBytes = cfg::kHelloElfChars / 2;
  char elfField[5 + cfg::kHelloElfChars + 1] = "";
  bool any = false;
  for (size_t i = 0; elfSha256 != nullptr && i < kBytes; i++) any = any || elfSha256[i] != 0;
  if (any) {
    memcpy(elfField, " elf=", 5);
    for (size_t i = 0; i < kBytes; i++) {
      elfField[5 + 2 * i] = kHex[elfSha256[i] >> 4];
      elfField[5 + 2 * i + 1] = kHex[elfSha256[i] & 0x0f];
    }
    elfField[5 + cfg::kHelloElfChars] = '\0';
  }
  const int n = snprintf(out, cap, "@hello %d %s pet=%d pack=%d snd=%d sfx=%d use=%d ble=%d%s", cfg::kLineProtocol,
                         cfg::kFirmwareTag, petProtocol, packVersion, soundVersion, sfxVersion, useVersion, bleAvail,
                         elfField);
  if (n < 0 || static_cast<size_t>(n) >= cap) {
    out[0] = '\0';
    return 0;
  }
  return static_cast<size_t>(n);
}

}  // namespace app
