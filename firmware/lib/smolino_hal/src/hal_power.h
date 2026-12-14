// smolino HAL: power (AXP2101) via the minimal allowlist driver pmu_core.
// No XPowersLib. Writes: REG30 ADC enable bits only (A1-A4).
#pragma once
#include "pmu_core.h"

namespace hal_power {

// Requires hal_i2c::begin(). Checks the chip ID, logs REG30/50/68 originals,
// then enables the A1-A4 ADC channels. On a chip-ID mismatch or no response it
// warns and stays read-only. Returns true if the PMU answered.
bool begin();
bool present();
bool writable();
bool readStatus(pmu_core::Status& out);

// One allowlisted register read (pmu_core::isReadable), with no write at all:
// unlike begin() it does not enable the ADC channels and needs no begin().
// Requires hal_i2c::begin(). False when the register is not readable by
// policy or the PMU did not answer.
bool readRegister(uint8_t reg, uint8_t& value);

}  // namespace hal_power
