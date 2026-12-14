// Contract O (host): screen rotation (docs/decisions/0006-auto-rotation.md).
//   T1  rot565::rotate: corners and an asymmetric pattern land where a clockwise quarter
//       turn puts them, for 0/90/180/270; four quarter turns give the source back; 1 then 3
//       and 2 then 2 give it back; sizes that are not a multiple of the tile; nothing is
//       written outside dst.
//   T2  OrientFilter (step O2): the measured sides (0006 B3) give their quarter after
//       kOrientHoldMs and not before; lying flat, a steep tilt and shaking keep the side;
//       a short swing to another side does not turn; noise at the threshold does not flip;
//       millis() wraparound.
// Forbidden: any pixel off; a write past dst (guard words changed); src changed; a turn
// before kOrientHoldMs; a turn while flat, tilted 45 degrees or shaken.
#include <stdio.h>
#include <string.h>
#include <unity.h>

#include <vector>

#include "app_config.h"
#include "orient.h"
#include "rotate565.h"

void setUp() {}
void tearDown() {}

namespace {

constexpr uint16_t kGuard = 0xA55A;
constexpr int kPad = 64;

// A pattern where every pixel differs: value = y * n + x (n <= 256 keeps it in 16 bits).
std::vector<uint16_t> pattern(int n) {
  std::vector<uint16_t> v(static_cast<size_t>(n) * n);
  for (int y = 0; y < n; y++)
    for (int x = 0; x < n; x++) v[static_cast<size_t>(y) * n + x] = static_cast<uint16_t>(y * n + x);
  return v;
}

// The reference: where a clockwise quarter turn sends source (r, c).
uint16_t expected(const std::vector<uint16_t>& src, int n, int quarter, int y, int x) {
  switch (quarter & 3) {
    case 0: return src[static_cast<size_t>(y) * n + x];
    case 1: return src[static_cast<size_t>(n - 1 - x) * n + y];
    case 2: return src[static_cast<size_t>(n - 1 - y) * n + (n - 1 - x)];
    default: return src[static_cast<size_t>(x) * n + (n - 1 - y)];
  }
}

// dst with guard words before and after, to catch a write outside it.
struct Guarded {
  std::vector<uint16_t> buf;
  int n;
  explicit Guarded(int size) : buf(static_cast<size_t>(size) * size + 2 * kPad, kGuard), n(size) {}
  uint16_t* data() { return buf.data() + kPad; }
  bool guardsIntact() const {
    for (int i = 0; i < kPad; i++) {
      if (buf[i] != kGuard || buf[buf.size() - 1 - i] != kGuard) return false;
    }
    return true;
  }
};

void checkAll(int n) {
  const std::vector<uint16_t> src = pattern(n);
  const std::vector<uint16_t> before = src;
  for (int q = 0; q < 4; q++) {
    Guarded dst(n);
    rot565::rotate(dst.data(), src.data(), n, static_cast<uint8_t>(q));
    TEST_ASSERT_TRUE_MESSAGE(dst.guardsIntact(), "write outside dst");
    int bad = 0;
    for (int y = 0; y < n; y++)
      for (int x = 0; x < n; x++)
        if (dst.data()[static_cast<size_t>(y) * n + x] != expected(src, n, q, y, x)) bad++;
    char msg[48];
    snprintf(msg, sizeof(msg), "n=%d quarter=%d", n, q);
    TEST_ASSERT_EQUAL_INT_MESSAGE(0, bad, msg);
  }
  TEST_ASSERT_TRUE_MESSAGE(src == before, "src changed");
}

std::vector<uint16_t> turn(const std::vector<uint16_t>& v, int n, uint8_t q) {
  std::vector<uint16_t> out(v.size(), 0);
  rot565::rotate(out.data(), v.data(), n, q);
  return out;
}

}  // namespace

