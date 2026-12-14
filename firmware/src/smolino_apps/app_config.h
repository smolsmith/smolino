// smolino status app — every tunable value in one place (M3 change contract, 2026-11-09).
//
// Display rules:
//   * Corner radius 60 < r <= 70 px, measured (docs/decisions/0002-render-path.md R3).
//   * Brightness 80, black background, no white or large colour areas
//     (docs/m1-bringup-plan.md §2 T4-T6).
//   * Status text shown for 5 s after it changes (same doc, T1).
// Burn-in values (shift period, shift size, blank delay) are the contract's
// starting proposals, not measured: adjust them here only.
#pragma once
#include <stddef.h>
#include <stdint.h>

namespace cfg {

// ---------------------------------------------------------------- panel
constexpr int     kPanelW     = 480;
constexpr int     kPanelH     = 480;
constexpr uint8_t kBrightness = 80;     // T4

// Safe area: nothing is drawn inside the four kKeepOut x kKeepOut corner squares.
constexpr int kCornerRadius = 70;
constexpr int kCornerMargin = 8;
constexpr int kKeepOut      = kCornerRadius + kCornerMargin;   // 78

// ---------------------------------------------------------------- burn-in
constexpr uint32_t kShiftPeriodMs = 60000;    // whole picture moves every 60 s
constexpr int      kShiftMaxPx    = 8;        // by up to +-8 px in x and y
constexpr uint32_t kBlankAfterMs  = 300000;   // no activity (state change, not keepalive) for 5 min -> all black
constexpr uint32_t kTextShowMs    = 5000;     // T1

// ---------------------------------------------------------------- data
constexpr uint32_t kConnectedMs = 30000;   // upstream data.h:50-52 (dataConnected)
constexpr size_t   kLineCap     = 1024;    // upstream data.h _LineBuf<1024>; longer lines are dropped whole
constexpr size_t   kRxQueue     = 2048;    // HWCDC drops bytes when its RX queue is full (HWCDC.cpp:233)
constexpr uint32_t kDemoStepMs  = 8000;    // upstream data.h:26 demo cycle "every 8s"
// busy persona when running >= this. Upstream uses 3 (src/main.cpp:483); lowered to 1
// (user decision 2026-11-09, M4 UX) so a single working session shows the busy character.
constexpr uint8_t  kBusyRunningMin = 1;
static_assert(kBusyRunningMin >= 1, "running == 0 must never be busy");
// A heartbeat whose msg starts with kErrPrefix and differs from the previous
// msg shows dizzy once for kErrDizzyMs (smolino addition, user decision
// 2026-11-11; upstream has no such rule). 2000 ms is upstream's dizzy
// one-shot length (src/main.cpp:1016, shake).
constexpr char     kErrPrefix[]  = "err:";
constexpr uint32_t kErrDizzyMs   = 2000;

// ---------------------------------------------------------------- buddy strip
// Upstream home screen draws at 2x into a 135-wide strip and clears
// (BUDDY_Y_BASE + 5 * BUDDY_CHAR_H + 12) * 2 = (30 + 40 + 12) * 2 = 164 rows
// (src/buddy.cpp:12-17, :191-192). The sprite clips anything outside it.
constexpr int kStripW = 135;
constexpr int kStripH = 164;
constexpr int kScale  = 2;           // integer nearest-neighbour copy to the canvas
constexpr uint32_t kFrameMs = 200;   // upstream buddy TICK_MS (src/buddy.cpp:104)
constexpr uint32_t kImuReadMs = 200; // contract O: the accelerometer is read this often (polled)
// Contract O step O2 (orient.h): one side is "down" when its axis carries kOrientOnG and the
// other in-plane axis at most kOrientOffG (the board read 0.98-1.04 g on the down axis and
// 0.05-0.20 g on the other, 0006 B3); the gap between the two is the hysteresis. The vector
// must be kOrientMagMinG..kOrientMagMaxG (still, not shaken), and the side must hold
// kOrientHoldMs before the picture turns.
constexpr float    kOrientOnG     = 0.75f;
constexpr float    kOrientOffG    = 0.5f;
constexpr float    kOrientMagMinG = 0.8f;
constexpr float    kOrientMagMaxG = 1.2f;
constexpr uint32_t kOrientHoldMs  = 1000;
static_assert(kOrientOffG < kOrientOnG, "hysteresis gap");
static_assert(kOrientHoldMs >= 2 * kImuReadMs, "a side holds for more than one sample");

// ---------------------------------------------------------------- text (GLCD font 6x8)
constexpr int kTextSize    = 2;
constexpr int kCharW       = 6 * kTextSize;
constexpr int kCharH       = 8 * kTextSize;
constexpr int kMsgMaxChars = 23;      // upstream TamaState.msg[24] (data.h:14)
constexpr int kNameMaxChars = 10;     // "permission" (scene names, heartbeat.h)
constexpr int kTextGap     = 8;
constexpr int kLineGap     = 4;

// ---------------------------------------------------------------- usage row (M5)
// Heartbeat "usage" object (smolino extension, daemon/src/heartbeat.ts):
//   "usage":{"5h":{"pct":24,"min":134},"7d":{"pct":41,"min":5012}}
// Shown above the character, dim, with the burn-in shift (user decision D2 (b),
// 2026-11-10): for kUsageShowMs at the start of every kUsageEveryMs, and for
// kUsageShowMs after a percent changes. Usage changes are not blank-timer activity.
constexpr int      kUsageWindows  = 2;          // [0] = "5h", [1] = "7d"
constexpr uint16_t kUsageMinMax   = 20160;      // 14 days; daemon config.ts USAGE_MIN_MAX
constexpr uint32_t kUsageEveryMs  = 30000;
constexpr uint32_t kUsageShowMs   = 5000;
constexpr int      kUsageMaxChars = 25;         // "5h 100% 4:59 7d 100% 9:59" worst case
static_assert(kUsageShowMs < kUsageEveryMs, "usage row must be hidden part of the time");

// ---------------------------------------------------------------- layout (derived)
constexpr int kCharBoxW   = kStripW * kScale;                         // 270
constexpr int kCharBoxH   = kStripH * kScale;                         // 328
constexpr int kUsageBlockH = kCharH + kTextGap;                       // 24 (row + gap to character)
constexpr int kTextBlockH = kTextGap + kCharH + kLineGap + kCharH;    // 44
constexpr int kContentH   = kUsageBlockH + kCharBoxH + kTextBlockH;   // 396
constexpr int kUsageY0    = (kPanelH - kContentH) / 2;                // 42
constexpr int kCharX0     = (kPanelW - kCharBoxW) / 2;                // 105
constexpr int kCharY0     = kUsageY0 + kUsageBlockH;                  // 66
constexpr int kNameY0     = kCharY0 + kCharBoxH + kTextGap;           // 402
constexpr int kMsgY0      = kNameY0 + kCharH + kLineGap;              // 422
constexpr int kMsgMaxW    = kMsgMaxChars * kCharW;                    // 276
constexpr int kMsgX0Min   = (kPanelW - kMsgMaxW) / 2;                 // 102 (widest message)
constexpr int kUsageMaxW  = kUsageMaxChars * kCharW;                  // 300
constexpr int kUsageX0Min = (kPanelW - kUsageMaxW) / 2;               // 90 (widest usage row)

constexpr int imin(int a, int b) { return a < b ? a : b; }
constexpr int imax(int a, int b) { return a > b ? a : b; }

// Bounding box of every pixel that can be drawn, shift included. End values are exclusive.
constexpr int kInkX0 = imin(imin(kCharX0, kMsgX0Min), kUsageX0Min) - kShiftMaxPx;           // 82
constexpr int kInkX1 = imax(imax(kCharX0 + kCharBoxW, kMsgX0Min + kMsgMaxW),
                            kUsageX0Min + kUsageMaxW) + kShiftMaxPx;                         // 398
constexpr int kInkY0 = kUsageY0 - kShiftMaxPx;                                               // 34
constexpr int kInkY1 = kMsgY0 + kCharH + kShiftMaxPx;                                        // 446

// The ink stays in the vertical band kKeepOut <= x < kPanelW - kKeepOut, which
// meets no corner square whatever y is. Changing a value above that breaks
// this fails the build instead of drawing into a corner.
static_assert(kInkX0 >= kKeepOut && kInkX1 <= kPanelW - kKeepOut, "ink would enter a corner square");
static_assert(kInkY0 >= 0 && kInkY1 <= kPanelH, "ink would leave the panel");
// ---------------------------------------------------------------- pet pack box
// A pet pack frame (pet_pack.h), after scaling, is drawn centred in this box,
// which replaces the buddy strip. Width: the whole band between the corner
// squares minus the shift on both sides. Height and y: the buddy box.
constexpr int kPetBoxW  = kPanelW - 2 * (kKeepOut + kShiftMaxPx);    // 308
constexpr int kPetBoxH  = kCharBoxH;                                 // 328
constexpr int kPetBoxX0 = (kPanelW - kPetBoxW) / 2;                  // 86
constexpr int kPetBoxY0 = kCharY0;                                   // 66
static_assert(kPetBoxX0 - kShiftMaxPx >= kKeepOut &&
              kPetBoxX0 + kPetBoxW + kShiftMaxPx <= kPanelW - kKeepOut,
              "pet box would enter a corner square");
static_assert(kPetBoxY0 - kShiftMaxPx >= kInkY0 && kPetBoxY0 + kPetBoxH + kShiftMaxPx <= kInkY1,
              "pet box would leave the ink box");

// ---------------------------------------------------------------- pet transfer
// `pet use` (pet_xfer.h, contract P3 2026-11-12). The PC sends one chunk and
// waits for its ack, so at most one data line and one heartbeat wait in the
// RX queue at a time.
constexpr size_t   kPetChunkBytes  = 512;     // pack bytes in one `pet data` line
constexpr uint32_t kPetIdleMs      = 5000;    // no line for this long while receiving -> dropped
constexpr uint32_t kPetBusyEveryMs = 1000;    // "@pet busy" repeats while the pack is checked and stored
constexpr size_t   kPetSliceBytes  = 4096;    // written / read back per loop
constexpr uint32_t kPetProgressMs  = 500;     // the progress row is redrawn this often; the picture stands still
// "pet data 99999999 " + base64 of one chunk fits a line.
constexpr size_t   kPetDataLineMax = 18 + (kPetChunkBytes + 2) / 3 * 4;
static_assert(kPetDataLineMax <= kLineCap - 1, "a pet data line must fit the line buffer");
static_assert(kPetDataLineMax + 1 + kLineCap <= kRxQueue, "a data line and a heartbeat must fit the RX queue");

// ---------------------------------------------------------------- hello
// P4 step 9 (2026-11-15): the PC asks `hello <its protocol>` after opening the
// port and the board answers "@hello <kLineProtocol> <kFirmwareTag> pet=<n>"
// (heartbeat.h formatHello). Firmware older than this prints "unknown command"
// and no "@hello" line, which the PC reads as "no answer".
// kLineProtocol: everything the PC sends and reads as lines (heartbeat JSON,
// pet transfer, hello). Raised when a PC that speaks the old one would be
// misread or would misread the board.
//   1  P4 step 9.
//   2  contract H (2026-11-16): heartbeat "st" (what the agent is doing) and
//      "sub" (subagent count). A daemon sends them only to a board that
//      answers 2 or more; this parser also takes a line without them.
constexpr int    kLineProtocol    = 2;
// What this build calls itself: [a-z0-9.-], 1..16 characters, changed by hand.
constexpr char   kFirmwareTag[]   = "u1";
// Contract U1: " elf=" + this many hex digits of the build's ELF sha256 (the PC's value
// pattern allows 16 characters at most, daemon/src/hello.ts parseHello).
constexpr size_t kHelloElfChars   = 16;
static_assert(kHelloElfChars % 2 == 0 && kHelloElfChars <= 16, "whole bytes, within the PC's 16-character value limit");
// The longest answer (seven 10-digit numbers, a 16-character tag, " elf=" + 16) is 146 + NUL
// (contract BL1 added " ble=").
constexpr size_t kHelloReplyBytes = 147;

// ---------------------------------------------------------------- buttons and sound (contracts B and S3)
constexpr uint32_t kVolumeShowMs = 3000;   // "vol 60" in the msg row after a volume change
constexpr uint32_t kVolumeSaveMs = 2000;   // the volume is written to flash this long after its last change
constexpr int      kSoundVersion = 1;      // hello answer "snd=1": the `snd` line is understood
constexpr int      kSfxVersion   = 1;      // hello answer "sfx=1": the user's sound pack is taken (contract SF)

// ---------------------------------------------------------------- usage screen (contract Q)
// docs/decisions/0005-usage-screen.md (decided 2026-11-21). A tap switches between the
// character and the usage screen; the usage screen goes back by itself kUsageScreenMs after
// the last tap or key, and at once for permission, notify and error (done: a banner).
// Heartbeat "q" (daemon/src/heartbeat.ts): {"age":s,"ctx":%,"mdl":"..","tl":[["Bash",41],..]}.
constexpr int      kUsageScreenVersion = 1;       // hello answer "use=1": "q" is read, the screen exists
constexpr uint32_t kUsageScreenMs  = 20000;       // decision 2
constexpr uint32_t kTapQuietMs     = 400;         // a touch report after this much quiet is a tap
constexpr uint32_t kDoneBannerMs   = 3000;        // "done" in the header row (decision 5)
constexpr uint32_t kUsageFreshS    = 120;         // younger: "now"
constexpr uint32_t kUsageStaleS    = 1800;        // this old or older: "stale", numbers dimmed
constexpr uint32_t kUsageAgeMaxS   = 86400;       // daemon usage.ts USAGE_AGE_MAX_S
constexpr int      kModelMaxChars  = 12;          // daemon MODEL_MAX_CHARS
constexpr int      kToolTop        = 3;           // daemon TOOL_TOP
constexpr int      kToolLabelMaxChars = 8;        // daemon TOOL_LABEL_MAX_CHARS ([A-Za-z])
constexpr uint32_t kUsageScreenRedrawMs = 1000;   // the age and countdown text move once a second
// Length of each usage window in minutes, in kUsageWindows order ("5h", "7d"): the pace mark.
constexpr uint16_t kUsageWindowMin[kUsageWindows] = {300, 10080};
static_assert(kUsageWindowMin[1] <= kUsageMinMax, "a window is not longer than the countdown limit");
static_assert(kDoneBannerMs < kUsageScreenMs, "the banner ends before the screen goes back");

// Usage screen layout (0005 §3.1 wireframe, widened 2026-11-23; step Q3). Positions are
// before the burn-in shift. The corner keep-out is the four kKeepOut squares, so:
//   - rows that reach the top or bottom kKeepOut strip (header, ctx/sessions/tools) stay in
//     the narrow band between the squares, less the shift on both sides;
//   - rows wholly inside the middle strip (the two window blocks, the line) may use the wide
//     band: the whole width less kCornerMargin at the panel edge and the shift.
constexpr int kUsX0 = kKeepOut + kShiftMaxPx;                  // 86  narrow band
constexpr int kUsX1 = kPanelW - kKeepOut - kShiftMaxPx;        // 394 (exclusive)
constexpr int kUsWideX0 = kCornerMargin + kShiftMaxPx;         // 16  wide band
constexpr int kUsWideX1 = kPanelW - kCornerMargin - kShiftMaxPx;   // 464 (exclusive)
constexpr int kUsMidY0  = kKeepOut + kShiftMaxPx;              // 86  middle strip, the shift included
constexpr int kUsMidY1  = kPanelH - kKeepOut - kShiftMaxPx;    // 394 (exclusive)
// TFT_eSPI Font4 (Fonts/Font32rle.h:4 chr_hgt_f32 = 26) drawn at size 3: label and percent.
// Widths from Font32rle.c widtbl_f32: digits 14, 'd' 15, 'h' 15, '%' 21.
constexpr int kBigTextSize = 3;
constexpr int kBigH        = 26 * kBigTextSize;                // 78
constexpr int kBigLabelMaxW = (14 + 15) * kBigTextSize;        // "5h", "7d": 87
constexpr int kBigPctMaxW   = (3 * 14 + 21) * kBigTextSize;    // "100%": 189
// Rows in the wide band are drawn with the GLCD font at size 3 when they fit, else at kTextSize.
constexpr int kUsRowSize   = 3;
constexpr int kUsRowCharW  = 6 * kUsRowSize;                   // 18
constexpr int kUsRowH      = 8 * kUsRowSize;                   // 24
constexpr int kUsHeaderY   = 40;                               // GLCD x2 header row (narrow band)
constexpr int kUsWinY0     = 88;                               // top of the "5h" block
constexpr int kUsWinStep   = 148;                              // "7d" block = 236
constexpr int kUsBarDy     = kBigH + 8;                        // bar 8 px under the big row
constexpr int kUsBarW      = kUsWideX1 - kUsWideX0;            // 448
constexpr int kUsBarH      = 16;
constexpr int kUsBarX0     = kUsWideX0;                        // 16
constexpr int kUsBarInnerW = kUsBarW - 2;                      // 446, inside the 1 px outline
constexpr int kUsBarInnerH = kUsBarH - 2;                      // 14
constexpr int kUsPaceW     = 2;                                // pace mark: 2 px wide,
constexpr int kUsPaceOver  = 3;                                // sticking out 3 px above and below
constexpr int kUsResetDy   = kUsBarDy + kUsBarH + 8;           // 110: "resets 2:14" row
constexpr int kUsWinBottom = kUsWinY0 + kUsWinStep + kUsResetDy + kUsRowH;  // 370 (exclusive)
constexpr int kUsNoDataY   = (kUsWinY0 + kUsWinBottom) / 2 - kUsRowH / 2;   // 217: "no usage data" in their place
constexpr int kUsRuleY     = 378;                              // 1 px line (wide band)
constexpr int kUsCtxY      = 388;                              // the rows below are in the narrow band
constexpr int kUsSessY     = kUsCtxY + kCharH + 8;             // 412
constexpr int kUsToolsY    = kUsSessY + kCharH + 8;            // 436
constexpr int kUsBottom    = kUsToolsY + kCharH;               // 452 (exclusive)
// Burn-in (0005 §3.5, raised 2026-11-23 by the user from 4 k): at most 6.5 k px of fill per bar.
constexpr int kUsBarFillMaxPx = 6500;

static_assert(kUsX0 - kShiftMaxPx >= kKeepOut && kUsX1 + kShiftMaxPx <= kPanelW - kKeepOut,
              "narrow band would enter a corner square");
static_assert(kUsWideX0 - kShiftMaxPx >= kCornerMargin && kUsWideX1 + kShiftMaxPx <= kPanelW - kCornerMargin,
              "wide band would come closer than kCornerMargin to the panel edge");
static_assert(kUsMidY0 - kShiftMaxPx >= kKeepOut && kUsMidY1 + kShiftMaxPx <= kPanelH - kKeepOut,
              "middle strip would reach a corner square");
static_assert(kUsWinY0 >= kUsMidY0 && kUsWinY0 + kUsBarDy - kUsPaceOver >= kUsMidY0 &&
              kUsWinBottom <= kUsMidY1 && kUsRuleY + 1 <= kUsMidY1,
              "a wide-band row would reach the corner strips");
static_assert(kUsageMaxChars * kCharW <= kUsX1 - kUsX0, "a narrow-band row must fit at kTextSize");
static_assert(kUsageMaxChars * kCharW <= kUsWideX1 - kUsWideX0, "a wide-band row must fit at least at kTextSize");
static_assert(kUsBarX0 >= kUsWideX0 && kUsBarX0 + kUsBarW <= kUsWideX1, "the bar must fit the wide band");
static_assert(kBigLabelMaxW + kCharW + kBigPctMaxW <= kUsWideX1 - kUsWideX0,
              "label, a gap and the widest percent must fit the wide band");
static_assert(kUsBarInnerW * kUsBarInnerH <= kUsBarFillMaxPx, "bar fill over the burn-in limit");
static_assert(kUsHeaderY + kCharH <= kUsWinY0, "header overlaps the 5h block");
static_assert(kUsResetDy + kUsRowH <= kUsWinStep, "5h block overlaps the 7d block");
static_assert(kUsWinBottom < kUsRuleY, "7d block overlaps the line");
static_assert(kUsRuleY < kUsCtxY, "the line overlaps the context row");
static_assert(kUsHeaderY - kShiftMaxPx >= 0 && kUsBottom + kShiftMaxPx <= kPanelH, "usage screen leaves the panel");

static_assert(kNameMaxChars <= kMsgMaxChars, "name line is the narrower line");
static_assert(kMsgMaxChars <= kUsageMaxChars, "usage row is the widest line");

}  // namespace cfg
