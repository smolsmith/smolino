// Host unit tests for src/smolino_apps/pet_pack.cpp (pet change contract,
// approved 2026-11-11, step P1).
// Run: pio test -e native-test -f test_pet_pack   (no board needed)
//
// Forbidden results: a truncated, corrupted or out-of-range pack opens; the
// decoder writes outside its output buffer; a pack that opened fails to decode.
#include <stdio.h>
#include <string.h>
#include <unity.h>

#include <string>
#include <vector>

#include <ArduinoJson.h>

#include "app_config.h"
#include "persona.h"
#include "pet_pack.h"
#include "test_pack.h"

using namespace pet;
using Bytes = std::vector<uint8_t>;

void setUp() {}
void tearDown() {}

// ---------------------------------------------------------------- pack builder
static void put16(Bytes& b, size_t at, unsigned v) { b[at] = v & 0xFF; b[at + 1] = (v >> 8) & 0xFF; }
static void put32(Bytes& b, size_t at, uint32_t v) {
  for (int i = 0; i < 4; i++) b[at + i] = (v >> (8 * i)) & 0xFF;
}
static void add16(Bytes& b, unsigned v) { b.push_back(v & 0xFF); b.push_back((v >> 8) & 0xFF); }
static void add32(Bytes& b, uint32_t v) { for (int i = 0; i < 4; i++) b.push_back((v >> (8 * i)) & 0xFF); }

// Recomputes the size and CRC fields, so a test can corrupt one field and
// still reach the check behind the CRC.
static void seal(Bytes& b) {
  put32(b, 16, static_cast<uint32_t>(b.size()));
  put32(b, 20, 0);
  put32(b, 20, crc32(0, b.data(), b.size()));
}
static void sealCrcOnly(Bytes& b) {
  put32(b, 20, 0);
  put32(b, 20, crc32(0, b.data(), b.size()));
}

static Bytes rleEncode(const Bytes& px) {
  Bytes out;
  size_t i = 0;
  while (i < px.size()) {
    size_t j = i;
    while (j < px.size() && px[j] == px[i] && j - i < 129) j++;
    if (j - i >= 2) {
      out.push_back(static_cast<uint8_t>(j - i + 126));
      out.push_back(px[i]);
    } else {
      out.push_back(0);
      out.push_back(px[i]);
    }
    i = j;
  }
  return out;
}

struct StateRun { int first, count; };
struct Spec {
  int w = 4, h = 3, num = 1, den = 1;
  std::vector<uint16_t> palette = {0x0000, 0xF800, 0x07E0, 0x001F};
  std::vector<Bytes> frames;          // raw indexes, w*h each
  std::vector<uint16_t> ms;
  StateRun states[kStatesV2] = {};    // version 1 writes the first kStates
  int version = 1;
  int stateByte = -1;                 // -1: what the version asks for
};

// 5 frames: idle = 0..2 (100, 200, 300 ms), busy = 3..4 (50, 60 ms), sleep = frame 0 still.
static Spec basicSpec() {
  Spec s;
  for (int f = 0; f < 5; f++) {
    Bytes px(static_cast<size_t>(s.w) * s.h);
    for (size_t i = 0; i < px.size(); i++) px[i] = static_cast<uint8_t>((i + f) % 4);
    px[0] = static_cast<uint8_t>(f % 4);
    s.frames.push_back(px);
  }
  s.ms = {100, 200, 300, 50, 60};
  s.states[app::kSleep] = {0, 1};
  s.states[app::kIdle] = {0, 3};
  s.states[app::kBusy] = {3, 2};
  return s;
}

static Bytes build(const Spec& s) {
  Bytes b = {'S', 'P', 'K', '1'};
  const int nStates = s.version == 1 ? kStates : kStatesV2;
  add16(b, static_cast<unsigned>(s.version));
  add16(b, s.w);
  add16(b, s.h);
  b.push_back(static_cast<uint8_t>(s.num));
  b.push_back(static_cast<uint8_t>(s.den));
  add16(b, static_cast<unsigned>(s.palette.size()));
  add16(b, static_cast<unsigned>(s.frames.size()));
  add32(b, 0);
  add32(b, 0);
  b.push_back(static_cast<uint8_t>(s.stateByte < 0 ? nStates : s.stateByte));
  for (int i = 0; i < 7; i++) b.push_back(0);
  for (int i = 0; i < nStates; i++) {
    add16(b, s.states[i].first);
    b.push_back(static_cast<uint8_t>(s.states[i].count));
    b.push_back(0);
  }
  for (uint16_t c : s.palette) add16(b, c);
  std::vector<Bytes> enc;
  for (const Bytes& f : s.frames) enc.push_back(rleEncode(f));
  size_t off = b.size() + s.frames.size() * kFrameEntryBytes;
  for (size_t i = 0; i < enc.size(); i++) {
    add32(b, static_cast<uint32_t>(off));
    add32(b, static_cast<uint32_t>(enc[i].size()));
    add16(b, s.ms[i]);
    add16(b, 0);
    off += enc[i].size();
  }
  for (const Bytes& e : enc) b.insert(b.end(), e.begin(), e.end());
  seal(b);
  return b;
}

static uint8_t g_scratch[kScratchBytes];

static Error openBytes(const Bytes& b) {
  Pack p;
  const Error e = p.open(b.data(), b.size(), g_scratch, sizeof(g_scratch));
  TEST_ASSERT_EQUAL(e == Error::kNone, p.ok());
  return e;
}
#define ASSERT_ERR(expected, bytes) TEST_ASSERT_EQUAL_STRING(errorName(expected), errorName(openBytes(bytes)))

