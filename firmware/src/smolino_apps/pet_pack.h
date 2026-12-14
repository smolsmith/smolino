// smolino pet pack (.spk) — parser, RLE decoder and frame player, plain C++
// (no Arduino), host-tested in test/test_pet_pack (pet change contract,
// approved 2026-11-11, step P1).
//
// A pack is one character: a palette, RLE-compressed indexed frames already
// composited on black, and for each persona a run of frames with per-frame
// times. It is made on the PC; the board only reads it. Every multi-byte
// field is little-endian.
//
//   offset size  field
//   0      4     magic "SPK1"
//   4      2     version: 1, or 2 (contract H step 5, 2026-11-16)
//   6      2     frame width  w, 1..kMaxW (source pixels)
//   8      2     frame height h, 1..kMaxH
//   10     1     scale numerator    \ 1/1, 3/2 or 2/1; the scaled frame
//   11     1     scale denominator  / must fit kBoxW x kBoxH
//   12     2     palette entries P, 1..256
//   14     2     frames F, 1..kMaxFrames
//   16     4     total size in bytes (must equal the buffer length)
//   20     4     CRC-32 (zlib polynomial) of the whole pack with these 4 bytes as zero
//   24     1     states S: 7 (kStates) in version 1, 12 (kStatesV2) in version 2
//   25     7     reserved, zero
//   32     S*4   state table, persona order sleep, idle, busy, attention,
//                celebrate, dizzy, heart, then in version 2 the scenes that
//                have no persona of their own: thinking, subagent, compact,
//                permission, notify. Each: u16 first frame, u8 count, u8 zero.
//                count 0 = state not in the pack; idle needs >= 1.
//                States may share frames.
//                A state that is not in the pack is drawn by another one
//                (Pack::resolve): thinking, subagent, compact -> busy;
//                permission, notify -> attention; then, like every missing
//                state, -> idle. A version 1 pack has none of the five, so it
//                is drawn exactly as before.
//   32+S*4 P*2   palette, RGB565
//   ..     F*12  frame table: u32 offset from pack start, u32 length,
//                u16 duration ms (kMinFrameMs..kMaxFrameMs), u16 zero
//   ..           frame data
//
// Frame data (RLE over the w*h palette indexes, row by row, runs may cross rows):
//   control c < 128  : the next c + 1 bytes are indexes
//   control c >= 128 : the next byte is one index, repeated c - 126 times (2..129)
// A frame must decode to exactly w*h indexes, use exactly its length, and
// every index must be < P.
//
// Pack::open() checks all of the above, including a trial decode of every
// frame, before it reports success: a pack that opened cannot fail later.
#pragma once
#include <stddef.h>
#include <stdint.h>

#include "app_config.h"

