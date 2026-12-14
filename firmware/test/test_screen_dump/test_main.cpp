// Contract SC (docs/decisions/0013): the screen dump encoder (src/smolino_apps/dev/screen_dump.h),
// SC-H1. A reader written here independently of the encoder turns the lines back into pixels.
// Pass: every frame comes back exactly; every line is shorter than 512 bytes and ends with
// "\n"; the end line's counts and CRC match; a sink that refuses stops the dump.
// Forbidden: a changed pixel, a line of 512 bytes or more, an end line after a refusal.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unity.h>

#include <string>
#include <vector>

#include "dev/screen_dump.h"

void setUp() {}
void tearDown() {}

namespace {

constexpr int W = 480, H = 480;

std::vector<std::string> g_lines;

bool keep(const char* s, size_t n) {
  g_lines.emplace_back(s, n);
  return true;
}

int b64v(char c) {
  if (c >= 'A' && c <= 'Z') return c - 'A';
  if (c >= 'a' && c <= 'z') return c - 'a' + 26;
  if (c >= '0' && c <= '9') return c - '0' + 52;
  if (c == '+') return 62;
  if (c == '/') return 63;
  return -1;
}

std::vector<uint8_t> unb64(const std::string& s) {
  std::vector<uint8_t> out;
  TEST_ASSERT_EQUAL_INT(0, static_cast<int>(s.size() % 4));
  for (size_t i = 0; i < s.size(); i += 4) {
    int v[4];
    for (int k = 0; k < 4; k++) v[k] = s[i + k] == '=' ? 0 : b64v(s[i + k]);
    for (int k = 0; k < 4; k++) TEST_ASSERT_TRUE(v[k] >= 0);
    const uint32_t x = (v[0] << 18) | (v[1] << 12) | (v[2] << 6) | v[3];
    out.push_back(static_cast<uint8_t>(x >> 16));
    if (s[i + 2] != '=') out.push_back(static_cast<uint8_t>(x >> 8));
    if (s[i + 3] != '=') out.push_back(static_cast<uint8_t>(x));
  }
  return out;
}

// Plain bitwise CRC-32 (IEEE), not the encoder's function.
uint32_t crcRef(const std::vector<uint16_t>& px) {
  uint32_t c = 0xFFFFFFFFu;
  for (uint16_t p : px) {
    const uint8_t b[2] = {static_cast<uint8_t>(p & 0xFF), static_cast<uint8_t>(p >> 8)};
    for (uint8_t x : b) {
      c ^= x;
      for (int k = 0; k < 8; k++) c = (c & 1) ? (c >> 1) ^ 0xEDB88320u : c >> 1;
    }
  }
  return ~c;
}

// Reads g_lines back; checks the framing on the way.
std::vector<uint16_t> readBack(uint8_t rotation) {
  TEST_ASSERT_TRUE(g_lines.size() >= 2);
  char want[64];
  snprintf(want, sizeof(want), "@scr begin %d %d %u rle16\n", W, H, rotation);
  TEST_ASSERT_EQUAL_STRING(want, g_lines.front().c_str());
  std::vector<uint8_t> runs;
  for (size_t i = 1; i + 1 < g_lines.size(); i++) {
    const std::string& l = g_lines[i];
    char head[32];
    snprintf(head, sizeof(head), "@scr d %u ", static_cast<unsigned>(i - 1));
    TEST_ASSERT_EQUAL_INT(0, l.compare(0, strlen(head), head));
    TEST_ASSERT_EQUAL_CHAR('\n', l.back());
    const std::vector<uint8_t> b = unb64(l.substr(strlen(head), l.size() - strlen(head) - 1));
    TEST_ASSERT_TRUE(b.size() <= screen_dump::kChunkBytes);
    TEST_ASSERT_EQUAL_INT(0, static_cast<int>(b.size() % 4));
    runs.insert(runs.end(), b.begin(), b.end());
  }
  std::vector<uint16_t> px;
  for (size_t i = 0; i < runs.size(); i += 4) {
    const uint32_t count = runs[i] | (runs[i + 1] << 8);
    const uint16_t v = static_cast<uint16_t>(runs[i + 2] | (runs[i + 3] << 8));
    TEST_ASSERT_TRUE(count >= 1);
    px.insert(px.end(), count, v);
  }
  unsigned long n = 0, total = 0, crc = 0;
  TEST_ASSERT_EQUAL_INT(3, sscanf(g_lines.back().c_str(), "@scr end %lu %lu %lx", &n, &total, &crc));
  TEST_ASSERT_EQUAL_UINT32(g_lines.size() - 2, n);
  TEST_ASSERT_EQUAL_UINT32(px.size(), total);
  TEST_ASSERT_EQUAL_HEX32(crcRef(px), static_cast<uint32_t>(crc));
  for (const std::string& l : g_lines) {
    TEST_ASSERT_TRUE(l.size() < 512);
    TEST_ASSERT_TRUE(l.size() <= screen_dump::kLineMax);
  }
  return px;
}

void roundTrip(const std::vector<uint16_t>& px, uint8_t rotation) {
  g_lines.clear();
  TEST_ASSERT_TRUE(screen_dump::dump(px.data(), W, H, rotation, keep));
  const std::vector<uint16_t> back = readBack(rotation);
  TEST_ASSERT_EQUAL_UINT32(px.size(), back.size());
  TEST_ASSERT_EQUAL_MEMORY(px.data(), back.data(), px.size() * 2);
}

}  // namespace

