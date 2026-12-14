// smolino sounds (see tone.h). No Arduino headers: also built by env native-test.
#include "tone.h"

#include "builtin/sounds_pcm.h"

#include <math.h>
#include <stdio.h>
#include <string.h>

namespace testtone {

namespace {

// level 0..1 at position `pos` of a note `len` frames long, faded over `fade`.
float fadeAt(uint32_t pos, uint32_t len, uint32_t fade) {
  const uint32_t fromEnd = len - 1 - pos;
  const uint32_t edge = pos < fromEnd ? pos : fromEnd;
  return edge >= fade ? 1.0f : static_cast<float>(edge) / static_cast<float>(fade);
}

int16_t sine(uint16_t hz, uint32_t pos, float level) {
  const float phase = 2.0f * 3.14159265f * static_cast<float>(hz) * static_cast<float>(pos) / static_cast<float>(kRate);
  return static_cast<int16_t>(lrintf(sinf(phase) * static_cast<float>(kPeak) * level));
}

// The built-in sounds, in Clip order (kDone, kPermission, kNotify, kBlip).
struct ClipData { const int16_t* pcm; uint32_t frames; };
constexpr ClipData kClips[] = {
    {builtin_sounds::kDone, builtin_sounds::kDoneFrames},
    {builtin_sounds::kPermission, builtin_sounds::kPermissionFrames},
    {builtin_sounds::kNotify, builtin_sounds::kNotifyFrames},
    {builtin_sounds::kBlip, builtin_sounds::kBlipFrames},
};
constexpr int kClipDefs = sizeof(kClips) / sizeof(kClips[0]);
static_assert(kClipDefs == static_cast<int>(Clip::kTest), "one sound per clip before kTest");
static_assert(builtin_sounds::kDoneFrames <= kStateClipMaxFrames && builtin_sounds::kPermissionFrames <= kStateClipMaxFrames &&
              builtin_sounds::kNotifyFrames <= kStateClipMaxFrames, "state sounds stay within the limit");
static_assert(builtin_sounds::kBlipFrames <= kBlipMaxFrames, "the blip stays short");

}  // namespace

int16_t sample(uint32_t n) {
  if (n >= kFrames) return 0;
  return sine(kHz, n, fadeAt(n, kFrames, kFadeFrames));
}

int parseVolume(const char* arg, int max) {
  if (arg == nullptr || arg[0] == '\0') return -1;
  int v = 0, digits = 0;
  for (const char* p = arg; *p != '\0'; p++) {
    if (*p < '0' || *p > '9' || ++digits > 3) return -1;
    v = v * 10 + (*p - '0');
  }
  return v <= max ? v : -1;
}

// ================================================================ clips
uint32_t clipFrames(Clip c) {
  if (c == Clip::kTest) return kFrames;
  const int i = static_cast<int>(c);
  if (i < 0 || i >= kClipDefs) return 0;
  return kClips[i].frames;
}

int16_t clipSample(Clip c, uint32_t n) {
  if (c == Clip::kTest) return sample(n);
  const int i = static_cast<int>(c);
  if (i < 0 || i >= kClipDefs) return 0;
  return n < kClips[i].frames ? kClips[i].pcm[n] : 0;
}

// ================================================================ policy
Clip SoundPolicy::onScene(app::Scene scene, uint32_t now, bool muted) {
  const bool first = !seen_;
  const bool changed = scene != last_;
  seen_ = true;
  last_ = scene;
  if (first || !changed || muted) return Clip::kNone;

  Clip c = Clip::kNone;
  if (scene == app::kScDone) c = Clip::kDone;
  else if (scene == app::kScPermission) c = Clip::kPermission;
  else if (scene == app::kScNotify) c = Clip::kNotify;
  if (c == Clip::kNone) return c;

  if (c != Clip::kPermission && played_ && static_cast<uint32_t>(now - playedMs_) < kCooldownMs) return Clip::kNone;
  played_ = true;
  playedMs_ = now;
  return c;
}

// ================================================================ volume
int volumeStep(int current, bool up) {
  if (up) {
    for (int i = 0; i < kVolumeStepCount; i++)
      if (kVolumeSteps[i] > current) return kVolumeSteps[i];
    return kVolumeTop;
  }
  for (int i = kVolumeStepCount - 1; i >= 0; i--)
    if (kVolumeSteps[i] < current) return kVolumeSteps[i];
  return kVolumeSteps[0];
}

int codecVolume(int volume) {
  if (volume <= 0) return 0;
  if (volume <= kVolumeSteps[1]) return kCodecSteps[1];
  for (int i = 2; i < kVolumeStepCount; i++) {
    if (volume > kVolumeSteps[i]) continue;
    const int v0 = kVolumeSteps[i - 1], v1 = kVolumeSteps[i];
    const int c0 = kCodecSteps[i - 1], c1 = kCodecSteps[i];
    // Rounded to the nearest whole value (halves up); all terms are positive.
    return c0 + ((c1 - c0) * (volume - v0) * 2 + (v1 - v0)) / ((v1 - v0) * 2);
  }
  return kCodecTop;
}

int volumeFromCodec(int codec) {
  if (codec < 0 || codec > 100) return -1;
  if (codec == 0) return 0;
  int best = 1;
  for (int i = 2; i < kVolumeStepCount; i++) {
    const int d = codec > kCodecSteps[i] ? codec - kCodecSteps[i] : kCodecSteps[i] - codec;
    const int b = codec > kCodecSteps[best] ? codec - kCodecSteps[best] : kCodecSteps[best] - codec;
    if (d < b) best = i;
  }
  return kVolumeSteps[best];
}

bool parseSnd(const char* args, int maxVolume, int& volume, bool& muted) {
  if (args == nullptr || args[0] == '\0') return false;
  int vol = -1, mute = -1;
  const char* p = args;
  for (;;) {
    if (strncmp(p, "vol=", 4) == 0) {
      if (vol >= 0) return false;
      p += 4;
      int v = 0, digits = 0;
      while (*p >= '0' && *p <= '9') {
        if (++digits > 3) return false;
        v = v * 10 + (*p++ - '0');
      }
      if (digits == 0 || v > maxVolume) return false;
      vol = v;
    } else if (strncmp(p, "mute=", 5) == 0) {
      if (mute >= 0) return false;
      p += 5;
      if (*p != '0' && *p != '1') return false;
      mute = *p++ - '0';
    } else {
      return false;
    }
    if (*p == '\0') break;
    if (*p != ' ') return false;
    p++;
    if (*p == '\0') return false;   // a trailing space
  }
  if (vol >= 0) volume = vol;
  if (mute >= 0) muted = mute == 1;
  return true;
}

size_t formatSnd(char* out, size_t cap, int volume, bool muted) {
  if (cap == 0) return 0;
  const int n = snprintf(out, cap, "@snd vol=%d mute=%d", volume, muted ? 1 : 0);
  if (n < 0 || static_cast<size_t>(n) >= cap) {
    out[0] = '\0';
    return 0;
  }
  return static_cast<size_t>(n);
}

}  // namespace testtone