namespace pet {

constexpr int      kStates     = 7;    // version 1, and the first seven of version 2
constexpr int      kStatesV2   = 12;
constexpr int      kPackVersionMax = 2;   // told to the PC in the hello answer ("pack=2")
// State table slots after the seven personas (version 2 only).
enum : int { kStThinking = kStates, kStSubagent, kStCompact, kStPermission, kStNotify };
static_assert(kStNotify + 1 == kStatesV2, "one slot per extra state");
constexpr int      kMaxW       = 256;
constexpr int      kMaxH       = 256;
constexpr int      kMaxFrames  = 128;
// Format floor only. The PC converter writes nothing below 80 ms
// (daemon/src/pet/convert.ts MIN_OUTPUT_FRAME_MS); a shorter frame is shown late.
// Its reason is one board reading at 1.5x, 2026-11-11: compose 34.8 ms + push 37.9 ms
// = 72.7 ms per frame. That reading is written down only in the comment at
// MIN_OUTPUT_FRAME_MS (smolino root 7c4a60e); there is no docs/results entry for it.
// Full-frame push alone: 36.85 ms (docs/decisions/0002-render-path.md).
constexpr uint16_t kMinFrameMs = 50;
constexpr uint16_t kMaxFrameMs = 60000;
constexpr size_t   kMaxPackBytes = 1024 * 1024;   // contract: 1 MiB per pack
constexpr size_t   kHeaderBytes = 32;
constexpr size_t   kStateTableBytes = kStates * 4;       // version 1; version 2 has kStatesV2 * 4
constexpr size_t   kFrameEntryBytes = 12;
constexpr size_t   kScratchBytes = static_cast<size_t>(kMaxW) * kMaxH;

// Largest picture that keeps the burn-in shift out of the corner squares
// (same band as the app_config.h ink box).
constexpr int kBoxW = cfg::kPetBoxW;
constexpr int kBoxH = cfg::kPetBoxH;

enum class Error : uint8_t {
  kNone, kTooSmall, kTooLarge, kMagic, kVersion, kSize, kCrc, kDims, kScale, kFit,
  kPalette, kFrames, kStates, kReserved, kStateTable, kFrameTable, kFrameData, kScratch,
};
const char* errorName(Error e);

// CRC-32 (zlib). crc32(0, ...) starts a new checksum; pass the result back to continue.
uint32_t crc32(uint32_t crc, const uint8_t* data, size_t len);

// Decodes one RLE frame into out[0..pixels). Returns false (out contents then
// undefined, but never written outside out[0..pixels)) unless the data is
// exactly `len` bytes for exactly `pixels` indexes, all < paletteCount.
bool decodeRle(const uint8_t* data, size_t len, uint8_t* out, size_t pixels, unsigned paletteCount);

class Pack {
 public:
  // Checks `data[0..len)` and, on success, keeps the pointer (the caller keeps
  // the buffer alive and unchanged). `scratch` needs w*h bytes for the trial
  // decode; kScratchBytes always suffices. On failure the pack is closed.
  Error open(const uint8_t* data, size_t len, uint8_t* scratch, size_t scratchLen);
  void close() { data_ = nullptr; }
  bool ok() const { return data_ != nullptr; }

  int width() const { return w_; }
  int height() const { return h_; }
  int scaleNum() const { return num_; }
  int scaleDen() const { return den_; }
  int frames() const { return frames_; }
  int paletteCount() const { return palette_; }
  size_t size() const { return len_; }

  int version() const { return version_; }
  int states() const { return states_; }   // 7 or 12
  // The state whose frames draw `state`: itself when it is in the pack, else
  // its stand-in (see the format notes), else idle. Out of range -> idle.
  int resolve(int state) const;
  // Frames of resolve(state).
  int stateFirst(int state) const;
  int stateCount(int state) const;
  bool stateInPack(int state) const;       // has frames of its own

  uint16_t color(int index) const;        // RGB565; index >= paletteCount() -> 0 (black)
  uint16_t frameMs(int frame) const;      // frame out of range -> kMaxFrameMs
  // Decodes frame `frame` into out[0..width()*height()). False only for a bad argument.
  bool decode(int frame, uint8_t* out, size_t outLen) const;

 private:
  const uint8_t* data_ = nullptr;
  size_t len_ = 0;
  int w_ = 0, h_ = 0, num_ = 1, den_ = 1, palette_ = 0, frames_ = 0;
  int version_ = 0, states_ = 0;
  size_t paletteOff_ = 0, frameTableOff_ = 0;
};

// Scaled size of one dimension: floor(v * num / den).
constexpr int scaled(int v, int num, int den) { return v * num / den; }
// Half brightness of an RGB565 colour (each channel halved). Used for the
// sleep persona, whose picture is otherwise the still idle frame.
constexpr uint16_t dim565(uint16_t c) { return static_cast<uint16_t>((c >> 1) & 0x7BEF); }
// True for the three allowed scales.
constexpr bool scaleAllowed(int num, int den) {
  return (num == 1 && den == 1) || (num == 3 && den == 2) || (num == 2 && den == 1);
}

// Which frame to show. Times are millis() values; unsigned differences, wrap-safe.
class Player {
 public:
  // Call every loop. Returns true when the frame to show changed (also on the
  // first call and when the state changed: a new state starts at its frame 0).
  // Two states that the pack draws with the same frames (resolve()) count as
  // one: going from thinking to working in a pack without pictures for them
  // does not start the busy animation over.
  bool update(const Pack& pack, int state, uint32_t now);
  int frame() const { return frame_; }   // absolute frame index in the pack
  void reset() { started_ = false; }     // next update() starts over

 private:
  bool     started_ = false;
  int      state_ = -1;
  int      step_ = 0;      // index inside the state's run
  int      frame_ = 0;
  uint32_t sinceMs_ = 0;
};

}  // namespace pet
