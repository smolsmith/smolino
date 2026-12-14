// smolino board constants — Waveshare ESP32-S3-Touch-AMOLED-2.16
//
// Every value carries its evidence. Abbreviations:
//   PC  = waveshareteam/ESP32-S3-Touch-AMOLED-2.16 @ 225a62b,
//         examples/arduino/libraries/Mylibrary/pin_config.h
//   SCH = ESP32-S3-Touch-AMOLED-2.16-Schematic.pdf (docs.waveshare.com
//         "Resources-And-Documents", sha256 c765ebbb...2817), GPIO table and
//         KEYS block. See smolino docs/m1-bringup-plan.md §7.
#pragma once
#include <stdint.h>

namespace smolino_board {

// ---- Display (CO5300, QSPI)  PC:5-13, SCH GPIO table
constexpr int8_t  kLcdSdio0 = 4;
constexpr int8_t  kLcdSdio1 = 5;
constexpr int8_t  kLcdSdio2 = 6;
constexpr int8_t  kLcdSdio3 = 7;
constexpr int8_t  kLcdSclk  = 38;
constexpr int8_t  kLcdReset = 39;
constexpr int8_t  kLcdCs    = 12;
constexpr int16_t kLcdWidth  = 480;
constexpr int16_t kLcdHeight = 480;
// MADCTL written after begin(): all five Waveshare Arduino examples
// (01:26, 02:33, 03:124, 04:73, 05:154). docs/decisions/0002-render-path.md
constexpr uint8_t kLcdMadctl = 0xA0;

// ---- I2C  PC:16-17, SCH GPIO table (GPIO14 SCL / GPIO15 SDA)
constexpr int8_t kI2cSda = 15;
constexpr int8_t kI2cScl = 14;

// ---- Touch (CST9220)  PC:18-19, SCH GPIO table (GPIO11 TP_INT, GPIO40 TP_RESET)
constexpr int8_t kTouchInt = 11;
constexpr int8_t kTouchRst = 40;

// ---- IMU (QMI8658)  SensorLib REG/QMI8658Constants.h:35 QMI8658_L_SLAVE_ADDRESS, SCH '0X6B',
//  answered the M1 scan (docs/m1-results.md:297). INT1/INT2 (17/21, docs/m1-bringup-plan.md:242)
//  are not used (contract O).
constexpr uint8_t kImuAddr = 0x6B;

// ---- Buttons  SCH KEYS block
//  Key2: GPIO0, R9 10K pull-up to 3V3, button to GND      -> active low
//  Key3: GPIO18, R18 10K pull-up to 3V3, button to GND    -> active low
//  Key1: AXP2101 PWRON, button to GND via RP6 510R. PWRON also drives the
//        gate of T1 (BSS138) through R11 1K; T1 pulls SYS_OUT low while
//        PWRON is high. SYS_OUT has R8 10K pull-up and goes to GPIO16.
//        -> GPIO16 reads HIGH while the PWR key is pressed (active high).
//  Physical labels (back of board): "BOOT/-", "+/KEY", "PWR". The label to
//  key mapping below is by name only and is confirmed in bring-up.
constexpr int8_t kBtnBootPin = 0;    // "BOOT/-" (Key2)
constexpr int8_t kBtnKeyPin  = 18;   // "+/KEY"  (Key3)
constexpr int8_t kBtnPwrPin  = 16;   // "PWR"    (Key1 via T1, SYS_OUT)

// ---- Audio out (ES8311 codec U6 -> NS4150B amplifier U8 -> speaker connector P10)
//  Pins: PC:21-27 and SCH "Codec" / "PA&SPEAKER&MIC" blocks (read 2026-11-16).
//  The I2S lines are shared with the ES7210 microphone ADC (PC names them
//  PIN_ES7210_*); only the output direction is used. GPIO10 (ES7210 data to
//  the ESP32, PC:23) is NOT configured by smolino.
//  GPIO45 and GPIO46 are strapping pins (pin-audit 2026-11-16): they are the
//  board's own audio pins and are driven only after boot, in hal_audio::begin().
//  Amplifier: CTRL = GPIO46 through R16 0R, R45 10K to ground (off while the
//  pin floats), HIGH = on (Waveshare 07_ES8311.ino:54-55). VDD = VCC3V3, the
//  DCDC1 rail that also feeds the ESP32: keep the volume low.
//  Codec analog supply AVDD = A3V3 = AXP2101 ALDO1 (SCH AXP2101 block, pin
//  18); digital supply = VCC3V3. smolino never switches ALDO1; hal_audio is
//  told whether it is on.
constexpr int8_t kI2sMclk = 42;   // PC:24, SCH I2S_MCLK
constexpr int8_t kI2sBclk = 9;    // PC:21, SCH I2S_SCLK
constexpr int8_t kI2sLrck = 45;   // PC:22, SCH I2S_LRCK   (strapping pin)
constexpr int8_t kI2sDout = 8;    // PC:25, SCH I2S_DSDIN  (ESP32 -> ES8311)
constexpr int8_t kAmpCtrl = 46;   // PC:27, SCH U8 CTRL    (strapping pin)

// ---- I2C addresses we expect (scan confirms; none of these are written by
// the bring-up firmware except the touch controller via SensorLib).
struct I2cExpect { uint8_t addr; const char* name; const char* evidence; };
constexpr I2cExpect kI2cExpected[] = {
  {0x34, "AXP2101",  "AXP2101 datasheet p.15 (0x68/0x69 8-bit)"},
  {0x5A, "CST9220",  "SensorLib touch/TouchDrvCST92xx.h:34"},
  {0x6B, "QMI8658",  "SensorLib REG/QMI8658Constants.h:35; SCH '0X6B'"},
  {0x51, "PCF85063", "SensorLib REG/PCF85063Constants.h:39"},
  {0x18, "ES8311",   "analysis.md 2.2 [weak]"},
};

}  // namespace smolino_board
