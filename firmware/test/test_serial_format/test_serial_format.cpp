// Contract L T4 (host): lib/smolino_hal/src/hal_serial_idf.cpp, the ESP-IDF USB serial,
// sends the bytes the Arduino calls it replaces sent, and never waits on the port.
// The USB-Serial/JTAG driver, FreeRTOS and esp_timer are fakes in this folder.
//   S1  println = text + "\r\n"; print = text; printf = the format's bytes only (no added
//       line end), float formats as the status lines use them ("%+.2f", "%.1f")
//   S2  printf longer than the 128-byte local buffer arrives whole
//   S3  begin(): TX ring 4096, RX ring as asked (2048 for the status app); the driver is
//       installed once; writes pass timeout 0 and output that does not fit is dropped,
//       not waited for
//   S4  begin() waits for a host at most waitHostMs, and not at all when one is there
//   S5  available()/read() hand out the received bytes in order, -1 when none, also
//       across more than one 256-byte block
//   S6-S9 the second link (contract BL0, docs/decisions/0009): see each test
//   S10 which link a line came from (contract BL1)
//   S11 a link line has kLinkLineMaxMs to end, then USB goes on (contract BL1)
// Forbidden: a write that waits (ticks != 0); a lost or reordered RX byte; bytes of two
// links inside one line; a link (or USB host) that went away holding the other one back.
#include <unity.h>

#include <string>

#include "driver/usb_serial_jtag.h"
#include "../../lib/smolino_hal/src/hal_serial_idf.cpp"

void setUp() {
  fake_usj::sent().clear();
  fake_usj::rx().clear();
  fake_usj::connected() = true;
}
void tearDown() {}

