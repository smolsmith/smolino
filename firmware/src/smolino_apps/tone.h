// smolino sounds — everything about sound that needs no hardware, plain C++
// (no Arduino), host-tested in test/test_app_logic:
//   clips        the samples of each sound: the four built-in sounds from
//                builtin/sounds_pcm.h, the test tone computed here. The release
//                firmware's sounds_pcm.h holds licensed sound files (2026-12-07, Pixabay);
//                the public source tree's holds computed tones in their place
//                (docs/decisions/0012 §4-6 D2)
//   SoundPolicy  which clip a scene change plays, and when it stays silent
//   volume       the button steps, and the `snd` settings line
// Contract S (S2 minimal 2026-11-16: the test tone; S3 2026-11-16: the rest).
#pragma once
#include <stddef.h>
#include <stdint.h>

#include "heartbeat.h"

namespace testtone {

constexpr uint32_t kRate   = 16000;   // hal_audio::kSampleRate (status_app.cpp static_asserts it)
constexpr uint16_t kHz     = 880;
constexpr uint32_t kFrames = kRate;   // the test tone: one second
// Peak of every sound: a quarter of full scale. Kept low on purpose, together
// with the codec volume limit (hal_audio::kVolumeMax): the amplifier shares the
// 3.3 V rail with the ESP32 and its current is not measured yet.
constexpr int16_t  kPeak   = 8000;
// Linear fade at both ends of the test tone, 30 ms: no step (pop noise).
constexpr uint32_t kFadeFrames = kRate * 30 / 1000;

// Sample n of the test tone; 0 for n >= kFrames. |value| <= kPeak, and the
// first and the last sample are 0.
int16_t sample(uint32_t n);

// The number after `tone ` in the volume test command: 1 to 3 digits and
// nothing else, value 0..max. Returns it, or -1 for anything else.
int parseVolume(const char* arg, int max);

// ---------------------------------------------------------------- clips
// kDone        the turn is finished
// kPermission  the agent waits for a permission answer
// kNotify      the agent wants the user to look
// kBlip        a button changed the volume (very short)
// kTest        the one-second test tone above
// The first four are sound files since 2026-12-07 (before: computed sine
// notes). Each is 16 kHz mono, peak kPeak, first and last sample 0, faded at
// both ends (make_builtin.py).
enum class Clip : uint8_t { kDone, kPermission, kNotify, kBlip, kTest, kCount, kNone = 0xFF };
// Longest state sound (kDone, kPermission, kNotify): the limit of the user's
// own sounds (pro/sfx_pack.h kMaxMs, 2 s). Was 300 ms for the sine notes.
constexpr uint32_t kStateClipMaxFrames = kRate * 2;
// Longest volume blip: it plays on every button press.
constexpr uint32_t kBlipMaxFrames = kRate * 160 / 1000;

uint32_t clipFrames(Clip c);              // 0 for kCount / kNone / out of range
// Sample n of the clip; 0 for n >= clipFrames(c). |value| <= kPeak; every clip
// starts and ends at 0.
int16_t clipSample(Clip c, uint32_t n);

// ---------------------------------------------------------------- policy
constexpr uint32_t kCooldownMs = 10000;

// Which clip to play when the scene the board shows changes.
//   * Only on entering done, permission or notify from another scene; staying
//     in a scene never repeats its sound.
//   * done and notify are skipped within kCooldownMs of the last sound played;
//     permission is never skipped for that (it must not be missed).
//   * The first scene after boot plays nothing.
//   * muted -> nothing (and the scene is still remembered).
class SoundPolicy {
 public:
  Clip onScene(app::Scene scene, uint32_t now, bool muted);

 private:
  bool       seen_ = false;
  app::Scene last_ = app::kSceneNone;
  bool       played_ = false;
  uint32_t   playedMs_ = 0;
};

// ---------------------------------------------------------------- volume
// Two scales (contract V, 2026-11-18):
//   volume        what the user sees and sets: the buttons, "vol N" on the
//                 screen, `snd vol=`, the PC app. 0 is "off", 20..100.
//   codec volume  what hal_audio plays at (es8311 0..100). Below about 55 the
//                 speaker is hardly heard and 77 is the loudest wanted (board
//                 tests, hal_audio.h), so 20..100 is spread over 55..77; volume
//                 70 is codec 70, the level the user called comfortable.
// The steps the buttons go through, and the codec volume of each (same index).
// The last codec value is the limit (hal_audio::kVolumeMax, static_asserted in
// status_app.cpp). The PC app shows the same steps (daemon/src/sound.ts
// VOLUME_STEPS, compared by daemon/test/contract.test.ts).
constexpr int kVolumeSteps[] = {0, 20, 30, 40, 50, 60, 70, 80, 90, 100};
constexpr int kCodecSteps[]  = {0, 55, 58, 61, 64, 67, 70, 72, 75, 77};
constexpr int kVolumeStepCount = sizeof(kVolumeSteps) / sizeof(kVolumeSteps[0]);
static_assert(sizeof(kCodecSteps) == sizeof(kVolumeSteps), "one codec volume per step");
constexpr int kVolumeTop = kVolumeSteps[kVolumeStepCount - 1];
constexpr int kCodecTop = kCodecSteps[kVolumeStepCount - 1];
constexpr int kDefaultVolume = 70;   // with nothing stored (hal_audio::kVolumeDefault is a codec volume)

// The next step above (up) or below `current`; the first / last step at the
// ends. `current` need not be a step (the PC may have set 55).
int volumeStep(int current, bool up);

// The codec volume for `volume`: 0 (and below) -> 0; 1..20 -> the first step's
// codec volume; between two steps, the straight line between their codec
// volumes, rounded; above the top -> kCodecTop.
int codecVolume(int volume);
// For a codec volume kept by firmware before contract V (Preferences "vol"):
// the step whose codec volume is nearest (the lower one on a tie). 0 stays 0
// (off); any other value gives at least the first step, so a board that made
// sound still does. -1 for a value outside 0..100 (not a stored volume).
int volumeFromCodec(int codec);

// The settings line the PC sends, after "snd ": one or both of "vol=<0..max>"
// and "mute=<0|1>", in any order, separated by one space, each at most once.
// On success writes only the fields that were given (the others keep their
// value) and returns true. Anything else returns false and changes nothing.
bool parseSnd(const char* args, int maxVolume, int& volume, bool& muted);
// Writes "@snd vol=<v> mute=<0|1>" (no line end); returns the length, 0 when
// `cap` is too small.
size_t formatSnd(char* out, size_t cap, int volume, bool muted);

}  // namespace testtone
