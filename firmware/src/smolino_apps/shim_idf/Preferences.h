// smolino shim, env amoled216-m3 (ESP-IDF; contract L stage B, docs/decisions/0008 T5):
// the part of the Preferences API that upstream src/stats.h uses, unchanged, on top of
// hal_nvs::Space. [env:amoled216-m3] has this directory on the include path.
//
// Same NVS storage as the Arduino library, so the "buddy" namespace written by the
// Arduino firmware (species, stats, settings) reads back unchanged and the other way
// round. Behaviour from libraries/Preferences/src/Preferences.cpp in
// framework-arduinoespressif32 4.30312.261024 (Apache-2.0, read for behaviour only per
// 0008 Q9; no code taken):
//   begin(): false when already begun or nvs_open fails (:30-52); end() closes (:54-60);
//   putBool/getBool store a u8 1 or 0, getBool is "u8 == 1" (:260-262, :472-474);
//   putUChar/UShort/UInt/String/Bytes = nvs_set_u8/u16/u32/str/blob then nvs_commit,
//   returning the stored size or 0 (:125, :159, :193, :264-279, :285-300; putBytes with
//   len 0 stores nothing); get* return the default on any error, getBytes and getString
//   as hal_nvs::Space::getBlob / getStr (hal_nvs.h).
// Methods stats.h does not call are left out on purpose.
#pragma once
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#include "hal_nvs.h"

class Preferences {
 public:
  bool begin(const char* name, bool readOnly = false) {
    if (space_.isOpen()) return false;
    return space_.open(name, readOnly);
  }
  void end() { space_.close(); }

  uint8_t getUChar(const char* key, uint8_t def = 0) { return space_.getU8(key, def); }
  uint16_t getUShort(const char* key, uint16_t def = 0) { return space_.getU16(key, def); }
  uint32_t getUInt(const char* key, uint32_t def = 0) { return space_.getU32(key, def); }
  bool getBool(const char* key, bool def = false) { return space_.getU8(key, def ? 1 : 0) == 1; }
  size_t getBytes(const char* key, void* buf, size_t maxLen) { return space_.getBlob(key, buf, maxLen); }
  size_t getString(const char* key, char* buf, size_t maxLen) { return space_.getStr(key, buf, maxLen); }

  size_t putUChar(const char* key, uint8_t v) { return space_.setU8(key, v) ? 1 : 0; }
  size_t putUShort(const char* key, uint16_t v) { return space_.setU16(key, v) ? 2 : 0; }
  size_t putUInt(const char* key, uint32_t v) { return space_.setU32(key, v) ? 4 : 0; }
  size_t putBool(const char* key, bool v) { return putUChar(key, v ? 1 : 0); }
  size_t putBytes(const char* key, const void* p, size_t len) {
    if (len == 0) return 0;
    return space_.setBlob(key, p, len) ? len : 0;
  }
  size_t putString(const char* key, const char* s) {
    return (s && space_.setStr(key, s)) ? strlen(s) : 0;
  }

 private:
  hal_nvs::Space space_;
};
