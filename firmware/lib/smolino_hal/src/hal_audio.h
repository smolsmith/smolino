// smolino HAL: audio out — ES8311 codec over I2C + I2S, NS4150B amplifier on a
// GPIO (contract S, step S2 minimal, approved 2026-11-16).
//
// What this does and does not touch:
//   * I2C: only address 0x18 (the codec), only registers 0x00..0x45, through
//     one function in hal_audio.cpp. The address is a constant there, not an
//     argument (tools/smolino/check_pmu_writes.py S3/S4).
//   * PMU: nothing. The codec's analog supply is the AXP2101 rail ALDO1; the
//     caller reads whether it is on (hal_power::readRegister) and passes the
//     answer to begin(). This file never switches a rail.
//   * Microphones (ES7210, GPIO10): nothing.
//
// Pop noise: the amplifier is off except while playing. begin() leaves the
// DAC muted and the amplifier off; start() turns the amplifier on while the
// DAC is still muted, then unmutes; the caller fades its samples in and out;
// stop() mutes, then turns the amplifier off.
//
// Volume: the amplifier shares the 3.3 V rail (DCDC1) with the ESP32, and its
// current has not been measured on this board, so the codec volume is capped
// at kVolumeMax. Board tests (the user, `tone <n>`): 2026-11-16 70 and 77
// played without a reset or distortion; 2026-11-18 "77 is loud enough" and
// with the user's MP3s 70 is a comfortable level, 50 and below are hardly
// heard. Every sound peaks at 8000 (tone.h kPeak), so 77 also keeps digital
// headroom (above about 84 the codec gain would clip it; ES8311 REG 0x32
// 0xBF = 0 dB, 0.5 dB a step [weak: datasheet not in the repo]).
// The volume the user sees (0, 20..100) is turned into a codec volume by
// testtone::codecVolume() (src/smolino_apps/tone.h); this file only sees codec values.
//
// Playing never blocks the caller (contract S3): play() hands the samples to a
// small task that does the amplifier/mute sequence and the I2S writes. After
// begin(), only that task touches the codec and the amplifier.
#pragma once
#include <stddef.h>
#include <stdint.h>

namespace hal_audio {

constexpr uint32_t kSampleRate = 16000;   // Waveshare 07_ES8311.ino:9
constexpr int      kVolumeMax  = 77;      // codec volume 0..100; Waveshare's example uses 85
constexpr int      kVolumeDefault = 70;   // codec volume set at begin(), before any sound
// Upper limit of the volume test (`tone <volume>`, 2026-11-16): the user
// raises the volume step by step at the board to find a usable level. 77 is a
// value another firmware plays at on this board (Clawdmeter sound.cpp, tuned by
// ear: "80 too loud"); Waveshare's example uses 85. Since 2026-11-18 it is
// also the normal limit (kVolumeMax).
constexpr int      kVolumeTestMax = 77;
// Silence played between turning the output on and the sound itself. Board check
// 2026-11-17: an 80 ms blip was not heard at all while the 1 s test tone was, so the
// output needs some time after amplifier-on / unmute before it is heard (amplifier or
// DAC, not told apart: no NS4150B datasheet found). A starting value; `blip <ms>`
// (status_app.cpp) finds the shortest that works on the board.
constexpr uint16_t kLeadInMs = 200;
constexpr uint16_t kLeadInTestMaxMs = 500;

enum class State : uint8_t {
  kNotStarted,   // begin() was not called
  kRailOff,      // the caller said ALDO1 is off or could not be read: nothing was touched
  kI2sFailed,    // the I2S driver did not start
  kCodecFailed,  // the codec did not answer or refused a setting
  kReady,
};
const char* stateName(State s);

// Requires hal_i2c::begin(). `analogRailOn` false -> kRailOff and no pin, I2S
// or I2C access at all. Otherwise: amplifier pin low, I2S out, codec init,
// volume kVolumeDefault, DAC muted. Logs each step.
State begin(bool analogRailOn);
State state();

// Queues one sound: mono 16-bit samples at kSampleRate, played at codec
// `volume` (clamped to 0..kVolumeMax, or to 0..kVolumeTestMax when `test`),
// after `leadInMs` of silence (clamped to 0..kLeadInTestMaxMs).
// Returns at once. The samples must stay valid and unchanged until busy() is
// false again. False (nothing queued) when audio is not ready, `volume` is 0
// or less, there are no samples, or a sound is already playing or waiting.
bool play(const int16_t* mono, size_t frames, int volume, bool test = false, uint16_t leadInMs = kLeadInMs);
// A sound is playing or waiting to.
bool busy();

}  // namespace hal_audio