namespace {

void test_S3_begin_rings_and_drop() {
  // First test: begin() installs the driver once per program (as on the board).
  hal_serial::begin(2048, 3000);
  TEST_ASSERT_EQUAL_UINT(4096, fake_usj::txCapacity());
  TEST_ASSERT_EQUAL_UINT(2048, fake_usj::rxCapacity());
  std::string big(5000, 'x');
  hal_serial::write(big.data(), big.size());
  TEST_ASSERT_EQUAL_UINT(4096, fake_usj::sent().size());   // the rest is dropped
  TEST_ASSERT_EQUAL_UINT32(0, fake_usj::lastWait());
  hal_serial::write("more", 4);                             // ring full: returns, drops
  TEST_ASSERT_EQUAL_UINT(4096, fake_usj::sent().size());
  TEST_ASSERT_EQUAL_UINT32(0, fake_usj::lastWait());
}

void test_S1_line_ends_and_formats() {
  hal_serial::println("[m3] rot 1 (auto)");
  hal_serial::print("abc");
  hal_serial::printf("[imu] ax=%+.2f ay=%+.2f g\n", 0.98, -0.04);
  hal_serial::printf("%u%%", 70u);
  hal_serial::printf("%.1f ms", 1071.0);
  TEST_ASSERT_EQUAL_STRING("[m3] rot 1 (auto)\r\nabc[imu] ax=+0.98 ay=-0.04 g\n70%1071.0 ms",
                           fake_usj::sent().c_str());
}

void test_S2_long_printf() {
  std::string longText(300, 'q');
  hal_serial::printf("<%s>", longText.c_str());
  TEST_ASSERT_EQUAL_UINT(302, fake_usj::sent().size());
  TEST_ASSERT_EQUAL_STRING(("<" + longText + ">").c_str(), fake_usj::sent().c_str());
}

void test_S4_wait_for_host() {
  fake_usj::connected() = false;
  const int64_t t0 = fake_clock::us();
  hal_serial::begin(0, 3000);
  const int64_t waited = fake_clock::us() - t0;
  TEST_ASSERT_TRUE(waited >= 3000 * 1000 && waited <= 3010 * 1000);
  fake_usj::connected() = true;
  const int64_t t1 = fake_clock::us();
  hal_serial::begin(0, 3000);
  TEST_ASSERT_EQUAL_INT64(t1, fake_clock::us());
}

void test_S5_rx_order() {
  TEST_ASSERT_EQUAL_INT(0, hal_serial::available());
  TEST_ASSERT_EQUAL_INT(-1, hal_serial::read());
  for (int i = 0; i < 600; i++) fake_usj::rx().push_back(static_cast<uint8_t>(i * 7));
  int got = 0;
  while (hal_serial::available() > 0) {
    const int c = hal_serial::read();
    TEST_ASSERT_EQUAL_INT(static_cast<uint8_t>(got * 7), c);
    got++;
  }
  TEST_ASSERT_EQUAL_INT(600, got);
  TEST_ASSERT_EQUAL_INT(-1, hal_serial::read());
}

// A fake second link (contract BL0, hal_serial.h setSecondLink).
namespace fake_link {
std::deque<uint8_t> rx;
bool down = false;
std::string sent;
int available() { return down ? -1 : static_cast<int>(rx.size()); }
int read() {
  if (down || rx.empty()) return -1;
  const int c = rx.front();
  rx.pop_front();
  return c;
}
void write(const char* s, size_t n) { sent.append(s, n); }
const hal_serial::Link kLink = {available, read, write};
void reset() { rx.clear(); down = false; sent.clear(); }
void push(const char* s) { while (*s) rx.push_back(static_cast<uint8_t>(*s++)); }
}  // namespace fake_link

void pushUsb(const char* s) { while (*s) fake_usj::rx().push_back(static_cast<uint8_t>(*s++)); }

// Reads what is available now, as status_cmds.cpp pollSerial does; '|' marks a dropped line.
std::string drain() {
  std::string out;
  while (hal_serial::available() > 0) {
    const int c = hal_serial::read();
    if (hal_serial::takeLineDropped()) out += '|';
    if (c < 0) break;
    out += static_cast<char>(c);
  }
  if (hal_serial::takeLineDropped()) out += '|';
  return out;
}

// S6 without a second link nothing changes: USB only, takeLineDropped() never true, even
//    when the host goes away in the middle of a line.
void test_S6_no_link_unchanged() {
  hal_serial::setSecondLink(nullptr);
  pushUsb("ab");
  TEST_ASSERT_EQUAL_STRING("ab", drain().c_str());
  fake_usj::connected() = false;
  pushUsb("c\n");
  TEST_ASSERT_EQUAL_STRING("c\n", drain().c_str());
  TEST_ASSERT_FALSE(hal_serial::takeLineDropped());
}

// S7 both links: lines never mix; USB first when both have a new line; the source changes
//    only after '\n'; output goes to both.
void test_S7_lines_do_not_mix() {
  fake_link::reset();
  hal_serial::setSecondLink(&fake_link::kLink);
  pushUsb("u1\nu2\n");
  fake_link::push("b1\n");
  TEST_ASSERT_EQUAL_STRING("u1\nu2\nb1\n", drain().c_str());
  fake_link::push("b2-");       // a link line has started
  TEST_ASSERT_EQUAL_STRING("b2-", drain().c_str());
  pushUsb("u3\n");              // USB waits until the link's line ends
  TEST_ASSERT_EQUAL_STRING("", drain().c_str());
  fake_link::push("end\n");
  TEST_ASSERT_EQUAL_STRING("end\nu3\n", drain().c_str());
  hal_serial::print("hi");
  TEST_ASSERT_EQUAL_STRING("hi", fake_link::sent.c_str());
  hal_serial::setSecondLink(nullptr);
}

// S8 the link goes down in the middle of its line: that line is given up once, USB goes on.
void test_S8_link_down_mid_line() {
  fake_link::reset();
  hal_serial::setSecondLink(&fake_link::kLink);
  fake_link::push("half");
  TEST_ASSERT_EQUAL_STRING("half", drain().c_str());
  fake_link::down = true;
  pushUsb("u\n");
  TEST_ASSERT_EQUAL_STRING("|u\n", drain().c_str());
  TEST_ASSERT_FALSE(hal_serial::takeLineDropped());
  hal_serial::setSecondLink(nullptr);
}

// S9 the USB host goes away in the middle of a line while a link is registered: the USB line
//    and its queued bytes are given up and the link is read; with the host there USB keeps it.
void test_S9_usb_gone_mid_line() {
  fake_link::reset();
  hal_serial::setSecondLink(&fake_link::kLink);
  pushUsb("usb-half");
  TEST_ASSERT_EQUAL_STRING("usb-half", drain().c_str());
  fake_link::push("b\n");
  TEST_ASSERT_EQUAL_STRING("", drain().c_str());   // host still there: USB holds the line
  fake_usj::connected() = false;
  pushUsb("stale");                                  // queued for the given-up line
  TEST_ASSERT_EQUAL_STRING("|b\n", drain().c_str());
  TEST_ASSERT_TRUE(fake_usj::rx().empty());
  fake_usj::connected() = true;
  pushUsb("u\n");
  TEST_ASSERT_EQUAL_STRING("u\n", drain().c_str());
  hal_serial::setSecondLink(nullptr);
}

// S10 (contract BL1) lastReadFromLink(): after the byte that ends a line it names the line's
//     link; a line given up because its link went away does not leave it set for USB.
void test_S10_line_source() {
  fake_link::reset();
  hal_serial::setSecondLink(&fake_link::kLink);
  auto lineEnds = [&]() {   // reads to the next '\n'; returns its source
    for (;;) {
      if (hal_serial::available() <= 0) return -1;
      const int c = hal_serial::read();
      hal_serial::takeLineDropped();
      if (c == '\n') return hal_serial::lastReadFromLink() ? 1 : 0;
    }
  };
  pushUsb("u1\n");
  fake_link::push("b1\n");
  TEST_ASSERT_EQUAL_INT(0, lineEnds());
  TEST_ASSERT_EQUAL_INT(1, lineEnds());
  pushUsb("u2\n");
  TEST_ASSERT_EQUAL_INT(0, lineEnds());
  fake_link::push("half");
  TEST_ASSERT_EQUAL_INT(-1, lineEnds());
  fake_link::down = true;          // its half line is given up
  pushUsb("u3\n");
  TEST_ASSERT_EQUAL_INT(0, lineEnds());
  fake_link::down = false;
  fake_link::rx.clear();
  fake_link::push("b2\r\n");       // '\r' ends the line for the line reader too
  TEST_ASSERT_EQUAL_INT(1, lineEnds());
  hal_serial::setSecondLink(nullptr);
  pushUsb("u4\n");
  TEST_ASSERT_EQUAL_INT(0, lineEnds());
}

// S11 (contract BL1) a link line not ended within kLinkLineMaxMs of its first byte is given
//     up, whether the peer stopped or keeps sending a byte now and then; USB then goes first.
void test_S11_link_line_limit() {
  fake_link::reset();
  hal_serial::setSecondLink(&fake_link::kLink);
  fake_link::push("half");
  TEST_ASSERT_EQUAL_STRING("half", drain().c_str());
  pushUsb("u\n");
  fake_clock::us() += static_cast<int64_t>(hal_serial::kLinkLineMaxMs - 1) * 1000;
  TEST_ASSERT_EQUAL_STRING("", drain().c_str());     // still the link's line
  fake_clock::us() += 1000;
  TEST_ASSERT_EQUAL_STRING("|u\n", drain().c_str());  // given up, USB goes on
  // A drip: a byte every second never ends its line; it is cut at the limit and USB is read.
  fake_link::push("d");
  TEST_ASSERT_EQUAL_STRING("d", drain().c_str());
  pushUsb("v\n");
  for (int i = 0; i < 2; i++) {
    fake_clock::us() += 1000 * 1000;
    fake_link::push("d");
    TEST_ASSERT_EQUAL_STRING("d", drain().c_str());
  }
  fake_clock::us() += 1000 * 1000;                   // 3 s since the line's first byte
  fake_link::push("d");
  TEST_ASSERT_EQUAL_STRING("|v\nd", drain().c_str());   // USB first, then a new link line
  // A line that ends in time is whole, and the next one has its own time.
  fake_link::push("\n");
  TEST_ASSERT_EQUAL_STRING("\n", drain().c_str());
  fake_link::push("ok");
  fake_clock::us() += static_cast<int64_t>(hal_serial::kLinkLineMaxMs - 1) * 1000;
  fake_link::push("\n");
  TEST_ASSERT_EQUAL_STRING("ok\n", drain().c_str());
  hal_serial::setSecondLink(nullptr);
}

}  // namespace

int main(int, char**) {
  UNITY_BEGIN();
  RUN_TEST(test_S3_begin_rings_and_drop);
  RUN_TEST(test_S1_line_ends_and_formats);
  RUN_TEST(test_S2_long_printf);
  RUN_TEST(test_S4_wait_for_host);
  RUN_TEST(test_S5_rx_order);
  RUN_TEST(test_S6_no_link_unchanged);
  RUN_TEST(test_S7_lines_do_not_mix);
  RUN_TEST(test_S8_link_down_mid_line);
  RUN_TEST(test_S9_usb_gone_mid_line);
  RUN_TEST(test_S10_line_source);
  RUN_TEST(test_S11_link_line_limit);
  return UNITY_END();
}