constexpr size_t kFrameTable0 = kHeaderBytes + kStateTableBytes + 4 * 2;   // basicSpec: 4 palette entries

// ---------------------------------------------------------------- crc
void test_crc32_known_value() {
  const uint8_t s[] = {'1', '2', '3', '4', '5', '6', '7', '8', '9'};
  TEST_ASSERT_EQUAL_HEX32(0xCBF43926u, crc32(0, s, 9));
  TEST_ASSERT_EQUAL_HEX32(0xCBF43926u, crc32(crc32(0, s, 4), s + 4, 5));
  TEST_ASSERT_EQUAL_HEX32(0u, crc32(0, s, 0));
}

void test_dim565() {
  TEST_ASSERT_EQUAL_HEX16(0x0000, dim565(0x0000));
  TEST_ASSERT_EQUAL_HEX16(0x7BEF, dim565(0xFFFF));                 // 31,63,31 -> 15,31,15
  TEST_ASSERT_EQUAL_HEX16(0x7800, dim565(0xF800));                 // channels do not leak into each other
  TEST_ASSERT_EQUAL_HEX16(0x03E0, dim565(0x07E0));
  TEST_ASSERT_EQUAL_HEX16(0x000F, dim565(0x001F));
  TEST_ASSERT_EQUAL_HEX16(0x0000, dim565(0x0821));                 // 1,1,1 -> 0
}

// ---------------------------------------------------------------- RLE
void test_rle_valid() {
  uint8_t out[8];
  const uint8_t lit[] = {2, 1, 2, 3};                 // 3 literals
  TEST_ASSERT_TRUE(decodeRle(lit, sizeof(lit), out, 3, 4));
  TEST_ASSERT_EQUAL_UINT8(1, out[0]);
  TEST_ASSERT_EQUAL_UINT8(3, out[2]);
  const uint8_t rep[] = {128, 3, 0, 1, 130, 2};       // 2x3, 1 literal, 4x2
  TEST_ASSERT_TRUE(decodeRle(rep, sizeof(rep), out, 7, 4));
  const uint8_t want[] = {3, 3, 1, 2, 2, 2, 2};
  TEST_ASSERT_EQUAL_UINT8_ARRAY(want, out, 7);
  const uint8_t maxrun[] = {255, 1};                  // 129 pixels
  uint8_t big[129];
  TEST_ASSERT_TRUE(decodeRle(maxrun, 2, big, 129, 2));
  TEST_ASSERT_EQUAL_UINT8(1, big[128]);
}

void test_rle_rejects() {
  uint8_t out[8];
  const uint8_t lit[] = {2, 1, 2, 3};
  TEST_ASSERT_FALSE(decodeRle(lit, 4, out, 2, 4));    // more pixels than the frame
  TEST_ASSERT_FALSE(decodeRle(lit, 4, out, 4, 4));    // fewer pixels than the frame
  TEST_ASSERT_FALSE(decodeRle(lit, 3, out, 3, 4));    // literal run cut short
  TEST_ASSERT_FALSE(decodeRle(lit, 4, out, 3, 3));    // index 3 with a 3-colour palette
  const uint8_t rep[] = {130, 2};
  TEST_ASSERT_FALSE(decodeRle(rep, 2, out, 3, 4));    // run longer than the frame
  TEST_ASSERT_FALSE(decodeRle(rep, 1, out, 4, 4));    // run without its value
  TEST_ASSERT_FALSE(decodeRle(rep, 2, out, 4, 2));    // run value outside the palette
  const uint8_t trail[] = {129, 0, 0};                // 3 pixels, then a control byte without data
  TEST_ASSERT_FALSE(decodeRle(trail, 3, out, 3, 4));
  TEST_ASSERT_FALSE(decodeRle(lit, 0, out, 3, 4));    // empty
  TEST_ASSERT_TRUE(decodeRle(lit, 0, out, 0, 4));     // nothing for nothing
}

// The decoder never writes past `pixels`, whatever the input: random streams
// against a buffer with guard bytes.
void test_rle_never_writes_outside() {
  uint32_t seed = 0x12345678u;
  auto rnd = [&seed]() { seed = seed * 1664525u + 1013904223u; return seed >> 24; };
  for (int round = 0; round < 20000; round++) {
    uint8_t in[64];
    const size_t inLen = rnd() % (sizeof(in) + 1);
    for (size_t i = 0; i < inLen; i++) in[i] = static_cast<uint8_t>(rnd());
    uint8_t buf[300 + 16];
    memset(buf, 0xEE, sizeof(buf));
    const size_t pixels = rnd() % 301;
    decodeRle(in, inLen, buf, pixels, 256);
    for (size_t i = pixels; i < sizeof(buf); i++)
      if (buf[i] != 0xEE) TEST_FAIL_MESSAGE("write outside the output buffer");
  }
}

