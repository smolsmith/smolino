// smolino PMU core — AXP2101 access policy (smolino docs/m1-bringup-plan.md §9)
//
// Pure C++ (no Arduino). The bus is injected (PmuBus) so the policy can be
// unit-tested on the host (`pio test -e native-test`).
//
// Approved writes (2026-11-08): A1-A4 only = REG30 bits 0,2,3,4 set 0->1.
//   A0 (REG30 bit1, TS measure) permanently excluded; A5 (REG68) read-only;
//   A6/A7 (IRQ enable/clear) excluded.
// Datasheet: X-power-AXP2101_SWcharge_V1.0.pdf (sha256 e3754322...a795),
// page numbers are PDF pages.
//
// RULE: PmuCore::write() is the only code that calls PmuBus::write().
// tools/smolino/check_pmu_writes.py enforces this before every build.
#pragma once
#include <stddef.h>
#include <stdint.h>

namespace pmu_core {

constexpr uint8_t kI2cAddress = 0x34;  // datasheet p.15 6.3 "0x68/0x69" (8-bit form)
constexpr uint8_t kChipIdExpected = 0x4A;  // XPowersLib AXP2101Constants.h:5 [weak: not in datasheet]

namespace reg {
constexpr uint8_t kStatus1   = 0x00;  // p.25
constexpr uint8_t kStatus2   = 0x01;  // p.26
constexpr uint8_t kIcType    = 0x03;  // XPowersLib AXP2101Constants.h:9 [weak]
constexpr uint8_t kAdcEnable = 0x30;  // p.32
constexpr uint8_t kVbatH     = 0x34;  // p.32
constexpr uint8_t kVbatL     = 0x35;
constexpr uint8_t kVbusH     = 0x38;  // p.33
constexpr uint8_t kVbusL     = 0x39;
constexpr uint8_t kVsysH     = 0x3A;  // p.33
constexpr uint8_t kVsysL     = 0x3B;
constexpr uint8_t kTdieH     = 0x3C;  // p.33
constexpr uint8_t kTdieL     = 0x3D;
constexpr uint8_t kTsCtrl    = 0x50;  // p.36 (read only: logged at begin)
constexpr uint8_t kBatDetect = 0x68;  // p.39-40 (read only: A5 excluded)
// LDO on/off control 0. READ ONLY (approved 2026-11-16, contract S): there is
// no write rule for it and there must never be one (rails are never switched).
// Register number and bit: XPowersLib AXP2101Constants.h
// XPOWERS_AXP2101_LDO_ONOFF_CTRL0 (0x90), XPowersAXP2101.hpp isEnableALDO1()
// = bit 0 [weak: library, not checked against the datasheet].
constexpr uint8_t kLdoOnOff0 = 0x90;
constexpr uint8_t kBatPercent= 0xA4;  // p.45
}  // namespace reg

// REG30 bits: 0 VBAT, 1 TS (never touched), 2 VBUS, 3 VSYS, 4 die temp, 5 general ADC
constexpr uint8_t kAdcEnableMask = 0x1D;
// REG90 bit 0: ALDO1 output on (the codec's analog supply A3V3 on this board).
constexpr uint8_t kLdoAldo1Bit = 0x01;

struct WriteRule {
  uint8_t reg;
  uint8_t changeMask;  // bits that may change
  bool    setOnly;     // true: bits may only go 0 -> 1
  const char* what;
};

extern const WriteRule kWriteRules[];
extern const size_t    kWriteRuleCount;
extern const uint8_t   kReadable[];
extern const size_t    kReadableCount;

enum class Verdict : uint8_t { Allow, RejectRegister, RejectBits, RejectClear };
const char* verdictName(Verdict v);

const WriteRule* findWriteRule(uint8_t reg);
bool isReadable(uint8_t reg);
// Pure policy check for changing `reg` from `current` to `next`.
Verdict checkWrite(uint8_t reg, uint8_t current, uint8_t next);

class PmuBus {
 public:
  virtual ~PmuBus() = default;
  virtual bool read(uint8_t reg, uint8_t& value) = 0;
  virtual bool write(uint8_t reg, uint8_t value) = 0;
};

using LogFn = void (*)(const char* line);

class PmuCore {
 public:
  PmuCore(PmuBus& bus, LogFn log);

  // Allowlisted single-register read.
  bool read(uint8_t reg, uint8_t& value);
  // THE write path: allowlist + bit policy, readback, before/after log.
  bool write(uint8_t reg, uint8_t next);
  // Read-modify-write that sets `bits`. Bits outside the rule's mask are
  // rejected before any bus access.
  bool setBits(uint8_t reg, uint8_t bits);

  void setWritesEnabled(bool on) { writesEnabled_ = on; }
  bool writesEnabled() const { return writesEnabled_; }

 private:
  void logf(const char* fmt, ...);
  PmuBus& bus_;
  LogFn   log_;
  bool    writesEnabled_ = true;
};

// ---- Decoding (pure)
// 13-bit (VBAT, as XPowersLib readRegisterH5L8, XPowersCommon.tpp:426) [weak]
uint16_t decodeH5L8(uint8_t hi, uint8_t lo);
// 14-bit (VBUS/VSYS/TDIE, datasheet p.33 "[13:8]" in the high register)
uint16_t decodeH6L8(uint8_t hi, uint8_t lo);
// Celsius from TDIE raw: XPowersLib formula (AXP2101Constants.h:241), not in
// the datasheet -> approximate only [weak].
float dieTempApproxC(uint16_t raw);
// REGA4 percent if battery present (REG00 bit3), else -1.
int batteryPercent(uint8_t status1, uint8_t percentReg);

struct Status {
  bool     vbusGood;        // REG00 bit5
  bool     batteryPresent;  // REG00 bit3
  uint8_t  currentDir;      // REG01 [6:5]: 0 standby, 1 charge, 2 discharge
  uint8_t  chargeState;     // REG01 [2:0]: 0 tri,1 pre,2 CC,3 CV,4 done,5 not charging
  uint16_t vbatMv;          // 0 when no battery
  uint16_t vbusMv;          // 0 when VBUS not good
  uint16_t vsysMv;
  uint16_t tdieRaw;
  int      batteryPct;      // -1 when no battery
};
const char* chargeStateName(uint8_t s);
const char* currentDirName(uint8_t d);

// Reads the status registers through PmuCore::read (allowlisted).
bool readStatus(PmuCore& core, Status& out);

}  // namespace pmu_core