// The four corners, named, for the panel size: 90 cw puts the top-left at the top-right.
void test_corners_480() {
  const int n = 480;
  std::vector<uint16_t> src(static_cast<size_t>(n) * n, 0);
  const uint16_t TL = 1, TR = 2, BR = 3, BL = 4;
  src[0] = TL;
  src[n - 1] = TR;
  src[static_cast<size_t>(n - 1) * n + (n - 1)] = BR;
  src[static_cast<size_t>(n - 1) * n] = BL;
  auto at = [&](const std::vector<uint16_t>& v, int y, int x) { return v[static_cast<size_t>(y) * n + x]; };

  const auto r1 = turn(src, n, 1);   // 90 cw: TL -> top-right, TR -> bottom-right ...
  TEST_ASSERT_EQUAL_UINT16(TL, at(r1, 0, n - 1));
  TEST_ASSERT_EQUAL_UINT16(TR, at(r1, n - 1, n - 1));
  TEST_ASSERT_EQUAL_UINT16(BR, at(r1, n - 1, 0));
  TEST_ASSERT_EQUAL_UINT16(BL, at(r1, 0, 0));

  const auto r2 = turn(src, n, 2);
  TEST_ASSERT_EQUAL_UINT16(TL, at(r2, n - 1, n - 1));
  TEST_ASSERT_EQUAL_UINT16(BR, at(r2, 0, 0));

  const auto r3 = turn(src, n, 3);   // 270 cw = 90 ccw: TL -> bottom-left
  TEST_ASSERT_EQUAL_UINT16(TL, at(r3, n - 1, 0));
  TEST_ASSERT_EQUAL_UINT16(TR, at(r3, 0, 0));
  TEST_ASSERT_EQUAL_UINT16(BR, at(r3, 0, n - 1));
  TEST_ASSERT_EQUAL_UINT16(BL, at(r3, n - 1, n - 1));
}

void test_every_pixel_tile_multiple() { checkAll(64); }
void test_every_pixel_not_tile_multiple() {
  checkAll(1);
  checkAll(15);
  checkAll(17);
  checkAll(37);
}

// The panel size, every pixel (values wrap at 16 bits: checked against the same reference).
void test_every_pixel_480() {
  const int n = 480;
  std::vector<uint16_t> src(static_cast<size_t>(n) * n);
  for (size_t i = 0; i < src.size(); i++) src[i] = static_cast<uint16_t>(i * 2654435761u >> 16);
  for (int q = 0; q < 4; q++) {
    Guarded dst(n);
    rot565::rotate(dst.data(), src.data(), n, static_cast<uint8_t>(q));
    TEST_ASSERT_TRUE(dst.guardsIntact());
    int bad = 0;
    for (int y = 0; y < n; y++)
      for (int x = 0; x < n; x++)
        if (dst.data()[static_cast<size_t>(y) * n + x] != expected(src, n, q, y, x)) bad++;
    TEST_ASSERT_EQUAL_INT(0, bad);
  }
}

void test_round_trips() {
  const int n = 48;
  const auto src = pattern(n);
  TEST_ASSERT_TRUE(turn(turn(turn(turn(src, n, 1), n, 1), n, 1), n, 1) == src);
  TEST_ASSERT_TRUE(turn(turn(src, n, 1), n, 3) == src);
  TEST_ASSERT_TRUE(turn(turn(src, n, 2), n, 2) == src);
  TEST_ASSERT_TRUE(turn(src, n, 4) == src);   // taken mod 4
  TEST_ASSERT_TRUE(turn(src, n, 5) == turn(src, n, 1));
}

// ---------------------------------------------------------------- T2 OrientFilter
using app::OrientFilter;

struct Pose { const char* name; float ax, ay, az; int quarter; };
// The board's own numbers (0006 B3, 2026-11-23); buttons down is the inferred fourth side.
constexpr Pose kMeasured[] = {
    {"buttons up",    -0.08f, +1.03f, -0.00f, 0},
    {"buttons left",  +0.98f, +0.05f, +0.03f, 1},
    {"buttons right", -1.01f, +0.07f, +0.03f, 3},
    {"buttons right (2)", -1.02f, +0.20f, -0.00f, 3},
    {"buttons up (2)", -0.11f, +1.04f, +0.08f, 0},
    {"buttons down (inferred)", +0.05f, -1.00f, +0.03f, 2},
};