// ---------------------------------------------------------------- open: good packs
void test_open_basic() {
  const Bytes b = build(basicSpec());
  Pack p;
  TEST_ASSERT_EQUAL_STRING("ok", errorName(p.open(b.data(), b.size(), g_scratch, sizeof(g_scratch))));
  TEST_ASSERT_TRUE(p.ok());
  TEST_ASSERT_EQUAL(4, p.width());
  TEST_ASSERT_EQUAL(3, p.height());
  TEST_ASSERT_EQUAL(5, p.frames());
  TEST_ASSERT_EQUAL(4, p.paletteCount());
  TEST_ASSERT_EQUAL_HEX16(0xF800, p.color(1));
  TEST_ASSERT_EQUAL_HEX16(0, p.color(4));
  TEST_ASSERT_EQUAL_HEX16(0, p.color(-1));
  TEST_ASSERT_EQUAL(200, p.frameMs(1));
  TEST_ASSERT_EQUAL(kMaxFrameMs, p.frameMs(5));
  TEST_ASSERT_EQUAL(3, p.stateFirst(app::kBusy));
  TEST_ASSERT_EQUAL(2, p.stateCount(app::kBusy));
  // missing states fall back to idle
  TEST_ASSERT_FALSE(p.stateInPack(app::kDizzy));
  TEST_ASSERT_EQUAL(0, p.stateFirst(app::kDizzy));
  TEST_ASSERT_EQUAL(3, p.stateCount(app::kDizzy));
  TEST_ASSERT_EQUAL(3, p.stateCount(99));
  TEST_ASSERT_EQUAL(1, p.stateCount(app::kSleep));

  const Spec s = basicSpec();
  uint8_t out[12 + 4];
  memset(out, 0xEE, sizeof(out));
  for (int f = 0; f < 5; f++) {
    TEST_ASSERT_TRUE(p.decode(f, out, 12));
    TEST_ASSERT_EQUAL_UINT8_ARRAY(s.frames[f].data(), out, 12);
  }
  TEST_ASSERT_EQUAL_UINT8(0xEE, out[12]);
  TEST_ASSERT_FALSE(p.decode(5, out, 12));
  TEST_ASSERT_FALSE(p.decode(-1, out, 12));
  TEST_ASSERT_FALSE(p.decode(0, out, 11));
  TEST_ASSERT_FALSE(p.decode(0, nullptr, 12));
}

void test_open_generated_test_pack() {
  Pack p;
  TEST_ASSERT_EQUAL_STRING(
      "ok", errorName(p.open(test_pack::kData, test_pack::kSize, g_scratch, sizeof(g_scratch))));
  TEST_ASSERT_EQUAL(192, p.width());
  TEST_ASSERT_EQUAL(208, p.height());
  TEST_ASSERT_EQUAL(35, p.frames());
  TEST_ASSERT_EQUAL(1, p.scaleNum());
  TEST_ASSERT_EQUAL(1, p.scaleDen());
  const int counts[kStates] = {1, 6, 6, 6, 5, 8, 4};   // sleep, idle, busy, attention, celebrate, dizzy, heart
  for (int s = 0; s < kStates; s++) {
    TEST_ASSERT_TRUE(p.stateInPack(s));
    TEST_ASSERT_EQUAL(counts[s], p.stateCount(s));
  }
  TEST_ASSERT_EQUAL(p.stateFirst(app::kIdle), p.stateFirst(app::kSleep));
  TEST_ASSERT_EQUAL_HEX16(0, p.color(0));              // background is black
  // The 1.5x view used on the board (decision D2) also fits the safe box.
  TEST_ASSERT_TRUE(scaled(p.width(), 3, 2) <= kBoxW && scaled(p.height(), 3, 2) <= kBoxH);
  TEST_ASSERT_FALSE(scaled(p.width(), 2, 1) <= kBoxW);
}

void test_scale_and_box() {
  TEST_ASSERT_EQUAL(308, kBoxW);
  TEST_ASSERT_EQUAL(328, kBoxH);
  TEST_ASSERT_EQUAL(288, scaled(192, 3, 2));
  TEST_ASSERT_EQUAL(312, scaled(208, 3, 2));
  TEST_ASSERT_TRUE(scaleAllowed(1, 1) && scaleAllowed(3, 2) && scaleAllowed(2, 1));
  TEST_ASSERT_FALSE(scaleAllowed(2, 3) || scaleAllowed(0, 1) || scaleAllowed(1, 0) || scaleAllowed(3, 1));
  Spec s = basicSpec();
  s.w = 154; s.h = 164; s.num = 2;                     // contract: 2x needs <= 154 x 164
  for (Bytes& f : s.frames) f.assign(static_cast<size_t>(s.w) * s.h, 1);
  ASSERT_ERR(Error::kNone, build(s));
  s.w = 155;
  for (Bytes& f : s.frames) f.assign(static_cast<size_t>(s.w) * s.h, 1);
  ASSERT_ERR(Error::kFit, build(s));
  s.w = 154; s.h = 165;
  for (Bytes& f : s.frames) f.assign(static_cast<size_t>(s.w) * s.h, 1);
  ASSERT_ERR(Error::kFit, build(s));
}

// ---------------------------------------------------------------- open: bad packs
void test_reject_any_truncation() {
  const Bytes b = build(basicSpec());
  for (size_t n = 0; n < b.size(); n++) {
    Bytes cut(b.begin(), b.begin() + n);
    TEST_ASSERT_TRUE_MESSAGE(openBytes(cut) != Error::kNone, "truncated pack opened");
    if (n < 24) continue;                              // no room for the size and CRC fields
    seal(cut);                                         // even with a matching size and CRC
    TEST_ASSERT_TRUE_MESSAGE(openBytes(cut) != Error::kNone, "resealed truncated pack opened");
  }
  Bytes longer = b;
  longer.push_back(0);
  ASSERT_ERR(Error::kSize, longer);
}

void test_reject_any_bit_flip() {
  const Bytes good = build(basicSpec());
  for (size_t i = 0; i < good.size(); i++) {
    for (int bit = 0; bit < 8; bit++) {
      Bytes b = good;
      b[i] ^= static_cast<uint8_t>(1 << bit);
      TEST_ASSERT_TRUE_MESSAGE(openBytes(b) != Error::kNone, "pack with a flipped bit opened");
    }
  }
  Bytes big = Bytes(test_pack::kData, test_pack::kData + test_pack::kSize);
  for (size_t i = 0; i < big.size(); i += 997) {
    big[i] ^= 0x10;
    TEST_ASSERT_TRUE_MESSAGE(openBytes(big) != Error::kNone, "test pack with a flipped bit opened");
    big[i] ^= 0x10;
  }
}

