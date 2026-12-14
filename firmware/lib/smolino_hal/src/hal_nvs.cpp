#include "hal_nvs.h"

namespace hal_nvs {

bool Space::open(const char* name, bool readOnly) {
  close();
  if (!name) return false;
  if (nvs_open(name, readOnly ? NVS_READONLY : NVS_READWRITE, &h_) != ESP_OK) return false;
  open_ = true;
  readOnly_ = readOnly;
  return true;
}

void Space::close() {
  if (!open_) return;
  nvs_close(h_);
  open_ = false;
}

bool Space::has(const char* key) const {
  nvs_type_t type;
  return open_ && key && nvs_find_key(h_, key, &type) == ESP_OK;
}

uint8_t Space::getU8(const char* key, uint8_t def) const {
  uint8_t v = def;
  if (open_ && key && nvs_get_u8(h_, key, &v) != ESP_OK) v = def;
  return v;
}

uint16_t Space::getU16(const char* key, uint16_t def) const {
  uint16_t v = def;
  if (open_ && key && nvs_get_u16(h_, key, &v) != ESP_OK) v = def;
  return v;
}

uint32_t Space::getU32(const char* key, uint32_t def) const {
  uint32_t v = def;
  if (open_ && key && nvs_get_u32(h_, key, &v) != ESP_OK) v = def;
  return v;
}

size_t Space::getBlob(const char* key, void* out, size_t len) const {
  if (!open_ || !key) return 0;
  size_t have = 0;
  if (nvs_get_blob(h_, key, nullptr, &have) != ESP_OK || have == 0) return 0;
  if (!out || len == 0) return have;   // Preferences::getBytes answers the length then
  if (have > len) return 0;
  return nvs_get_blob(h_, key, out, &have) == ESP_OK ? have : 0;
}

size_t Space::getStr(const char* key, char* out, size_t len) const {
  if (!open_ || !key || !out || len == 0) return 0;
  size_t have = 0;
  if (nvs_get_str(h_, key, nullptr, &have) != ESP_OK || have > len) return 0;
  return nvs_get_str(h_, key, out, &have) == ESP_OK ? have : 0;
}

bool Space::commit(esp_err_t err) { return err == ESP_OK && nvs_commit(h_) == ESP_OK; }

bool Space::setU8(const char* key, uint8_t v) {
  return open_ && !readOnly_ && key && commit(nvs_set_u8(h_, key, v));
}

bool Space::setU16(const char* key, uint16_t v) {
  return open_ && !readOnly_ && key && commit(nvs_set_u16(h_, key, v));
}

bool Space::setU32(const char* key, uint32_t v) {
  return open_ && !readOnly_ && key && commit(nvs_set_u32(h_, key, v));
}

bool Space::setBlob(const char* key, const void* p, size_t len) {
  return open_ && !readOnly_ && key && p && commit(nvs_set_blob(h_, key, p, len));
}

bool Space::setStr(const char* key, const char* s) {
  return open_ && !readOnly_ && key && s && commit(nvs_set_str(h_, key, s));
}

}  // namespace hal_nvs
