// smolino extras: the one seam between the status app's core and the optional features
// (contract F1, smolino docs/decisions/0012). The core calls only these functions; a build
// links exactly one file that defines them. extras_none.cpp is the build without them:
// the built-in sprout, the state and usage screens, rotation and the built-in tones at the
// default volume, over USB only. Another definition may add a stored pet, its own sounds,
// a volume setting, a second line link and what goes with them.
//
// Called from setup() / loop() only (status_app.cpp, status_cmds.cpp, status_input.cpp,
// status_render.cpp, pet_view.cpp, sfx_player.cpp).
#pragma once
#include <stddef.h>
#include <stdint.h>

#include "canvas_select.h"
#include "status_view.h"
#include "tone.h"

namespace extras {

// ---------------------------------------------------------------- boot
// Opens the pet store, reads a stored pet pack into `buf` (at most `cap` bytes) and returns
// its length, 0 when there is none (logged) or `buf` is null (store opened, nothing read).
// pet_view::begin() calls it once; null: no stored pet and no pack buffers.
using PetLoader = size_t (*)(uint8_t* buf, size_t cap);
PetLoader petLoader();

// The audio path is ready (setup(), after the built-in clips): stored settings may load.
void audioReady(uint32_t now);
// setup(), after the audio path: buffers, receivers, stores.
void begin();
// setup(), last: a second line link, if any.
void startLink();

// ---------------------------------------------------------------- loop
// loop() input stage, right after the serial lines: transfer timeouts and flash steps.
void xferTick(uint32_t now);
// loop() input stage, after the keys. True: the frame must be drawn again.
bool inputTick(uint32_t now);
// loop(), after the input stage, also while the panel is dark.
void loopTick(uint32_t now);
// True while something takes the whole panel (loop() then draws nothing else).
bool takeoverTick(uint32_t now);

// A pack is being received or stored: the picture stands still, the usage screen closes.
bool transferActive();
// The transfer's progress row; false when no transfer runs.
bool progressText(char* out, size_t cap);

// ---------------------------------------------------------------- lines
// A whole line came over the second link: may it be handled? (Over USB nothing is asked.)
bool linkLineAllowed(const char* line);
// A transfer line ("pet ...", "sfx ..."): handled here, counted apart, never echoed.
bool transferLine(const char* line, size_t len, uint32_t now);
// A command the core does not know: handled here (true) or unknown (false).
bool command(const char* line, uint32_t now);
// A valid heartbeat was taken (hal_serial::lastReadFromLink() names its link).
void onHeartbeat();

// What `hello` reports beyond the core's fields (heartbeat.h formatHello).
struct Caps {
  int pet;     // pet transfer protocol, 0: none
  int snd;     // `snd` settings line, 0: none
  int sfx;     // user sound pack, 0: none
  int ble;     // second link (ble_policy::Avail), 0: none
};
Caps caps();
// After the hello answer was printed.
void afterHello(uint32_t now);

// ---------------------------------------------------------------- sound
int  volume();             // the user's volume, 0..100 (testtone::kDefaultVolume without a setting)
bool muted();
const char* volumeText();  // "vol N" while it is shown in the msg row, else nullptr
// "+" (up) or "-" was pressed on a lit panel; `key` is its name for the log.
void volumeKey(bool up, uint32_t now, const char* key);
// The user's own samples for a clip, instead of the built-in ones; false: the built-in.
bool userClip(testtone::Clip c, const int16_t** pcm, uint32_t* frames);

// ---------------------------------------------------------------- frame and log
// Drawn last on both screens (character and usage), moved by the burn-in offset.
void drawOverlay(TFT_eSprite& cv, app::Offset o, uint32_t now);
void printStatus();        // more "[state]" lines for `s`
void printHelp();          // more commands for `h` (prints nothing when there are none)

}  // namespace extras