void test_reject_header_fields() {
  const Bytes good = build(basicSpec());
  Pack p;
  TEST_ASSERT_EQUAL(Error::kTooSmall, p.open(nullptr, 100, g_scratch, sizeof(g_scratch)));
  TEST_ASSERT_EQUAL(Error::kScratch, p.open(good.data(), good.size(), g_scratch, 11));
  TEST_ASSERT_EQUAL(Error::kScratch, p.open(good.data(), good.size(), nullptr, 100));
  TEST_ASSERT_FALSE(p.ok());

  Bytes b = good; b[0] = 's'; sealCrcOnly(b);            ASSERT_ERR(Error::kMagic, b);
  b = good; put16(b, 4, 3); sealCrcOnly(b);              ASSERT_ERR(Error::kVersion, b);
  b = good; put16(b, 4, 2); sealCrcOnly(b);              ASSERT_ERR(Error::kStates, b);   // version 2 needs 12 states
  b = good; put32(b, 16, static_cast<uint32_t>(b.size() + 1)); sealCrcOnly(b); ASSERT_ERR(Error::kSize, b);
  b = good; put32(b, 20, 0);                             ASSERT_ERR(Error::kCrc, b);
  b = good; put16(b, 6, 0); sealCrcOnly(b);              ASSERT_ERR(Error::kDims, b);
  b = good; put16(b, 6, kMaxW + 1); sealCrcOnly(b);      ASSERT_ERR(Error::kDims, b);
  b = good; put16(b, 8, 0); sealCrcOnly(b);              ASSERT_ERR(Error::kDims, b);
  b = good; put16(b, 8, kMaxH + 1); sealCrcOnly(b);      ASSERT_ERR(Error::kDims, b);
  b = good; b[10] = 2; b[11] = 3; sealCrcOnly(b);        ASSERT_ERR(Error::kScale, b);
  b = good; b[11] = 0; sealCrcOnly(b);                   ASSERT_ERR(Error::kScale, b);
  b = good; put16(b, 12, 0); sealCrcOnly(b);             ASSERT_ERR(Error::kPalette, b);
  b = good; put16(b, 12, 257); sealCrcOnly(b);           ASSERT_ERR(Error::kPalette, b);
  b = good; put16(b, 14, 0); sealCrcOnly(b);             ASSERT_ERR(Error::kFrames, b);
  b = good; put16(b, 14, kMaxFrames + 1); sealCrcOnly(b); ASSERT_ERR(Error::kFrames, b);
  b = good; b[24] = 6; sealCrcOnly(b);                   ASSERT_ERR(Error::kStates, b);
  b = good; b[31] = 1; sealCrcOnly(b);                   ASSERT_ERR(Error::kReserved, b);
  // counts that point past the end of the buffer
  b = good; put16(b, 12, 256); sealCrcOnly(b);           ASSERT_ERR(Error::kTooSmall, b);
  b = good; put16(b, 14, 100); sealCrcOnly(b);           ASSERT_ERR(Error::kTooSmall, b);

  Bytes huge(kMaxPackBytes + 1, 0);
  ASSERT_ERR(Error::kTooLarge, huge);
}

void test_reject_state_table() {
  const Bytes good = build(basicSpec());
  const size_t idle = kHeaderBytes + app::kIdle * 4, busy = kHeaderBytes + app::kBusy * 4;
  Bytes b = good; b[idle + 2] = 0; put16(b, idle, 0); sealCrcOnly(b);   ASSERT_ERR(Error::kStateTable, b);  // no idle
  b = good; put16(b, busy, 5); sealCrcOnly(b);                          ASSERT_ERR(Error::kStateTable, b);  // first past the end
  b = good; b[busy + 2] = 3; sealCrcOnly(b);                            ASSERT_ERR(Error::kStateTable, b);  // run past the end
  b = good; b[busy + 3] = 1; sealCrcOnly(b);                            ASSERT_ERR(Error::kStateTable, b);  // reserved
  b = good; b[busy + 2] = 0; sealCrcOnly(b);                            ASSERT_ERR(Error::kStateTable, b);  // count 0 with a first frame
  b = good; put16(b, busy, 0xFFFF); b[busy + 2] = 255; sealCrcOnly(b);  ASSERT_ERR(Error::kStateTable, b);
}

