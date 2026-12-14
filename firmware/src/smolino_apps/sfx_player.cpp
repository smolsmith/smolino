// smolino sound player (see sfx_player.h). Moved from status_app.cpp in refactoring R3;
// the bodies are the ones that were there. Contract F1 (docs/decisions/0012): the user's
// sound pack went to extras (extras::userClip); this file keeps the built-in clips.
#include "sfx_player.h"

#include <esp_heap_caps.h>

#include "extras.h"

namespace sfx_player {
namespace {

// The samples of every clip, computed once at boot (PSRAM). Null: that clip is silent.
int16_t* g_clip[static_cast<int>(testtone::Clip::kCount)] = {};

}  // namespace

size_t makeClips() {
  size_t bytes = 0;
  for (int i = 0; i < static_cast<int>(testtone::Clip::kCount); i++) {
    const testtone::Clip c = static_cast<testtone::Clip>(i);
    const uint32_t frames = testtone::clipFrames(c);
    g_clip[i] = static_cast<int16_t*>(heap_caps_malloc(frames * sizeof(int16_t), MALLOC_CAP_SPIRAM));
    if (!g_clip[i]) continue;
    for (uint32_t n = 0; n < frames; n++) g_clip[i][n] = testtone::clipSample(c, n);
    bytes += frames * sizeof(int16_t);
  }
  return bytes;
}

bool play(testtone::Clip c, int volume, bool test, uint16_t leadInMs) {
  const int i = static_cast<int>(c);
  if (i < 0 || i >= static_cast<int>(testtone::Clip::kCount)) return false;
  // The user's sound for this scene, when it decoded.
  const int16_t* pcm = nullptr;
  uint32_t frames = 0;
  if (extras::userClip(c, &pcm, &frames)) return hal_audio::play(pcm, frames, volume, test, leadInMs);
  if (!g_clip[i]) return false;
  return hal_audio::play(g_clip[i], testtone::clipFrames(c), volume, test, leadInMs);
}

}  // namespace sfx_player
