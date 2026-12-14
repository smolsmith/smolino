// smolino pet view — the pet pack on the canvas: which view is selected (the
// stored pet, the built-in sprout or the ASCII buddy), the frame player,
// and the scaled copy of the current frame into the pet box (app_config.h).
// Board code (PSRAM, Serial, TFT_eSprite); the pack format and player are in
// pet_pack.h; the stored pet's file is read by extras::petLoader().
//
// Contract F1 (2026-12-07): stored pets are the paid edition's. The free build's
// extras::petLoader() finds none, so it always shows the built-in sprout (below).
//
// Pet change contract P3 (2026-11-12): the pet on show is the one `pet use`
// stored on the board. It is read at boot; without one, or when it fails its
// checks, the view is the ASCII buddy (decision D6). A pack is drawn at the
// scale in its header (decision D2: the converter chooses it). The built-in
// test pack was taken out of the board image after board check B2 passed
// (2026-11-13); test_pack.h is now used by the host tests only.
//
// Contract BS (2026-12-05): the firmware image carries smolino's own character
// sprout (builtin/sprout.spk, read in flash). Without a usable stored pet the
// view is sprout; the buddy is drawn only when neither pack can be used (no
// frame buffer, both rejected). The choice is app::bootPetView /
// usablePetView / nextPetView (status_view.h, host-tested); the `pet` command
// cycles stored pet <-> sprout and never reaches the buddy.
//
// Two pack buffers of pet::kMaxPackBytes exist: one holds the stored pet, the
// other is the spare that a transfer receives into. adoptSpare() swaps them,
// so the pet on show stays valid until the new one has passed every check.
#pragma once
#include <stddef.h>
#include <stdint.h>

#include "canvas_select.h"

#include "extras.h"

#include "persona.h"
#include "status_view.h"

namespace pet_view {

// Allocates the buffers, checks the built-in sprout, reads the stored pet with
// `load` and checks it. Selects the stored pet when there is one, else sprout,
// else the buddy. Logs the outcome. `load` null (contract F1, extras::petLoader):
// no stored pet, and no pack buffers (spareBuffer() is null, transfers are refused).
void begin(extras::PetLoader load);

// Selects view `want`; a pack view that is not usable becomes
// app::usablePetView()'s choice. Restarts the player.
void select(app::PetView want);
void selectNext();                 // the `pet` command: app::nextPetView()

bool active();                     // a pack view is selected
bool storedOk();                   // a stored pet is loaded and passed its checks
bool builtinOk();                  // the built-in sprout passed its checks
const char* viewName();

// The buffer a transfer receives into (null when allocation failed) and its size.
uint8_t* spareBuffer();
size_t   bufferBytes();
// The spare buffer holds a checked pack of `len` bytes: it becomes the stored
// pet and is selected; the previous pet's buffer becomes the spare.
bool adoptSpare(size_t len);
// The stored pet was deleted: closes it; the view becomes sprout (else the buddy) if it was on show.
void dropStored();

// Call every loop while active(). `packState` is a pet pack state table slot:
// a Persona value, or app::scenePackState(scene). True when the frame to show
// changed.
bool update(int packState, uint32_t now);
void restart();                    // next update() starts the state over
int  frame();                      // frame shown, -1 when not active()
uint32_t lastDecodeUs();           // time of the last frame decode

// Draws the player's frame, scaled by the pack's scale, centred in the pet box
// and moved by the burn-in offset. `dim` draws at half brightness (sleep).
void draw(TFT_eSprite& canvas, app::Offset o, bool dim);

}  // namespace pet_view