// Feeds the same sample every kImuReadMs from `t` for `ms`; returns the last non -1 answer.
int feed(OrientFilter& f, float ax, float ay, float az, uint32_t& t, uint32_t ms) {
  int got = -1;
  for (uint32_t end = t + ms; static_cast<int32_t>(end - t) > 0; t += cfg::kImuReadMs) {
    const int r = f.update(ax, ay, az, t);
    if (r >= 0) got = r;
  }
  return got;
}

void test_candidate_measured() {
  for (const Pose& p : kMeasured) {
    TEST_ASSERT_EQUAL_INT_MESSAGE(p.quarter, OrientFilter::candidate(p.ax, p.ay, p.az), p.name);
  }
  TEST_ASSERT_EQUAL_INT(-1, OrientFilter::candidate(0.02f, 0.03f, 1.0f));     // flat, screen up
  TEST_ASSERT_EQUAL_INT(-1, OrientFilter::candidate(0.02f, 0.03f, -1.0f));    // flat, screen down
  TEST_ASSERT_EQUAL_INT(-1, OrientFilter::candidate(0.707f, 0.707f, 0.0f));   // 45 degrees between sides
  TEST_ASSERT_EQUAL_INT(-1, OrientFilter::candidate(1.6f, 0.1f, 0.0f));       // shaken: too strong
  TEST_ASSERT_EQUAL_INT(-1, OrientFilter::candidate(0.6f, 0.1f, 0.0f));       // falling / too weak
  TEST_ASSERT_EQUAL_INT(-1, OrientFilter::candidate(0.0f, 0.0f, 0.0f));
  // Leaning back on a stand: still the side, the screen tilted up 40 degrees.
  TEST_ASSERT_EQUAL_INT(1, OrientFilter::candidate(0.77f, 0.05f, 0.64f));
}

void test_hold_time() {
  for (const Pose& p : kMeasured) {
    OrientFilter f;
    uint32_t t = 5000;
    TEST_ASSERT_EQUAL_INT(-1, f.current());
    // kOrientHoldMs - one sample: not yet.
    TEST_ASSERT_EQUAL_INT_MESSAGE(-1, feed(f, p.ax, p.ay, p.az, t, cfg::kOrientHoldMs), p.name);
    TEST_ASSERT_EQUAL_INT(-1, f.current());
    // The sample at exactly kOrientHoldMs after the first: taken, once.
    TEST_ASSERT_EQUAL_INT_MESSAGE(p.quarter, f.update(p.ax, p.ay, p.az, t), p.name);
    TEST_ASSERT_EQUAL_INT(p.quarter, f.current());
    t += cfg::kImuReadMs;
    TEST_ASSERT_EQUAL_INT(-1, feed(f, p.ax, p.ay, p.az, t, 5000));   // no repeat while it stays
  }
}

void test_flat_and_tilt_keep() {
  OrientFilter f;
  uint32_t t = 0;
  TEST_ASSERT_EQUAL_INT(1, feed(f, 0.98f, 0.05f, 0.03f, t, 2000));
  TEST_ASSERT_EQUAL_INT(-1, feed(f, 0.02f, 0.03f, 1.0f, t, 10000));    // laid flat
  TEST_ASSERT_EQUAL_INT(-1, feed(f, 0.707f, -0.707f, 0.0f, t, 10000)); // 45 degrees toward buttons down
  TEST_ASSERT_EQUAL_INT(-1, feed(f, 1.6f, 0.1f, 0.0f, t, 10000));      // shaken
  TEST_ASSERT_EQUAL_INT(1, f.current());
}

