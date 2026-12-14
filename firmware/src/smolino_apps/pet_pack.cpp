// smolino pet pack — see pet_pack.h for the format and the rules.
#include "pet_pack.h"

#include <string.h>

namespace pet {

namespace {

constexpr int kIdleState = 1;        // persona order: sleep, idle, busy, attention, ...
constexpr int kBusyState = 2;
constexpr int kAttentionState = 3;

inline uint16_t rd16(const uint8_t* p) { return static_cast<uint16_t>(p[0] | (p[1] << 8)); }
inline uint32_t rd32(const uint8_t* p) {
  return static_cast<uint32_t>(p[0]) | (static_cast<uint32_t>(p[1]) << 8) |
         (static_cast<uint32_t>(p[2]) << 16) | (static_cast<uint32_t>(p[3]) << 24);
}

}  // namespace

const char* errorName(Error e) {
  switch (e) {
    case Error::kNone:       return "ok";
    case Error::kTooSmall:   return "too small";
    case Error::kTooLarge:   return "too large";
    case Error::kMagic:      return "magic";
    case Error::kVersion:    return "version";
    case Error::kSize:       return "size field";
    case Error::kCrc:        return "crc";
    case Error::kDims:       return "frame size";
    case Error::kScale:      return "scale";
    case Error::kFit:        return "does not fit the safe box";
    case Error::kPalette:    return "palette";
    case Error::kFrames:     return "frame count";
    case Error::kStates:     return "state count";
    case Error::kReserved:   return "reserved bytes";
    case Error::kStateTable: return "state table";
    case Error::kFrameTable: return "frame table";
    case Error::kFrameData:  return "frame data";
    case Error::kScratch:    return "scratch buffer";
  }
  return "?";
}

uint32_t crc32(uint32_t crc, const uint8_t* data, size_t len) {
  crc = ~crc;
  for (size_t i = 0; i < len; i++) {
    crc ^= data[i];
    for (int b = 0; b < 8; b++) crc = (crc >> 1) ^ (0xEDB88320u & (0u - (crc & 1u)));
  }
  return ~crc;
}

bool decodeRle(const uint8_t* data, size_t len, uint8_t* out, size_t pixels, unsigned paletteCount) {
  size_t in = 0, o = 0;
  while (in < len) {
    const uint8_t c = data[in++];
    if (c < 128) {
      const size_t n = static_cast<size_t>(c) + 1;
      if (n > len - in || n > pixels - o) return false;
      for (size_t i = 0; i < n; i++) {
        const uint8_t v = data[in + i];
        if (v >= paletteCount) return false;
        out[o + i] = v;
      }
      in += n;
      o += n;
    } else {
      const size_t n = static_cast<size_t>(c) - 126;
      if (in >= len || n > pixels - o) return false;
      const uint8_t v = data[in++];
      if (v >= paletteCount) return false;
      memset(out + o, v, n);
      o += n;
    }
  }
  return o == pixels;
}

Error Pack::open(const uint8_t* data, size_t len, uint8_t* scratch, size_t scratchLen) {
  close();
  if (!data || len < kHeaderBytes + kStateTableBytes) return Error::kTooSmall;
  if (len > kMaxPackBytes) return Error::kTooLarge;
  if (memcmp(data, "SPK1", 4) != 0) return Error::kMagic;
  const int version = rd16(data + 4);
  if (version != 1 && version != 2) return Error::kVersion;
  if (rd32(data + 16) != len) return Error::kSize;

  static const uint8_t kZero4[4] = {0, 0, 0, 0};
  uint32_t crc = crc32(0, data, 20);
  crc = crc32(crc, kZero4, 4);
  crc = crc32(crc, data + 24, len - 24);
  if (crc != rd32(data + 20)) return Error::kCrc;

  const int w = rd16(data + 6), h = rd16(data + 8);
  const int num = data[10], den = data[11];
  const int palette = rd16(data + 12), frames = rd16(data + 14);
  if (w < 1 || w > kMaxW || h < 1 || h > kMaxH) return Error::kDims;
  if (!scaleAllowed(num, den)) return Error::kScale;
  if (scaled(w, num, den) > kBoxW || scaled(h, num, den) > kBoxH) return Error::kFit;
  if (palette < 1 || palette > 256) return Error::kPalette;
  if (frames < 1 || frames > kMaxFrames) return Error::kFrames;
  const int states = version == 1 ? kStates : kStatesV2;
  if (data[24] != states) return Error::kStates;
  for (int i = 25; i < 32; i++)
    if (data[i] != 0) return Error::kReserved;

  const size_t paletteOff = kHeaderBytes + static_cast<size_t>(states) * 4;
  const size_t frameTableOff = paletteOff + static_cast<size_t>(palette) * 2;
  const size_t dataOff = frameTableOff + static_cast<size_t>(frames) * kFrameEntryBytes;
  if (dataOff > len) return Error::kTooSmall;

  for (int s = 0; s < states; s++) {
    const uint8_t* e = data + kHeaderBytes + s * 4;
    const int first = rd16(e), count = e[2];
    if (e[3] != 0) return Error::kStateTable;
    if (count == 0) {
      if (s == kIdleState || first != 0) return Error::kStateTable;
    } else if (first >= frames || count > frames - first) {
      return Error::kStateTable;
    }
  }

  const size_t pixels = static_cast<size_t>(w) * h;
  if (!scratch || scratchLen < pixels) return Error::kScratch;
  for (int f = 0; f < frames; f++) {
    const uint8_t* e = data + frameTableOff + static_cast<size_t>(f) * kFrameEntryBytes;
    const uint32_t off = rd32(e), flen = rd32(e + 4);
    const uint16_t ms = rd16(e + 8);
    if (rd16(e + 10) != 0 || ms < kMinFrameMs || ms > kMaxFrameMs) return Error::kFrameTable;
    if (off < dataOff || off > len || flen == 0 || flen > len - off) return Error::kFrameTable;
    if (!decodeRle(data + off, flen, scratch, pixels, static_cast<unsigned>(palette)))
      return Error::kFrameData;
  }

  data_ = data;
  len_ = len;
  w_ = w; h_ = h; num_ = num; den_ = den; palette_ = palette; frames_ = frames;
  version_ = version;
  states_ = states;
  paletteOff_ = paletteOff;
  frameTableOff_ = frameTableOff;
  return Error::kNone;
}

bool Pack::stateInPack(int state) const {
  if (!data_ || state < 0 || state >= states_) return false;
  return data_[kHeaderBytes + state * 4 + 2] != 0;
}

int Pack::resolve(int state) const {
  if (stateInPack(state)) return state;
  int standIn = kIdleState;
  if (state == kStThinking || state == kStSubagent || state == kStCompact) standIn = kBusyState;
  if (state == kStPermission || state == kStNotify) standIn = kAttentionState;
  return stateInPack(standIn) ? standIn : kIdleState;
}

int Pack::stateFirst(int state) const {
  if (!data_) return 0;
  return rd16(data_ + kHeaderBytes + resolve(state) * 4);
}

int Pack::stateCount(int state) const {
  if (!data_) return 0;
  return data_[kHeaderBytes + resolve(state) * 4 + 2];
}

uint16_t Pack::color(int index) const {
  if (!data_ || index < 0 || index >= palette_) return 0;
  return rd16(data_ + paletteOff_ + static_cast<size_t>(index) * 2);
}

uint16_t Pack::frameMs(int frame) const {
  if (!data_ || frame < 0 || frame >= frames_) return kMaxFrameMs;
  return rd16(data_ + frameTableOff_ + static_cast<size_t>(frame) * kFrameEntryBytes + 8);
}

bool Pack::decode(int frame, uint8_t* out, size_t outLen) const {
  const size_t pixels = static_cast<size_t>(w_) * h_;
  if (!data_ || !out || frame < 0 || frame >= frames_ || outLen < pixels) return false;
  const uint8_t* e = data_ + frameTableOff_ + static_cast<size_t>(frame) * kFrameEntryBytes;
  return decodeRle(data_ + rd32(e), rd32(e + 4), out, pixels, static_cast<unsigned>(palette_));
}

bool Player::update(const Pack& pack, int state, uint32_t now) {
  if (!pack.ok()) return false;
  state = pack.resolve(state);
  if (!started_ || state != state_) {
    started_ = true;
    state_ = state;
    step_ = 0;
    sinceMs_ = now;
    frame_ = pack.stateFirst(state);
    return true;
  }
  const int count = pack.stateCount(state);
  if (count <= 1) return false;
  bool changed = false;
  // Catch up at most one loop of the state, so a long stall cannot spin here.
  for (int guard = 0; guard < count; guard++) {
    const uint32_t ms = pack.frameMs(pack.stateFirst(state) + step_);
    if (static_cast<uint32_t>(now - sinceMs_) < ms) break;
    sinceMs_ += ms;
    step_ = (step_ + 1) % count;
    changed = true;
  }
  if (changed && static_cast<uint32_t>(now - sinceMs_) >= pack.frameMs(pack.stateFirst(state) + step_))
    sinceMs_ = now;   // still behind after one loop: drop the backlog
  frame_ = pack.stateFirst(state) + step_;
  return changed;
}

}  // namespace pet
