// Host unit tests for lib/smolino_pmu_core (docs/m1-bringup-plan.md §9.6-§9.7)
// Run: pio test -e native-test
#include <string.h>
#include <unity.h>

#include <string>
#include <vector>

#include "pmu_core.h"

using namespace pmu_core;

// ------------------------------------------------------------ test doubles
struct FakeBus : PmuBus {
  uint8_t regs[256] = {};
  int reads = 0, writes = 0;
  bool failRead = false, failWrite = false;
  bool corruptReadback = false;  // after a write, the register reads back wrong
  std::vector<uint8_t> writtenRegs;

  bool read(uint8_t r, uint8_t& v) override {
    reads++;
    if (failRead) return false;
    v = regs[r];
    return true;
  }
  bool write(uint8_t r, uint8_t v) override {
    writes++;
    writtenRegs.push_back(r);
    if (failWrite) return false;
    regs[r] = corruptReadback ? static_cast<uint8_t>(v ^ 0x80) : v;
    return true;
  }
};

static std::vector<std::string> g_log;
static void captureLog(const char* line) { g_log.emplace_back(line); }
static bool logHas(const char* needle) {
  for (const auto& l : g_log)
    if (l.find(needle) != std::string::npos) return true;
  return false;
}

void setUp() { g_log.clear(); }
void tearDown() {}

// REG30 power-on default: bit0 (VBAT) and bit1 (TS) = 1 -> 0x03 (datasheet p.32)
static constexpr uint8_t kReg30Por = 0x03;

// ------------------------------------------------------------ U1-U2: register allowlist
void test_U1_every_register_except_0x30_is_rejected_without_bus_write() {
  for (int r = 0; r < 256; r++) {
    if (r == reg::kAdcEnable) continue;
    FakeBus bus;
    PmuCore core(bus, captureLog);
    for (int v : {0x00, 0x01, 0xFF}) {
      TEST_ASSERT_FALSE_MESSAGE(core.write(static_cast<uint8_t>(r), static_cast<uint8_t>(v)),
                                "write outside allowlist must fail");
      TEST_ASSERT_TRUE(checkWrite(static_cast<uint8_t>(r), 0, static_cast<uint8_t>(v)) ==
                       Verdict::RejectRegister);
    }
    TEST_ASSERT_EQUAL_INT_MESSAGE(0, bus.writes, "no bus write for rejected register");
    TEST_ASSERT_EQUAL_INT_MESSAGE(0, bus.reads, "rejected before any bus access");
  }
  TEST_ASSERT_TRUE(logHas("REJECT"));
}

void test_U2_named_dangerous_registers_are_rejected() {
  struct { uint8_t r; const char* name; } danger[] = {
      {0x10, "COMMON_CONFIG/shutdown"}, {0x12, "BATFET"},        {0x18, "charger enable"},
      {0x22, "PWROFF_EN"},              {0x27, "PWRON/OFF time"}, {0x41, "IRQ enable 2"},
      {0x48, "IRQ status 1"},           {0x50, "TS pin control"}, {0x61, "precharge current"},
      {0x62, "charge current"},         {0x63, "term current"},   {0x64, "charge voltage"},
      {0x68, "battery detect (A5)"},    {0x80, "DC on/off"},      {0x82, "DC1 voltage"},
      {0x90, "LDO on/off"},             {0x92, "ALDO1 voltage"},  {0x9A, "DLDO2 voltage"},
  };
  for (const auto& d : danger) {
    FakeBus bus;
    PmuCore core(bus, captureLog);
    TEST_ASSERT_FALSE_MESSAGE(core.write(d.r, 0x00), d.name);
    TEST_ASSERT_FALSE_MESSAGE(core.write(d.r, 0xFF), d.name);
    TEST_ASSERT_EQUAL_INT_MESSAGE(0, bus.writes, d.name);
  }
}

// ------------------------------------------------------------ U3-U8: REG30 bit policy
void test_U3_allowed_adc_bits_can_be_set() {
  for (uint8_t bit : {0, 2, 3, 4}) {
    FakeBus bus;
    bus.regs[reg::kAdcEnable] = 0x02;  // TS on, the bit under test off
    PmuCore core(bus, captureLog);
    const uint8_t next = static_cast<uint8_t>(0x02 | (1u << bit));
    TEST_ASSERT_TRUE(core.write(reg::kAdcEnable, next));
    TEST_ASSERT_EQUAL_INT(1, bus.writes);
    TEST_ASSERT_EQUAL_HEX8(next, bus.regs[reg::kAdcEnable]);
  }
  FakeBus bus;
  bus.regs[reg::kAdcEnable] = kReg30Por;
  PmuCore core(bus, captureLog);
  TEST_ASSERT_TRUE(core.write(reg::kAdcEnable, 0x1F));
  TEST_ASSERT_EQUAL_HEX8(0x1F, bus.regs[reg::kAdcEnable]);
}

