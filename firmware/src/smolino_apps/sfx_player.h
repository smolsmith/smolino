// smolino sound player: the built-in clips, moved out of status_app.cpp in refactoring R3
// without a change of behaviour. Contract F1 (docs/decisions/0012): the user's sound pack
// (contract SF) is an extra (extras::userClip); play() asks it first.
//
// The built-in clips are computed at boot into PSRAM (tone.h).
//
// Everything is called from loop() / setup() only.
#pragma once
#include <stddef.h>
#include <stdint.h>

#include "hal_audio.h"
#include "tone.h"

namespace sfx_player {

// The built-in clips, computed once into PSRAM after the codec is ready. Returns the bytes
// taken; a clip without memory stays silent.
size_t makeClips();

// Hands a clip to the playback task; never waits. False when nothing was
// started (audio off, another sound still playing, volume 0, no buffer).
// `volume` is a CODEC volume: testtone::codecVolume() of the user's volume, or the
// number given to `tone`.
bool play(testtone::Clip c, int volume, bool test = false, uint16_t leadInMs = hal_audio::kLeadInMs);

}  // namespace sfx_player
