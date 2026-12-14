// smolino HAL: settings in the NVS partition, ESP-IDF calls only (contract L,
// docs/decisions/0008). Replaces the Arduino Preferences library with the same
// storage: one NVS namespace per Space, each value under its key with the same
// NVS type Preferences used, so values written by older firmware read back
// unchanged and older firmware reads ours.
//
//   Preferences (libraries/Preferences/src/Preferences.cpp in
//   framework-arduinoespressif32 4.30312.261024, Apache-2.0, read for behaviour
//   only): begin(name, readOnly) = nvs_open(name, NVS_READONLY|NVS_READWRITE)
//   (:42-44); end() = nvs_close; isKey = the key exists with any type;
//   getUChar = nvs_get_u8, the default on any error; putUChar = nvs_set_u8 then
//   nvs_commit (:129-136); putUShort = nvs_set_u16 (:163), putUInt =
//   nvs_set_u32 (:197), putString = nvs_set_str (:268).
//
// nvs_flash_init() is not done here: app_main does it before setup()
// (src/smolino_apps/idf_main.cpp), with the rule the Arduino core used (esp32-hal-misc.c:336-351).
#pragma once
#include <stddef.h>
#include <stdint.h>

#include <nvs.h>

namespace hal_nvs {

class Space {
 public:
  Space() = default;
  ~Space() { close(); }
  Space(const Space&) = delete;
  Space& operator=(const Space&) = delete;

  // False when the namespace cannot be opened (read-only: nothing was ever stored in it).
  bool open(const char* name, bool readOnly);
  void close();
  bool isOpen() const { return open_; }

  bool has(const char* key) const;   // any NVS type
  uint8_t  getU8(const char* key, uint8_t def) const;
  uint16_t getU16(const char* key, uint16_t def) const;
  uint32_t getU32(const char* key, uint32_t def) const;
  // Like Preferences::getBytes: the blob's length with a null `out` or `len` 0, else
  // the bytes copied; 0 when missing or longer than `len`.
  size_t   getBlob(const char* key, void* out, size_t len) const;
  // Like Preferences::getString(key, buf, len): copies the string with its terminator and
  // returns NVS's length (terminator included); 0 when missing or longer than `len`.
  size_t   getStr(const char* key, char* out, size_t len) const;

  // Each write is committed at once. False on a read-only space or an NVS error.
  bool setU8(const char* key, uint8_t v);
  bool setU16(const char* key, uint16_t v);
  bool setU32(const char* key, uint32_t v);
  bool setBlob(const char* key, const void* p, size_t len);
  bool setStr(const char* key, const char* s);

 private:
  bool commit(esp_err_t err);
  nvs_handle_t h_ = 0;
  bool open_ = false;
  bool readOnly_ = true;
};

}  // namespace hal_nvs