void test_U4_ts_bit_cannot_be_cleared() {
  FakeBus bus;
  bus.regs[reg::kAdcEnable] = kReg30Por;
  PmuCore core(bus, captureLog);
  TEST_ASSERT_TRUE(checkWrite(reg::kAdcEnable, 0x03, 0x01) == Verdict::RejectBits);
  TEST_ASSERT_FALSE(core.write(reg::kAdcEnable, 0x01));
  TEST_ASSERT_EQUAL_INT(0, bus.writes);
  TEST_ASSERT_EQUAL_HEX8(kReg30Por, bus.regs[reg::kAdcEnable]);
}

void test_U5_ts_bit_cannot_be_set() {
  FakeBus bus;
  bus.regs[reg::kAdcEnable] = 0x01;
  PmuCore core(bus, captureLog);
  TEST_ASSERT_TRUE(checkWrite(reg::kAdcEnable, 0x01, 0x03) == Verdict::RejectBits);
  TEST_ASSERT_FALSE(core.write(reg::kAdcEnable, 0x03));
  TEST_ASSERT_EQUAL_INT(0, bus.writes);
}

void test_U6_bits_5_to_7_cannot_change() {
  for (uint8_t bit : {5, 6, 7}) {
    FakeBus bus;
    bus.regs[reg::kAdcEnable] = kReg30Por;
    PmuCore core(bus, captureLog);
    const uint8_t next = static_cast<uint8_t>(kReg30Por | (1u << bit));
    TEST_ASSERT_TRUE(checkWrite(reg::kAdcEnable, kReg30Por, next) == Verdict::RejectBits);
    TEST_ASSERT_FALSE(core.write(reg::kAdcEnable, next));
    TEST_ASSERT_EQUAL_INT(0, bus.writes);
  }
}

void test_U7_allowed_bit_cannot_be_cleared() {
  FakeBus bus;
  bus.regs[reg::kAdcEnable] = 0x1F;
  PmuCore core(bus, captureLog);
  TEST_ASSERT_TRUE(checkWrite(reg::kAdcEnable, 0x1F, 0x1B) == Verdict::RejectClear);
  TEST_ASSERT_FALSE(core.write(reg::kAdcEnable, 0x1B));  // bit2 1 -> 0
  TEST_ASSERT_EQUAL_INT(0, bus.writes);
  TEST_ASSERT_TRUE(logHas("set-only"));
}

void test_U8_mixed_allowed_and_ts_change_is_rejected_whole() {
  FakeBus bus;
  bus.regs[reg::kAdcEnable] = kReg30Por;  // 0x03
  PmuCore core(bus, captureLog);
  // sets bit2..4 (allowed) and clears bit1 (TS, forbidden)
  TEST_ASSERT_FALSE(core.write(reg::kAdcEnable, 0x1D));
  TEST_ASSERT_EQUAL_INT(0, bus.writes);
  TEST_ASSERT_EQUAL_HEX8(kReg30Por, bus.regs[reg::kAdcEnable]);
}

// ------------------------------------------------------------ U9-U11: write mechanics
void test_U9_unchanged_value_skips_bus_write() {
  FakeBus bus;
  bus.regs[reg::kAdcEnable] = 0x1F;
  PmuCore core(bus, captureLog);
  TEST_ASSERT_TRUE(core.write(reg::kAdcEnable, 0x1F));
  TEST_ASSERT_EQUAL_INT(0, bus.writes);
  TEST_ASSERT_TRUE(logHas("unchanged"));
}

void test_U10_read_failure_prevents_write() {
  FakeBus bus;
  bus.failRead = true;
  PmuCore core(bus, captureLog);
  TEST_ASSERT_FALSE(core.write(reg::kAdcEnable, 0x1F));
  TEST_ASSERT_EQUAL_INT(0, bus.writes);
}

void test_U11_readback_mismatch_reports_failure() {
  FakeBus bus;
  bus.regs[reg::kAdcEnable] = kReg30Por;
  bus.corruptReadback = true;
  PmuCore core(bus, captureLog);
  TEST_ASSERT_FALSE(core.write(reg::kAdcEnable, 0x1F));
  TEST_ASSERT_EQUAL_INT(1, bus.writes);
  TEST_ASSERT_TRUE(logHas("MISMATCH"));
}

