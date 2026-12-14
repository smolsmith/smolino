#include "pmu_core.h"

#include <stdarg.h>
#include <stdio.h>

namespace pmu_core {

// ---- Allowlists (docs/m1-bringup-plan.md §9.2)
const WriteRule kWriteRules[] = {
    {reg::kAdcEnable, kAdcEnableMask, true, "ADC enable VBAT/VBUS/VSYS/TDIE (A1-A4)"},
};
const size_t kWriteRuleCount = sizeof(kWriteRules) / sizeof(kWriteRules[0]);

const uint8_t kReadable[] = {
    reg::kStatus1, reg::kStatus2, reg::kIcType,  reg::kAdcEnable,
    reg::kVbatH,   reg::kVbatL,   reg::kVbusH,   reg::kVbusL,
    reg::kVsysH,   reg::kVsysL,   reg::kTdieH,   reg::kTdieL,
    reg::kTsCtrl,  reg::kBatDetect, reg::kBatPercent,
    reg::kLdoOnOff0,   // read only: is ALDO1 on? (contract S, 2026-11-16)
};
const size_t kReadableCount = sizeof(kReadable) / sizeof(kReadable[0]);

const char* verdictName(Verdict v) {
  switch (v) {
    case Verdict::Allow: return "allow";
    case Verdict::RejectRegister: return "register not in allowlist";
    case Verdict::RejectBits: return "bits outside allowed mask";
    case Verdict::RejectClear: return "clearing an allowed bit (set-only)";
  }
  return "?";
}

const WriteRule* findWriteRule(uint8_t r) {
  for (size_t i = 0; i < kWriteRuleCount; i++)
    if (kWriteRules[i].reg == r) return &kWriteRules[i];
  return nullptr;
}

bool isReadable(uint8_t r) {
  for (size_t i = 0; i < kReadableCount; i++)
    if (kReadable[i] == r) return true;
  return false;
}

Verdict checkWrite(uint8_t r, uint8_t current, uint8_t next) {
  const WriteRule* rule = findWriteRule(r);
  if (!rule) return Verdict::RejectRegister;
  const uint8_t changed = current ^ next;
  if (changed & static_cast<uint8_t>(~rule->changeMask)) return Verdict::RejectBits;
  if (rule->setOnly && (current & static_cast<uint8_t>(~next) & rule->changeMask))
    return Verdict::RejectClear;
  return Verdict::Allow;
}

// ---- PmuCore
PmuCore::PmuCore(PmuBus& bus, LogFn log) : bus_(bus), log_(log) {}

void PmuCore::logf(const char* fmt, ...) {
  if (!log_) return;
  char line[128];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(line, sizeof(line), fmt, ap);
  va_end(ap);
  log_(line);
}

bool PmuCore::read(uint8_t r, uint8_t& value) {
  if (!isReadable(r)) {
    logf("[pmu-r] REJECT reg=0x%02X (not in read allowlist)", r);
    return false;
  }
  return bus_.read(r, value);
}

bool PmuCore::write(uint8_t r, uint8_t next) {
  if (!writesEnabled_) {
    logf("[pmu-w] REJECT reg=0x%02X next=0x%02X (writes disabled: read-only mode)", r, next);
    return false;
  }
  if (!findWriteRule(r)) {
    logf("[pmu-w] REJECT reg=0x%02X next=0x%02X (%s)", r, next,
         verdictName(Verdict::RejectRegister));
    return false;
  }
  uint8_t current = 0;
  if (!bus_.read(r, current)) {
    logf("[pmu-w] REJECT reg=0x%02X (read before write failed)", r);
    return false;
  }
  const Verdict v = checkWrite(r, current, next);
  if (v != Verdict::Allow) {
    logf("[pmu-w] REJECT reg=0x%02X 0x%02X -> 0x%02X (%s)", r, current, next, verdictName(v));
    return false;
  }
  if (next == current) {
    logf("[pmu-w] reg=0x%02X 0x%02X unchanged (no write)", r, current);
    return true;
  }
  if (!bus_.write(r, next)) {  // the only PmuBus::write call (check_pmu_writes.py S1)
    logf("[pmu-w] FAIL reg=0x%02X 0x%02X -> 0x%02X (bus write error)", r, current, next);
    return false;
  }
  uint8_t readback = 0;
  const bool rbOk = bus_.read(r, readback);
  const bool match = rbOk && readback == next;
  logf("[pmu-w] reg=0x%02X 0x%02X -> 0x%02X (readback %s0x%02X) %s", r, current, next,
       rbOk ? "" : "FAILED ", readback, match ? "OK" : "MISMATCH");
  return match;
}

bool PmuCore::setBits(uint8_t r, uint8_t bits) {
  const WriteRule* rule = findWriteRule(r);
  if (!rule) {
    logf("[pmu-w] REJECT setBits reg=0x%02X bits=0x%02X (%s)", r, bits,
         verdictName(Verdict::RejectRegister));
    return false;
  }
  if (bits & static_cast<uint8_t>(~rule->changeMask)) {
    logf("[pmu-w] REJECT setBits reg=0x%02X bits=0x%02X (%s, mask 0x%02X)", r, bits,
         verdictName(Verdict::RejectBits), rule->changeMask);
    return false;
  }
  uint8_t current = 0;
  if (!read(r, current)) {
    logf("[pmu-w] REJECT setBits reg=0x%02X (read failed)", r);
    return false;
  }
  return write(r, static_cast<uint8_t>(current | bits));
}

// ---- Decoding
uint16_t decodeH5L8(uint8_t hi, uint8_t lo) {
  return static_cast<uint16_t>(((hi & 0x1F) << 8) | lo);
}
uint16_t decodeH6L8(uint8_t hi, uint8_t lo) {
  return static_cast<uint16_t>(((hi & 0x3F) << 8) | lo);
}
float dieTempApproxC(uint16_t raw) { return 22.0f + (7274 - static_cast<int>(raw)) / 20.0f; }
int batteryPercent(uint8_t status1, uint8_t percentReg) {
  return (status1 & 0x08) ? static_cast<int>(percentReg) : -1;
}

const char* chargeStateName(uint8_t s) {
  static const char* kNames[] = {"tri", "pre", "CC", "CV", "done", "not-chg"};
  return s < 6 ? kNames[s] : "rsv";
}
const char* currentDirName(uint8_t d) {
  static const char* kNames[] = {"standby", "charge", "discharge", "rsv"};
  return kNames[d & 0x03];
}

bool readStatus(PmuCore& core, Status& o) {
  uint8_t s1, s2, h, l, pct;
  if (!core.read(reg::kStatus1, s1) || !core.read(reg::kStatus2, s2)) return false;
  o.vbusGood = s1 & 0x20;
  o.batteryPresent = s1 & 0x08;
  o.currentDir = (s2 >> 5) & 0x03;
  o.chargeState = s2 & 0x07;
  // High register first, then low (datasheet p.23 note on 14-bit reads).
  if (!core.read(reg::kVbatH, h) || !core.read(reg::kVbatL, l)) return false;
  o.vbatMv = o.batteryPresent ? decodeH5L8(h, l) : 0;
  if (!core.read(reg::kVbusH, h) || !core.read(reg::kVbusL, l)) return false;
  o.vbusMv = o.vbusGood ? decodeH6L8(h, l) : 0;
  if (!core.read(reg::kVsysH, h) || !core.read(reg::kVsysL, l)) return false;
  o.vsysMv = decodeH6L8(h, l);
  if (!core.read(reg::kTdieH, h) || !core.read(reg::kTdieL, l)) return false;
  o.tdieRaw = decodeH6L8(h, l);
  if (!core.read(reg::kBatPercent, pct)) return false;
  o.batteryPct = batteryPercent(s1, pct);
  return true;
}

}  // namespace pmu_core
