// smolino extras, none (see extras.h): the build without the optional features. USB only,
// the built-in sprout, the built-in tones at the default volume; `hello` says pet=0 snd=0
// sfx=0 ble=0 (contract F1, docs/decisions/0012).
#include "extras.h"

#include "hal_serial.h"

namespace extras {

PetLoader petLoader() { return nullptr; }
void audioReady(uint32_t) {}
void begin() {}
void startLink() {}

void xferTick(uint32_t) {}
bool inputTick(uint32_t) { return false; }
void loopTick(uint32_t) {}
bool takeoverTick(uint32_t) { return false; }

bool transferActive() { return false; }
bool progressText(char*, size_t) { return false; }

bool linkLineAllowed(const char*) { return false; }   // there is no second link
bool transferLine(const char*, size_t, uint32_t) { return false; }
bool command(const char*, uint32_t) { return false; }
void onHeartbeat() {}

Caps caps() { return Caps{0, 0, 0, 0}; }
void afterHello(uint32_t) {}

int  volume() { return testtone::kDefaultVolume; }
bool muted() { return false; }
const char* volumeText() { return nullptr; }
void volumeKey(bool, uint32_t, const char* key) {
  hal_serial::printf("[btn] %s: volume fixed (%d)\n", key, testtone::kDefaultVolume);
}
bool userClip(testtone::Clip, const int16_t**, uint32_t*) { return false; }

void drawOverlay(TFT_eSprite&, app::Offset, uint32_t) {}
void printStatus() {}
void printHelp() {}

}  // namespace extras