void test_short_swing_does_not_turn() {
  OrientFilter f;
  uint32_t t = 0;
  TEST_ASSERT_EQUAL_INT(1, feed(f, 0.98f, 0.05f, 0.03f, t, 2000));
  // Picked up and turned to buttons right for less than the hold, then put back.
  TEST_ASSERT_EQUAL_INT(-1, feed(f, -1.01f, 0.07f, 0.03f, t, cfg::kOrientHoldMs - cfg::kImuReadMs));
  TEST_ASSERT_EQUAL_INT(-1, feed(f, 0.98f, 0.05f, 0.03f, t, 3000));
  TEST_ASSERT_EQUAL_INT(1, f.current());
  // A swing broken by one flat sample starts the hold over.
  for (int i = 0; i < 20; i++) {
    TEST_ASSERT_EQUAL_INT(-1, feed(f, -1.01f, 0.07f, 0.03f, t, cfg::kOrientHoldMs - cfg::kImuReadMs));
    TEST_ASSERT_EQUAL_INT(-1, f.update(0.02f, 0.03f, 1.0f, t));
    t += cfg::kImuReadMs;
  }
  TEST_ASSERT_EQUAL_INT(1, f.current());
  // Then held: turns.
  TEST_ASSERT_EQUAL_INT(3, feed(f, -1.01f, 0.07f, 0.03f, t, cfg::kOrientHoldMs + cfg::kImuReadMs));
}

void test_threshold_noise_does_not_flip() {
  OrientFilter f;
  uint32_t t = 0;
  TEST_ASSERT_EQUAL_INT(0, feed(f, -0.08f, 1.03f, 0.0f, t, 2000));   // buttons up
  // Tilted to near 45 degrees toward buttons left: X hovers at the on-threshold while Y
  // stays above the off-threshold, so no sample is a candidate for X.
  for (int i = 0; i < 200; i++) {
    const float x = (i & 1) ? 0.76f : 0.74f;
    TEST_ASSERT_EQUAL_INT(-1, f.update(x, 0.62f, 0.0f, t));
    t += cfg::kImuReadMs;
  }
  // X at the threshold with Y low: alternates candidate 1 / none, the hold never completes.
  for (int i = 0; i < 200; i++) {
    const float x = (i & 1) ? 0.80f : 0.70f;
    TEST_ASSERT_EQUAL_INT(-1, f.update(x, 0.45f, 0.0f, t));
    t += cfg::kImuReadMs;
  }
  TEST_ASSERT_EQUAL_INT(0, f.current());
}

void test_millis_wraparound() {
  OrientFilter f;
  uint32_t t = 0xFFFFFFFFu - 300;   // the hold crosses 0
  TEST_ASSERT_EQUAL_INT(1, feed(f, 0.98f, 0.05f, 0.03f, t, cfg::kOrientHoldMs + cfg::kImuReadMs));
  TEST_ASSERT_LESS_THAN_UINT32(0x10000u, t);
}

// R3: the `rot <n>` argument (status_app.cpp). Forbidden: anything but one digit 0..3 taken.
void test_parse_quarter() {
  TEST_ASSERT_EQUAL_INT(0, app::parseQuarter("0"));
  TEST_ASSERT_EQUAL_INT(1, app::parseQuarter("1"));
  TEST_ASSERT_EQUAL_INT(2, app::parseQuarter("2"));
  TEST_ASSERT_EQUAL_INT(3, app::parseQuarter("3"));
  const char* const bad[] = {"", "4", "9", "-1", "01", "1 ", " 1", "auto", "a", "/"};
  for (const char* s : bad) TEST_ASSERT_EQUAL_INT_MESSAGE(-1, app::parseQuarter(s), s);
}

int main() {
  UNITY_BEGIN();
  RUN_TEST(test_corners_480);
  RUN_TEST(test_every_pixel_tile_multiple);
  RUN_TEST(test_every_pixel_not_tile_multiple);
  RUN_TEST(test_every_pixel_480);
  RUN_TEST(test_round_trips);
  RUN_TEST(test_candidate_measured);
  RUN_TEST(test_hold_time);
  RUN_TEST(test_flat_and_tilt_keep);
  RUN_TEST(test_short_swing_does_not_turn);
  RUN_TEST(test_threshold_noise_does_not_flip);
  RUN_TEST(test_millis_wraparound);
  RUN_TEST(test_parse_quarter);
  return UNITY_END();
}