// ------------------------------------------------------------ U12-U13: setBits
void test_U12_setBits_from_por_gives_0x1F_and_keeps_ts() {
  FakeBus bus;
  bus.regs[reg::kAdcEnable] = kReg30Por;
  PmuCore core(bus, captureLog);
  TEST_ASSERT_TRUE(core.setBits(reg::kAdcEnable, kAdcEnableMask));
  TEST_ASSERT_EQUAL_HEX8(0x1F, bus.regs[reg::kAdcEnable]);
  TEST_ASSERT_TRUE(bus.regs[reg::kAdcEnable] & 0x02);  // TS untouched
  TEST_ASSERT_TRUE(logHas("reg=0x30 0x03 -> 0x1F (readback 0x1F) OK"));
}

void test_U13_setBits_ts_bit_is_rejected() {
  FakeBus bus;
  bus.regs[reg::kAdcEnable] = 0x01;
  PmuCore core(bus, captureLog);
  TEST_ASSERT_FALSE(core.setBits(reg::kAdcEnable, 0x02));
  TEST_ASSERT_EQUAL_INT(0, bus.writes);
  TEST_ASSERT_EQUAL_HEX8(0x01, bus.regs[reg::kAdcEnable]);
}

// ------------------------------------------------------------ U15: REG90 is read-only
// Contract S (2026-11-16): the board reads REG90 to learn whether ALDO1 (the
// codec's analog supply) is on. Pass: it can be read. Forbidden: any write
// to it reaches the bus, whatever the value and whichever call is used; any
// write rule exists for it or for another rail register.
void test_U15_ldo_onoff_is_readable_never_writable() {
  TEST_ASSERT_EQUAL_HEX8(0x90, reg::kLdoOnOff0);
  TEST_ASSERT_EQUAL_HEX8(0x01, kLdoAldo1Bit);
  TEST_ASSERT_TRUE(isReadable(reg::kLdoOnOff0));
  TEST_ASSERT_NULL(findWriteRule(reg::kLdoOnOff0));
  TEST_ASSERT_EQUAL_UINT(1, kWriteRuleCount);
  TEST_ASSERT_EQUAL_HEX8(reg::kAdcEnable, kWriteRules[0].reg);
  TEST_ASSERT_EQUAL_HEX8(0x1D, kWriteRules[0].changeMask);
  for (int r = 0x80; r <= 0x9A; r++) TEST_ASSERT_NULL(findWriteRule(static_cast<uint8_t>(r)));

  FakeBus bus;
  bus.regs[reg::kLdoOnOff0] = 0x00;                 // ALDO1 off
  PmuCore core(bus, captureLog);
  uint8_t v = 0xEE;
  TEST_ASSERT_TRUE(core.read(reg::kLdoOnOff0, v));
  TEST_ASSERT_EQUAL_HEX8(0x00, v);
  for (int next = 0; next < 256; next++) {
    TEST_ASSERT_FALSE(core.write(reg::kLdoOnOff0, static_cast<uint8_t>(next)));
    TEST_ASSERT_EQUAL(Verdict::RejectRegister, checkWrite(reg::kLdoOnOff0, 0x00, static_cast<uint8_t>(next)));
  }
  TEST_ASSERT_FALSE(core.setBits(reg::kLdoOnOff0, kLdoAldo1Bit));
  TEST_ASSERT_EQUAL_INT(0, bus.writes);
  TEST_ASSERT_EQUAL_HEX8(0x00, bus.regs[reg::kLdoOnOff0]);
}

// ------------------------------------------------------------ U14: read allowlist
void test_U14_read_allowlist() {
  const uint8_t ok[] = {0x00, 0x01, 0x03, 0x30, 0x34, 0x35, 0x38, 0x39,
                        0x3A, 0x3B, 0x3C, 0x3D, 0x50, 0x68, 0xA4,
                        0x90};   // LDO on/off, read only (contract S, 2026-11-16)
  for (uint8_t r : ok) TEST_ASSERT_TRUE_MESSAGE(isReadable(r), "should be readable");
  const uint8_t no[] = {0x10, 0x18, 0x41, 0x48, 0x49, 0x4A, 0x64, 0x80, 0x91, 0x92, 0xFF};
  TEST_ASSERT_EQUAL_UINT(16, kReadableCount);   // a new readable register must be added here on purpose
  for (uint8_t r : no) TEST_ASSERT_FALSE_MESSAGE(isReadable(r), "should not be readable");
  FakeBus bus;
  PmuCore core(bus, captureLog);
  uint8_t v;
  TEST_ASSERT_FALSE(core.read(0x41, v));
  TEST_ASSERT_EQUAL_INT(0, bus.reads);
}

// ------------------------------------------------------------ U15-U17: decoding
void test_U15_vbat_h5l8_decode_and_mask() {
  TEST_ASSERT_EQUAL_UINT16(4200, decodeH5L8(0x10, 0x68));
  TEST_ASSERT_EQUAL_UINT16(4200, decodeH5L8(0xF0, 0x68));  // bits 7:5 ignored
}