void test_reject_frame_table_and_data() {
  const Bytes good = build(basicSpec());
  const size_t e1 = kFrameTable0 + kFrameEntryBytes;   // entry of frame 1
  const size_t dataOff = kFrameTable0 + 5 * kFrameEntryBytes;
  Bytes b = good; put32(b, e1, 0); sealCrcOnly(b);                      ASSERT_ERR(Error::kFrameTable, b);  // into the header
  b = good; put32(b, e1, static_cast<uint32_t>(dataOff - 1)); sealCrcOnly(b); ASSERT_ERR(Error::kFrameTable, b);
  b = good; put32(b, e1, static_cast<uint32_t>(b.size() + 1)); sealCrcOnly(b); ASSERT_ERR(Error::kFrameTable, b);
  b = good; put32(b, e1, 0xFFFFFFF0u); sealCrcOnly(b);                  ASSERT_ERR(Error::kFrameTable, b);
  b = good; put32(b, e1 + 4, 0); sealCrcOnly(b);                        ASSERT_ERR(Error::kFrameTable, b);  // empty
  b = good; put32(b, e1 + 4, 0xFFFFFFFFu); sealCrcOnly(b);              ASSERT_ERR(Error::kFrameTable, b);  // off + len wraps
  b = good; put32(b, e1 + 4, static_cast<uint32_t>(b.size())); sealCrcOnly(b); ASSERT_ERR(Error::kFrameTable, b);
  b = good; put16(b, e1 + 8, kMinFrameMs - 1); sealCrcOnly(b);          ASSERT_ERR(Error::kFrameTable, b);
  b = good; put16(b, e1 + 8, kMaxFrameMs + 1); sealCrcOnly(b);          ASSERT_ERR(Error::kFrameTable, b);
  b = good; put16(b, e1 + 10, 1); sealCrcOnly(b);                       ASSERT_ERR(Error::kFrameTable, b);
  // RLE that decodes to the wrong number of pixels, or uses a colour outside the palette
  b = good; b[dataOff] = 200; sealCrcOnly(b);                           ASSERT_ERR(Error::kFrameData, b);
  b = good; b[dataOff + 1] = 4; sealCrcOnly(b);                         ASSERT_ERR(Error::kFrameData, b);
  b = good; put32(b, kFrameTable0 + 4, 1); sealCrcOnly(b);              ASSERT_ERR(Error::kFrameData, b);
}

void test_failed_open_closes_previous_pack() {
  const Bytes good = build(basicSpec());
  Bytes bad = good;
  bad[40] ^= 1;
  Pack p;
  TEST_ASSERT_EQUAL(Error::kNone, p.open(good.data(), good.size(), g_scratch, sizeof(g_scratch)));
  TEST_ASSERT_TRUE(p.open(bad.data(), bad.size(), g_scratch, sizeof(g_scratch)) != Error::kNone);
  TEST_ASSERT_FALSE(p.ok());
  uint8_t out[12];
  TEST_ASSERT_FALSE(p.decode(0, out, 12));
  TEST_ASSERT_EQUAL(0, p.stateCount(app::kIdle));
  Player pl;
  TEST_ASSERT_FALSE(pl.update(p, app::kIdle, 0));
}

// ---------------------------------------------------------------- player
void test_player_timing() {
  const Bytes b = build(basicSpec());
  Pack p;
  TEST_ASSERT_EQUAL(Error::kNone, p.open(b.data(), b.size(), g_scratch, sizeof(g_scratch)));
  Player pl;
  TEST_ASSERT_TRUE(pl.update(p, app::kIdle, 1000));     // first call
  TEST_ASSERT_EQUAL(0, pl.frame());
  TEST_ASSERT_FALSE(pl.update(p, app::kIdle, 1099));
  TEST_ASSERT_TRUE(pl.update(p, app::kIdle, 1100));     // 100 ms
  TEST_ASSERT_EQUAL(1, pl.frame());
  TEST_ASSERT_FALSE(pl.update(p, app::kIdle, 1299));
  TEST_ASSERT_TRUE(pl.update(p, app::kIdle, 1300));     // + 200 ms
  TEST_ASSERT_EQUAL(2, pl.frame());
  TEST_ASSERT_FALSE(pl.update(p, app::kIdle, 1599));
  TEST_ASSERT_TRUE(pl.update(p, app::kIdle, 1600));     // + 300 ms -> loops
  TEST_ASSERT_EQUAL(0, pl.frame());
  // a late call does not shorten the next frame's time by more than the lateness
  TEST_ASSERT_TRUE(pl.update(p, app::kIdle, 1730));     // 30 ms late
  TEST_ASSERT_EQUAL(1, pl.frame());
  TEST_ASSERT_FALSE(pl.update(p, app::kIdle, 1899));
  TEST_ASSERT_TRUE(pl.update(p, app::kIdle, 1900));
}

void test_player_state_change_and_fallback() {
  const Bytes b = build(basicSpec());
  Pack p;
  TEST_ASSERT_EQUAL(Error::kNone, p.open(b.data(), b.size(), g_scratch, sizeof(g_scratch)));
  Player pl;
  pl.update(p, app::kIdle, 0);
  pl.update(p, app::kIdle, 100);
  TEST_ASSERT_EQUAL(1, pl.frame());
  TEST_ASSERT_TRUE(pl.update(p, app::kBusy, 150));      // new state starts at its first frame
  TEST_ASSERT_EQUAL(3, pl.frame());
  TEST_ASSERT_FALSE(pl.update(p, app::kBusy, 199));
  TEST_ASSERT_TRUE(pl.update(p, app::kBusy, 200));
  TEST_ASSERT_EQUAL(4, pl.frame());
  TEST_ASSERT_TRUE(pl.update(p, app::kBusy, 260));
  TEST_ASSERT_EQUAL(3, pl.frame());
  TEST_ASSERT_TRUE(pl.update(p, app::kDizzy, 300));     // not in the pack -> idle frames
  TEST_ASSERT_EQUAL(0, pl.frame());
  TEST_ASSERT_TRUE(pl.update(p, app::kDizzy, 400));
  TEST_ASSERT_EQUAL(1, pl.frame());
  TEST_ASSERT_TRUE(pl.update(p, app::kSleep, 500));     // one still frame
  TEST_ASSERT_EQUAL(0, pl.frame());
  TEST_ASSERT_FALSE(pl.update(p, app::kSleep, 100000));
  TEST_ASSERT_EQUAL(0, pl.frame());
  TEST_ASSERT_TRUE(pl.update(p, 250, 100001));         // unknown state -> idle
  TEST_ASSERT_EQUAL(0, pl.frame());
  pl.reset();
  TEST_ASSERT_TRUE(pl.update(p, 250, 100002));
}

