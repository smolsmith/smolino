// Host stand-in for ESP-IDF <nvs.h>, only for test_prefs_shim (contract L T5). Keeps
// entries per namespace and key with their NVS type, and refuses a get of another type,
// as NVS does (it looks an entry up by namespace, key and type). Only the calls
// lib/smolino_hal/src/hal_nvs.cpp makes are here; names and signatures follow
// components/nvs_flash/include/nvs.h of IDF v5.5.5. Test code, never on the board.
#pragma once
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#include <map>
#include <string>
#include <vector>

typedef int esp_err_t;
typedef uint32_t nvs_handle_t;
#define ESP_OK 0
#define ESP_FAIL -1
#define ESP_ERR_NVS_NOT_FOUND 0x1102
#define ESP_ERR_NVS_READ_ONLY 0x1104
#define ESP_ERR_NVS_INVALID_LENGTH 0x110c

typedef enum { NVS_READONLY, NVS_READWRITE } nvs_open_mode_t;
typedef enum {
  NVS_TYPE_U8 = 0x01,
  NVS_TYPE_U16 = 0x02,
  NVS_TYPE_U32 = 0x04,
  NVS_TYPE_STR = 0x21,
  NVS_TYPE_BLOB = 0x42,
  NVS_TYPE_ANY = 0xff
} nvs_type_t;

namespace fake_nvs {
struct Entry {
  nvs_type_t type;
  std::vector<uint8_t> bytes;
};
struct Handle {
  std::string ns;
  bool readOnly;
};
inline std::map<std::string, std::map<std::string, Entry>>& store() {
  static std::map<std::string, std::map<std::string, Entry>> s;
  return s;
}
inline std::map<nvs_handle_t, Handle>& handles() {
  static std::map<nvs_handle_t, Handle> h;
  return h;
}
inline int& commits() {
  static int c = 0;
  return c;
}
inline Entry* find(nvs_handle_t h, const char* key) {
  auto hi = handles().find(h);
  if (hi == handles().end()) return nullptr;
  auto ni = store().find(hi->second.ns);
  if (ni == store().end()) return nullptr;
  auto ki = ni->second.find(key);
  return ki == ni->second.end() ? nullptr : &ki->second;
}
inline esp_err_t set(nvs_handle_t h, const char* key, nvs_type_t t, const void* p, size_t n) {
  auto hi = handles().find(h);
  if (hi == handles().end()) return ESP_FAIL;
  if (hi->second.readOnly) return ESP_ERR_NVS_READ_ONLY;
  const uint8_t* b = static_cast<const uint8_t*>(p);
  store()[hi->second.ns][key] = Entry{t, std::vector<uint8_t>(b, b + n)};
  return ESP_OK;
}
template <typename T>
esp_err_t getInt(nvs_handle_t h, const char* key, nvs_type_t t, T* out) {
  Entry* e = find(h, key);
  if (!e || e->type != t) return ESP_ERR_NVS_NOT_FOUND;
  memcpy(out, e->bytes.data(), sizeof(T));
  return ESP_OK;
}
inline esp_err_t getVar(nvs_handle_t h, const char* key, nvs_type_t t, void* out, size_t* len) {
  Entry* e = find(h, key);
  if (!e || e->type != t) return ESP_ERR_NVS_NOT_FOUND;
  if (!out) {
    *len = e->bytes.size();
    return ESP_OK;
  }
  if (*len < e->bytes.size()) return ESP_ERR_NVS_INVALID_LENGTH;
  memcpy(out, e->bytes.data(), e->bytes.size());
  *len = e->bytes.size();
  return ESP_OK;
}
inline void reset() {
  store().clear();
  handles().clear();
  commits() = 0;
}
}  // namespace fake_nvs

inline esp_err_t nvs_open(const char* ns, nvs_open_mode_t mode, nvs_handle_t* out) {
  static nvs_handle_t next = 1;
  if (mode == NVS_READONLY && fake_nvs::store().find(ns) == fake_nvs::store().end()) return ESP_ERR_NVS_NOT_FOUND;
  if (mode == NVS_READWRITE) fake_nvs::store()[ns];
  *out = next++;
  fake_nvs::handles()[*out] = fake_nvs::Handle{ns, mode == NVS_READONLY};
  return ESP_OK;
}
inline void nvs_close(nvs_handle_t h) { fake_nvs::handles().erase(h); }
inline esp_err_t nvs_commit(nvs_handle_t) {
  fake_nvs::commits()++;
  return ESP_OK;
}
inline esp_err_t nvs_find_key(nvs_handle_t h, const char* key, nvs_type_t* type) {
  fake_nvs::Entry* e = fake_nvs::find(h, key);
  if (!e) return ESP_ERR_NVS_NOT_FOUND;
  if (type) *type = e->type;
  return ESP_OK;
}
inline esp_err_t nvs_set_u8(nvs_handle_t h, const char* k, uint8_t v) { return fake_nvs::set(h, k, NVS_TYPE_U8, &v, 1); }
inline esp_err_t nvs_set_u16(nvs_handle_t h, const char* k, uint16_t v) { return fake_nvs::set(h, k, NVS_TYPE_U16, &v, 2); }
inline esp_err_t nvs_set_u32(nvs_handle_t h, const char* k, uint32_t v) { return fake_nvs::set(h, k, NVS_TYPE_U32, &v, 4); }
inline esp_err_t nvs_set_str(nvs_handle_t h, const char* k, const char* s) {
  return fake_nvs::set(h, k, NVS_TYPE_STR, s, strlen(s) + 1);
}
inline esp_err_t nvs_set_blob(nvs_handle_t h, const char* k, const void* p, size_t n) {
  return fake_nvs::set(h, k, NVS_TYPE_BLOB, p, n);
}
inline esp_err_t nvs_get_u8(nvs_handle_t h, const char* k, uint8_t* v) { return fake_nvs::getInt(h, k, NVS_TYPE_U8, v); }
inline esp_err_t nvs_get_u16(nvs_handle_t h, const char* k, uint16_t* v) { return fake_nvs::getInt(h, k, NVS_TYPE_U16, v); }
inline esp_err_t nvs_get_u32(nvs_handle_t h, const char* k, uint32_t* v) { return fake_nvs::getInt(h, k, NVS_TYPE_U32, v); }
inline esp_err_t nvs_get_str(nvs_handle_t h, const char* k, char* out, size_t* len) {
  return fake_nvs::getVar(h, k, NVS_TYPE_STR, out, len);
}
inline esp_err_t nvs_get_blob(nvs_handle_t h, const char* k, void* out, size_t* len) {
  return fake_nvs::getVar(h, k, NVS_TYPE_BLOB, out, len);
}
