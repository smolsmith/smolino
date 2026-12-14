// smolino pet view (see pet_view.h).
#include "pet_view.h"

#include <esp_heap_caps.h>

#include "app_config.h"
#include "pet_pack.h"
#include "hal_serial.h"
#include "hal_sys.h"

// Contract BS (2026-12-05): smolino's own character sprout, embedded by
// tools/smolino/idf/main_component.cmake (EMBED_FILES smolino_apps/builtin/sprout.spk; the
// symbols are ESP-IDF's, tools/cmake/scripts/data_file_embed_asm.cmake). The pack sits in the
// app image in flash (.rodata.embedded) and is read there: no copy, no PSRAM.
extern "C" const uint8_t _binary_sprout_spk_start[];
extern "C" const uint8_t _binary_sprout_spk_end[];

namespace pet_view {

namespace {

// The pack states are indexed by Persona (pet_pack.h state table order).
static_assert(app::kPersonaCount == pet::kStates, "the first pack states are the personas, in order");
static_assert(app::kSleep == 0 && app::kIdle == 1 && app::kBusy == 2 && app::kAttention == 3 &&
              app::kCelebrate == 4 && app::kDizzy == 5 && app::kHeart == 6, "pack state order");

using app::PetView;
constexpr const char* kViewNames[] = {"pet", "sprout", "buddy"};   // PetView order
static_assert(sizeof(kViewNames) / sizeof(kViewNames[0]) == app::kPetViewCount, "one name per view");

pet::Pack   g_stored;                 // the pet `pet use` sent, in g_storedBuf
pet::Pack   g_builtin;                // sprout in the firmware image (flash)
pet::Pack*  g_cur = nullptr;          // pack on show; null = ASCII buddy
uint8_t*    g_storedBuf = nullptr;    // PSRAM, pet::kMaxPackBytes
uint8_t*    g_spareBuf = nullptr;     // PSRAM, pet::kMaxPackBytes: a transfer receives here
pet::Player g_player;
uint8_t*    g_petIdx = nullptr;       // PSRAM, pet::kScratchBytes: one decoded frame (palette indexes)
int         g_petDecoded = -1;        // frame currently in g_petIdx
uint16_t    g_petPal[256];            // palette in canvas byte order
uint16_t    g_petPalDim[256];         // same at half brightness (sleep)
uint16_t    g_petXMap[cfg::kPetBoxW];   // destination column -> source column
PetView     g_view = PetView::kBuddy;
uint32_t    g_petDecodeUs = 0;

pet::Pack* packOf(PetView v) {
  if (v == PetView::kStored) return &g_stored;
  if (v == PetView::kBuiltin) return &g_builtin;
  return nullptr;
}

// Checks the embedded sprout once at boot (the same checks as a stored pet, trial decode
// included). Needs g_petIdx for the trial decode.
void openBuiltin() {
  const size_t len = static_cast<size_t>(_binary_sprout_spk_end - _binary_sprout_spk_start);
  const uint32_t t0 = hal_sys::micros();
  const pet::Error e = g_builtin.open(_binary_sprout_spk_start, len, g_petIdx, pet::kScratchBytes);
  if (e != pet::Error::kNone) {
    hal_serial::printf("[pet] built-in sprout rejected: %s (%u bytes)\n", pet::errorName(e), static_cast<unsigned>(len));
  } else {
    hal_serial::printf("[pet] built-in sprout ok: v%d, %u bytes, %dx%d at %d/%d, %d frames, checked in %lu us\n",
                  g_builtin.version(), static_cast<unsigned>(len), g_builtin.width(), g_builtin.height(),
                  g_builtin.scaleNum(), g_builtin.scaleDen(), g_builtin.frames(), (unsigned long)(hal_sys::micros() - t0));
  }
}

}  // namespace

bool active() { return g_cur != nullptr; }
bool storedOk() { return g_stored.ok(); }
bool builtinOk() { return g_builtin.ok(); }
const char* viewName() { return kViewNames[static_cast<size_t>(g_view)]; }
uint8_t* spareBuffer() { return g_spareBuf; }
size_t bufferBytes() { return pet::kMaxPackBytes; }

void select(PetView want) {
  const PetView v = app::usablePetView(want, g_stored.ok(), g_builtin.ok());
  g_view = PetView::kBuddy;
  g_cur = nullptr;
  pet::Pack* pack = packOf(v);
  if (pack && pack->ok()) {
    const int num = pack->scaleNum(), den = pack->scaleDen();
    const int outW = pet::scaled(pack->width(), num, den);
    const int outH = pet::scaled(pack->height(), num, den);
    // Pack::open() already checked the fit; kept so draw() never depends on it.
    if (outW >= 1 && outH >= 1 && outW <= cfg::kPetBoxW && outH <= cfg::kPetBoxH) {
      for (int x = 0; x < outW; x++) g_petXMap[x] = static_cast<uint16_t>(x * den / num);
      for (int i = 0; i < 256; i++) {
        const uint16_t c = pack->color(i);             // 0 past the palette end
        const uint16_t d = pet::dim565(c);
        g_petPal[i] = static_cast<uint16_t>((c >> 8) | (c << 8));   // TFT_eSprite 16 bpp buffer order
        g_petPalDim[i] = static_cast<uint16_t>((d >> 8) | (d << 8));
      }
      g_cur = pack;
      g_view = v;
    }
  }
  g_player.reset();
  g_petDecoded = -1;
}

void selectNext() { select(app::nextPetView(g_view, g_stored.ok(), g_builtin.ok())); }

void begin(extras::PetLoader load) {
  g_petIdx = static_cast<uint8_t*>(heap_caps_malloc(pet::kScratchBytes, MALLOC_CAP_SPIRAM));
  if (!g_petIdx) {
    hal_serial::println("[pet] frame buffer FAILED, ASCII buddy");
    return;
  }
  openBuiltin();
  if (load == nullptr) {   // contract F1: a build without a pet store has no pack buffers
    select(PetView::kStored);   // the built-in sprout, else the buddy
    return;
  }
  g_storedBuf = static_cast<uint8_t*>(heap_caps_malloc(pet::kMaxPackBytes, MALLOC_CAP_SPIRAM));
  g_spareBuf = static_cast<uint8_t*>(heap_caps_malloc(pet::kMaxPackBytes, MALLOC_CAP_SPIRAM));
  if (!g_storedBuf || !g_spareBuf) hal_serial::println("[pet] pack buffers FAILED, no stored pet");

  // The loader opens its store even without a buffer (then it reads nothing and returns 0),
  // and logs a store that is off or holds no pet.
  {
    const size_t len = load(g_storedBuf, pet::kMaxPackBytes);
    if (len > 0) {
      const uint32_t t0 = hal_sys::micros();
      const pet::Error e = g_stored.open(g_storedBuf, len, g_petIdx, pet::kScratchBytes);
      if (e != pet::Error::kNone) {
        hal_serial::printf("[pet] stored pet rejected: %s\n", pet::errorName(e));
      } else {
        hal_serial::printf("[pet] stored pet ok: v%d, %u bytes, %dx%d at %d/%d, %d frames, checked in %lu us\n",
                      g_stored.version(), static_cast<unsigned>(len), g_stored.width(), g_stored.height(),
                      g_stored.scaleNum(), g_stored.scaleDen(), g_stored.frames(), (unsigned long)(hal_sys::micros() - t0));
      }
    }
  }
  select(PetView::kStored);   // else the built-in sprout, else the buddy
}

bool adoptSpare(size_t len) {
  if (!g_spareBuf || !g_storedBuf) return false;
  if (g_cur == &g_stored) g_cur = nullptr;   // its buffer is about to become the spare
  uint8_t* t = g_storedBuf;
  g_storedBuf = g_spareBuf;
  g_spareBuf = t;
  const pet::Error e = g_stored.open(g_storedBuf, len, g_petIdx, pet::kScratchBytes);
  if (e != pet::Error::kNone) hal_serial::printf("[pet] new pet rejected: %s\n", pet::errorName(e));
  select(PetView::kStored);   // a rejected pet leaves the built-in sprout
  return g_stored.ok();
}

void dropStored() {
  const bool shown = g_cur == &g_stored;
  g_stored.close();
  if (shown) select(PetView::kBuiltin);
}

bool update(int packState, uint32_t now) { return g_cur && g_player.update(*g_cur, packState, now); }
void restart() { g_player.reset(); }
int frame() { return active() ? g_player.frame() : -1; }
uint32_t lastDecodeUs() { return g_petDecodeUs; }

void draw(TFT_eSprite& cv, app::Offset o, bool dim) {
  uint16_t* dst = static_cast<uint16_t*>(cv.getPointer());
  if (!dst || !g_cur) return;
  const pet::Pack& pack = *g_cur;
  const int shown = g_player.frame();
  if (shown != g_petDecoded) {
    const uint32_t t0 = hal_sys::micros();
    if (!pack.decode(shown, g_petIdx, pet::kScratchBytes)) return;   // cannot happen after open()
    g_petDecodeUs = hal_sys::micros() - t0;
    g_petDecoded = shown;
  }
  const int num = pack.scaleNum(), den = pack.scaleDen();
  const int w = pack.width();
  const int outW = pet::scaled(w, num, den);
  const int outH = pet::scaled(pack.height(), num, den);
  // In range for every offset: select() checked the box, app_config.h the box position.
  const int x0 = cfg::kPetBoxX0 + (cfg::kPetBoxW - outW) / 2 + o.dx;
  const int y0 = cfg::kPetBoxY0 + (cfg::kPetBoxH - outH) / 2 + o.dy;
  const uint16_t* pal = dim ? g_petPalDim : g_petPal;
  for (int y = 0; y < outH; y++) {
    const uint8_t* srow = g_petIdx + static_cast<size_t>(y * den / num) * w;
    uint16_t* drow = dst + (y0 + y) * cfg::kPanelW + x0;
    for (int x = 0; x < outW; x++) drow[x] = pal[srow[g_petXMap[x]]];
  }
}

}  // namespace pet_view