void test_player_stall_and_wraparound() {
  const Bytes b = build(basicSpec());
  Pack p;
  TEST_ASSERT_EQUAL(Error::kNone, p.open(b.data(), b.size(), g_scratch, sizeof(g_scratch)));
  Player pl;
  pl.update(p, app::kIdle, 0);
  TEST_ASSERT_TRUE(pl.update(p, app::kIdle, 3600000));  // one hour stall: bounded work, then normal pace
  const int f = pl.frame();
  TEST_ASSERT_TRUE(f >= 0 && f < 3);
  TEST_ASSERT_FALSE(pl.update(p, app::kIdle, 3600049));
  // every frame stays inside the state's run across the millis() wrap
  Player w;
  uint32_t now = 0xFFFFFF00u;
  w.update(p, app::kBusy, now);
  int changes = 0;
  for (int i = 0; i < 600; i++) {
    now += 1;
    if (w.update(p, app::kBusy, now)) changes++;
    TEST_ASSERT_TRUE(w.frame() == 3 || w.frame() == 4);
  }
  TEST_ASSERT_EQUAL(11, changes);                      // changes at 50, 110, 160, ... 550, 600 ms
}

// ---------------------------------------------------------------- version 2 (contract H step 5)
// basicSpec plus: thinking = frames 1..2, notify = frame 4.
static Spec v2Spec() {
  Spec s = basicSpec();
  s.version = 2;
  s.states[kStThinking] = {1, 2};
  s.states[kStNotify] = {4, 1};
  return s;
}

// Pass: a version 2 pack opens; a state with frames is itself, one without is
// drawn by its stand-in, and by idle when the stand-in is missing too.
void test_v2_open_and_resolve() {
  const Bytes b = build(v2Spec());
  Pack p;
  TEST_ASSERT_EQUAL_STRING("ok", errorName(p.open(b.data(), b.size(), g_scratch, sizeof(g_scratch))));
  TEST_ASSERT_EQUAL(2, p.version());
  TEST_ASSERT_EQUAL(kStatesV2, p.states());
  TEST_ASSERT_TRUE(p.stateInPack(kStThinking));
  TEST_ASSERT_EQUAL(kStThinking, p.resolve(kStThinking));
  TEST_ASSERT_EQUAL(1, p.stateFirst(kStThinking));
  TEST_ASSERT_EQUAL(2, p.stateCount(kStThinking));
  TEST_ASSERT_EQUAL(kStNotify, p.resolve(kStNotify));
  TEST_ASSERT_EQUAL(4, p.stateFirst(kStNotify));
  TEST_ASSERT_FALSE(p.stateInPack(kStSubagent));
  TEST_ASSERT_EQUAL(app::kBusy, p.resolve(kStSubagent));
  TEST_ASSERT_EQUAL(app::kBusy, p.resolve(kStCompact));
  TEST_ASSERT_EQUAL(3, p.stateFirst(kStCompact));
  // attention is not in basicSpec: permission -> attention -> idle
  TEST_ASSERT_EQUAL(app::kIdle, p.resolve(kStPermission));
  TEST_ASSERT_EQUAL(0, p.stateFirst(kStPermission));
  TEST_ASSERT_EQUAL(3, p.stateCount(kStPermission));
  for (int st = -3; st < 300; st++) {
    const int r = p.resolve(st);
    TEST_ASSERT_TRUE(r >= 0 && r < kStatesV2 && p.stateInPack(r));
  }
}

// Pass: a version 1 pack is read as before and every extra state lands on a
// persona state it has. Forbidden: reading past its 7-entry table.
void test_v1_pack_has_no_extra_states() {
  Spec spec = basicSpec();
  spec.states[app::kAttention] = {3, 1};
  // Would be "thinking = frames 1..2" if the reader looked past entry 6: in a
  // version 1 pack these bytes are the first palette entries instead.
  const Bytes b = build(spec);
  Pack p;
  TEST_ASSERT_EQUAL_STRING("ok", errorName(p.open(b.data(), b.size(), g_scratch, sizeof(g_scratch))));
  TEST_ASSERT_EQUAL(1, p.version());
  TEST_ASSERT_EQUAL(kStates, p.states());
  for (int st = kStThinking; st <= kStNotify; st++) TEST_ASSERT_FALSE(p.stateInPack(st));
  TEST_ASSERT_EQUAL(app::kBusy, p.resolve(kStThinking));
  TEST_ASSERT_EQUAL(app::kBusy, p.resolve(kStSubagent));
  TEST_ASSERT_EQUAL(app::kBusy, p.resolve(kStCompact));
  TEST_ASSERT_EQUAL(app::kAttention, p.resolve(kStPermission));
  TEST_ASSERT_EQUAL(app::kAttention, p.resolve(kStNotify));
  TEST_ASSERT_EQUAL(app::kIdle, p.resolve(app::kDizzy));
}