void test_black_frame() {
  std::vector<uint16_t> px(W * H, 0);
  roundTrip(px, 0);
  // 230,400 equal pixels: runs of at most 65535, so 4 runs, one data line.
  TEST_ASSERT_EQUAL_UINT32(3, g_lines.size());
}

void test_drawn_frame() {
  std::vector<uint16_t> px(W * H, 0);
  for (int y = 100; y < 300; y++)
    for (int x = 50; x < 400; x++) px[y * W + x] = static_cast<uint16_t>(0xE007 + (x / 40));   // stored bytes swapped
  for (int i = 0; i < W; i++) px[i * W + i] = 0xFFFF;
  roundTrip(px, 1);
}

void test_noise_frame_worst_case() {
  std::vector<uint16_t> px(W * H);
  uint32_t s = 12345;
  for (auto& p : px) {
    s = s * 1103515245u + 12345u;
    p = static_cast<uint16_t>(s >> 16);
  }
  roundTrip(px, 3);
  // About one run per pixel: 230,400 * 4 / 288 = 3,200 data lines, all within the limit.
  TEST_ASSERT_TRUE(g_lines.size() > 3000);
}

void test_crc_matches_zlib_check_value() {
  // CRC-32 of "123456789" is CBF43926 (the usual check value).
  const uint8_t s[] = {'1', '2', '3', '4', '5', '6', '7', '8', '9'};
  TEST_ASSERT_EQUAL_HEX32(0xCBF43926u, screen_dump::crc32Update(0, s, sizeof(s)));
}

void test_refusing_sink_stops_without_end() {
  std::vector<uint16_t> px(W * H);
  for (size_t i = 0; i < px.size(); i++) px[i] = static_cast<uint16_t>(i * 7);
  g_lines.clear();
  int taken = 0;
  const bool ok = screen_dump::dump(px.data(), W, H, 0, [&taken](const char* s, size_t n) {
    if (taken == 5) return false;
    taken++;
    g_lines.emplace_back(s, n);
    return true;
  });
  TEST_ASSERT_FALSE(ok);
  TEST_ASSERT_EQUAL_INT(5, static_cast<int>(g_lines.size()));
  for (const std::string& l : g_lines) TEST_ASSERT_EQUAL_INT(std::string::npos, l.find("@scr end"));
}

void test_no_frame() {
  g_lines.clear();
  TEST_ASSERT_FALSE(screen_dump::dump(nullptr, W, H, 0, keep));
  TEST_ASSERT_EQUAL_UINT32(0, g_lines.size());
}

int main() {
  UNITY_BEGIN();
  RUN_TEST(test_black_frame);
  RUN_TEST(test_drawn_frame);
  RUN_TEST(test_noise_frame_worst_case);
  RUN_TEST(test_crc_matches_zlib_check_value);
  RUN_TEST(test_refusing_sink_stops_without_end);
  RUN_TEST(test_no_frame);
  return UNITY_END();
}