void test_U16_h6l8_decode_and_mask() {
  TEST_ASSERT_EQUAL_UINT16(0x0512, decodeH6L8(0x05, 0x12));
  TEST_ASSERT_EQUAL_UINT16(0x0512, decodeH6L8(0xC5, 0x12));  // bits 7:6 ignored
  TEST_ASSERT_EQUAL_UINT16(5000, decodeH6L8(0x13, 0x88));
}

void test_U17_battery_percent_minus_one_when_absent() {
  TEST_ASSERT_EQUAL_INT(-1, batteryPercent(0x00, 85));
  TEST_ASSERT_EQUAL_INT(85, batteryPercent(0x08, 85));
  FakeBus bus;
  bus.regs[reg::kStatus1] = 0x20;  // VBUS good, no battery
  bus.regs[reg::kBatPercent] = 77;
  bus.regs[reg::kVbusH] = 0x13;
  bus.regs[reg::kVbusL] = 0x88;
  PmuCore core(bus, captureLog);
  Status st{};
  TEST_ASSERT_TRUE(readStatus(core, st));
  TEST_ASSERT_EQUAL_INT(-1, st.batteryPct);
  TEST_ASSERT_EQUAL_UINT16(0, st.vbatMv);
  TEST_ASSERT_EQUAL_UINT16(5000, st.vbusMv);
  TEST_ASSERT_EQUAL_INT(0, bus.writes);  // status read never writes
}

// ------------------------------------------------------------ U18-U19: added at approval (§9.7)
void test_U18_read_only_mode_blocks_all_writes() {
  FakeBus bus;
  bus.regs[reg::kAdcEnable] = kReg30Por;
  PmuCore core(bus, captureLog);
  core.setWritesEnabled(false);  // chip-ID mismatch path in hal_power::begin()
  TEST_ASSERT_FALSE(core.write(reg::kAdcEnable, 0x1F));
  TEST_ASSERT_FALSE(core.setBits(reg::kAdcEnable, kAdcEnableMask));
  TEST_ASSERT_EQUAL_INT(0, bus.writes);
  TEST_ASSERT_TRUE(logHas("read-only"));
  uint8_t v;
  TEST_ASSERT_TRUE(core.read(reg::kStatus1, v));  // reads still work
}

void test_U19_setBits_outside_mask_has_no_bus_access() {
  FakeBus bus;
  PmuCore core(bus, captureLog);
  TEST_ASSERT_FALSE(core.setBits(reg::kAdcEnable, 0x20));  // bit5 general ADC
  TEST_ASSERT_FALSE(core.setBits(reg::kAdcEnable, 0x02));  // bit1 TS
  TEST_ASSERT_FALSE(core.setBits(0x41, 0x0C));              // A6 (excluded)
  TEST_ASSERT_EQUAL_INT(0, bus.reads);
  TEST_ASSERT_EQUAL_INT(0, bus.writes);
}

int main(int, char**) {
  UNITY_BEGIN();
  RUN_TEST(test_U1_every_register_except_0x30_is_rejected_without_bus_write);
  RUN_TEST(test_U2_named_dangerous_registers_are_rejected);
  RUN_TEST(test_U3_allowed_adc_bits_can_be_set);
  RUN_TEST(test_U4_ts_bit_cannot_be_cleared);
  RUN_TEST(test_U5_ts_bit_cannot_be_set);
  RUN_TEST(test_U6_bits_5_to_7_cannot_change);
  RUN_TEST(test_U7_allowed_bit_cannot_be_cleared);
  RUN_TEST(test_U8_mixed_allowed_and_ts_change_is_rejected_whole);
  RUN_TEST(test_U9_unchanged_value_skips_bus_write);
  RUN_TEST(test_U10_read_failure_prevents_write);
  RUN_TEST(test_U11_readback_mismatch_reports_failure);
  RUN_TEST(test_U12_setBits_from_por_gives_0x1F_and_keeps_ts);
  RUN_TEST(test_U13_setBits_ts_bit_is_rejected);
  RUN_TEST(test_U14_read_allowlist);
  RUN_TEST(test_U15_ldo_onoff_is_readable_never_writable);
  RUN_TEST(test_U15_vbat_h5l8_decode_and_mask);
  RUN_TEST(test_U16_h6l8_decode_and_mask);
  RUN_TEST(test_U17_battery_percent_minus_one_when_absent);
  RUN_TEST(test_U18_read_only_mode_blocks_all_writes);
  RUN_TEST(test_U19_setBits_outside_mask_has_no_bus_access);
  return UNITY_END();
}