// Forbidden: any of these opens.
void test_v2_rejects() {
  Spec s = v2Spec();
  s.version = 3;                                   ASSERT_ERR(Error::kVersion, build(s));
  s = v2Spec(); s.version = 0;                     ASSERT_ERR(Error::kVersion, build(s));
  s = v2Spec(); s.stateByte = kStates;             ASSERT_ERR(Error::kStates, build(s));     // v2 with a v1 count
  s = v2Spec(); s.stateByte = kStatesV2 + 1;       ASSERT_ERR(Error::kStates, build(s));
  s = basicSpec(); s.stateByte = kStatesV2;        ASSERT_ERR(Error::kStates, build(s));     // v1 with a v2 count
  s = v2Spec(); s.states[kStSubagent] = {2, 0};    ASSERT_ERR(Error::kStateTable, build(s)); // count 0 needs first 0
  s = v2Spec(); s.states[kStCompact] = {5, 1};     ASSERT_ERR(Error::kStateTable, build(s)); // first past the frames
  s = v2Spec(); s.states[kStPermission] = {3, 3};  ASSERT_ERR(Error::kStateTable, build(s)); // run past the frames
  // The reserved byte of an extra entry.
  Bytes b = build(v2Spec());
  b[kHeaderBytes + kStNotify * 4 + 3] = 1;
  seal(b);
  ASSERT_ERR(Error::kStateTable, b);
  // Every truncation and every single bit flip of a version 2 pack.
  const Bytes good = build(v2Spec());
  for (size_t n = 0; n < good.size(); n++) {
    Bytes cut(good.begin(), good.begin() + static_cast<long>(n));
    TEST_ASSERT_TRUE(openBytes(cut) != Error::kNone);
  }
  for (size_t i = 0; i < good.size(); i++) {
    for (int bit = 0; bit < 8; bit++) {
      Bytes f = good;
      f[i] ^= static_cast<uint8_t>(1 << bit);
      TEST_ASSERT_TRUE(openBytes(f) != Error::kNone);
    }
  }
}

// Pass: two states drawn by the same frames are one for the player.
// Forbidden: the busy animation starts over at every thinking <-> working.
void test_player_same_frames_no_restart() {
  const Bytes b = build(basicSpec());                  // version 1: thinking -> busy
  Pack p;
  TEST_ASSERT_EQUAL(Error::kNone, p.open(b.data(), b.size(), g_scratch, sizeof(g_scratch)));
  Player pl;
  TEST_ASSERT_TRUE(pl.update(p, kStThinking, 0));
  TEST_ASSERT_EQUAL(3, pl.frame());
  TEST_ASSERT_TRUE(pl.update(p, kStThinking, 50));     // busy frame 3 is 50 ms
  TEST_ASSERT_EQUAL(4, pl.frame());
  TEST_ASSERT_FALSE(pl.update(p, app::kBusy, 60));     // working: same frames, no restart
  TEST_ASSERT_EQUAL(4, pl.frame());
  TEST_ASSERT_FALSE(pl.update(p, kStSubagent, 70));
  TEST_ASSERT_EQUAL(4, pl.frame());

  const Bytes b2 = build(v2Spec());                    // version 2: thinking has its own frames
  Pack p2;
  TEST_ASSERT_EQUAL(Error::kNone, p2.open(b2.data(), b2.size(), g_scratch, sizeof(g_scratch)));
  Player pl2;
  TEST_ASSERT_TRUE(pl2.update(p2, app::kBusy, 0));
  TEST_ASSERT_EQUAL(3, pl2.frame());
  TEST_ASSERT_TRUE(pl2.update(p2, kStThinking, 10));   // other frames: starts at its first
  TEST_ASSERT_EQUAL(1, pl2.frame());
  TEST_ASSERT_TRUE(pl2.update(p2, kStNotify, 20));
  TEST_ASSERT_EQUAL(4, pl2.frame());
}

// ---------------------------------------------------------------- shared vector
// test/vectors/daemon_built.spk is written by the daemon's pack writer from
// daemon_built.json (daemon test/contract.test.ts keeps the two equal). Here the
// board parser opens it: what the daemon builds is what the board accepts.
static Bytes readVector(const char* name) {
  std::string dir = __FILE__;
  for (int up = 0; up < 2; up++) {
    const size_t cut = dir.find_last_of("/\\");
    dir = cut == std::string::npos ? std::string(".") : dir.substr(0, cut);
  }
  FILE* f = fopen((dir + "/vectors/" + name).c_str(), "rb");
  if (!f) f = fopen((std::string("test/vectors/") + name).c_str(), "rb");
  Bytes out;
  if (!f) return out;
  uint8_t buf[4096];
  size_t n;
  while ((n = fread(buf, 1, sizeof(buf), f)) > 0) out.insert(out.end(), buf, buf + n);
  fclose(f);
  return out;
}

void test_open_daemon_built_pack() {
  const Bytes spk = readVector("daemon_built.spk");
  const Bytes json = readVector("daemon_built.json");
  TEST_ASSERT_TRUE_MESSAGE(!spk.empty() && !json.empty(), "test/vectors/daemon_built.* not found");
  JsonDocument v;
  TEST_ASSERT_FALSE(static_cast<bool>(deserializeJson(v, json.data(), json.size())));

  Pack p;
  TEST_ASSERT_EQUAL_STRING("ok", errorName(p.open(spk.data(), spk.size(), g_scratch, sizeof(g_scratch))));
  TEST_ASSERT_EQUAL(v["width"].as<int>(), p.width());
  TEST_ASSERT_EQUAL(v["height"].as<int>(), p.height());
  TEST_ASSERT_EQUAL(v["scale"]["num"].as<int>(), p.scaleNum());
  TEST_ASSERT_EQUAL(v["scale"]["den"].as<int>(), p.scaleDen());
  JsonArrayConst palette = v["palette"];
  TEST_ASSERT_EQUAL(palette.size(), static_cast<size_t>(p.paletteCount()));
  for (size_t i = 0; i < palette.size(); i++)
    TEST_ASSERT_EQUAL_HEX16(palette[i].as<unsigned>(), p.color(static_cast<int>(i)));
  // State table order is the persona order; the names are the persona names.
  for (int s = 0; s < kStates; s++) {
    JsonObjectConst run = v["states"][app::personaName(static_cast<app::Persona>(s))];
    TEST_ASSERT_FALSE(run.isNull());
    const int count = run["count"].as<int>();
    TEST_ASSERT_EQUAL(count > 0, p.stateInPack(s));
    if (count > 0) {
      TEST_ASSERT_EQUAL(run["first"].as<int>(), p.stateFirst(s));
      TEST_ASSERT_EQUAL(count, p.stateCount(s));
    }
  }
  JsonArrayConst frames = v["frames"];
  TEST_ASSERT_EQUAL(frames.size(), static_cast<size_t>(p.frames()));
  const size_t pixels = static_cast<size_t>(p.width()) * p.height();
  bool sawMin = false, sawMax = false;
  for (size_t f = 0; f < frames.size(); f++) {
    const unsigned ms = frames[f]["ms"].as<unsigned>();
    TEST_ASSERT_EQUAL_UINT16(ms, p.frameMs(static_cast<int>(f)));
    sawMin = sawMin || ms == kMinFrameMs;
    sawMax = sawMax || ms == kMaxFrameMs;
    JsonArrayConst px = frames[f]["indexes"];
    TEST_ASSERT_EQUAL(pixels, px.size());
    TEST_ASSERT_TRUE(p.decode(static_cast<int>(f), g_scratch, sizeof(g_scratch)));
    for (size_t i = 0; i < pixels; i++) TEST_ASSERT_EQUAL_UINT8(px[i].as<unsigned>(), g_scratch[i]);
  }
  TEST_ASSERT_TRUE_MESSAGE(sawMin && sawMax, "the vector holds the shortest and the longest frame time");
}

// The version 2 vector (contract H step 5): the daemon's writer and this
// parser agree on the five extra entries, by name and in table order.
// Forbidden: the file is missing, or is not version 2, and the test passes.
void test_open_daemon_built_v2_pack() {
  const Bytes spk = readVector("daemon_built_v2.spk");
  const Bytes json = readVector("daemon_built_v2.json");
  TEST_ASSERT_TRUE_MESSAGE(!spk.empty() && !json.empty(), "test/vectors/daemon_built_v2.* not found");
  JsonDocument v;
  TEST_ASSERT_FALSE(static_cast<bool>(deserializeJson(v, json.data(), json.size())));
  Pack p;
  TEST_ASSERT_EQUAL_STRING("ok", errorName(p.open(spk.data(), spk.size(), g_scratch, sizeof(g_scratch))));
  TEST_ASSERT_EQUAL(2, p.version());
  TEST_ASSERT_EQUAL(kStatesV2, p.states());
  static const char* const kExtraNames[kStatesV2 - kStates] = {"thinking", "subagent", "compact", "permission", "notify"};
  int withFrames = 0, without = 0;
  for (int s = 0; s < kStatesV2; s++) {
    JsonObjectConst run = s < kStates ? v["states"][app::personaName(static_cast<app::Persona>(s))]
                                      : v["extra"][kExtraNames[s - kStates]];
    TEST_ASSERT_FALSE(run.isNull());
    const int count = run["count"].as<int>();
    TEST_ASSERT_EQUAL(count > 0, p.stateInPack(s));
    if (count > 0) {
      TEST_ASSERT_EQUAL(s, p.resolve(s));
      TEST_ASSERT_EQUAL(run["first"].as<int>(), p.stateFirst(s));
      TEST_ASSERT_EQUAL(count, p.stateCount(s));
      if (s >= kStates) withFrames++;
    } else if (s >= kStates) {
      TEST_ASSERT_TRUE(p.resolve(s) < kStates);       // a persona state stands in
      without++;
    }
  }
  TEST_ASSERT_TRUE_MESSAGE(withFrames >= 2 && without >= 2, "the vector covers extra states with and without frames");
  JsonArrayConst frames = v["frames"];
  TEST_ASSERT_EQUAL(frames.size(), static_cast<size_t>(p.frames()));
  const size_t pixels = static_cast<size_t>(p.width()) * p.height();
  for (size_t f = 0; f < frames.size(); f++) {
    TEST_ASSERT_EQUAL_UINT16(frames[f]["ms"].as<unsigned>(), p.frameMs(static_cast<int>(f)));
    JsonArrayConst px = frames[f]["indexes"];
    TEST_ASSERT_TRUE(p.decode(static_cast<int>(f), g_scratch, sizeof(g_scratch)));
    for (size_t i = 0; i < pixels; i++) TEST_ASSERT_EQUAL_UINT8(px[i].as<unsigned>(), g_scratch[i]);
  }
}

int main() {
  UNITY_BEGIN();
  RUN_TEST(test_crc32_known_value);
  RUN_TEST(test_dim565);
  RUN_TEST(test_rle_valid);
  RUN_TEST(test_rle_rejects);
  RUN_TEST(test_rle_never_writes_outside);
  RUN_TEST(test_open_basic);
  RUN_TEST(test_open_generated_test_pack);
  RUN_TEST(test_open_daemon_built_pack);
  RUN_TEST(test_open_daemon_built_v2_pack);
  RUN_TEST(test_v2_open_and_resolve);
  RUN_TEST(test_v1_pack_has_no_extra_states);
  RUN_TEST(test_v2_rejects);
  RUN_TEST(test_player_same_frames_no_restart);
  RUN_TEST(test_scale_and_box);
  RUN_TEST(test_reject_any_truncation);
  RUN_TEST(test_reject_any_bit_flip);
  RUN_TEST(test_reject_header_fields);
  RUN_TEST(test_reject_state_table);
  RUN_TEST(test_reject_frame_table_and_data);
  RUN_TEST(test_failed_open_closes_previous_pack);
  RUN_TEST(test_player_timing);
  RUN_TEST(test_player_state_change_and_fallback);
  RUN_TEST(test_player_stall_and_wraparound);
  return UNITY_END();
}
