// Contract L T5 (host): the Preferences shim for upstream src/stats.h
// (src/smolino_apps/shim_idf/Preferences.h) on hal_nvs::Space, against a type-strict fake
// NVS (nvs.h in this folder). What the Arduino firmware stored must read back unchanged
// and the shim must store with the same NVS types (Preferences.cpp, Apache-2.0, read for
// behaviour only; line numbers in the shim's header).
//   P1  putBool stores a u8 1 / 0; getBool is "u8 == 1" (a stored 2 reads false)
//   P2  putUChar / putUShort / putUInt store u8 / u16 / u32; reading with another width
//       gives the default (no type mixing), the "buddy"/"species" u8 the Arduino build
//       wrote reads back
//   P3  putBytes / getBytes: exact size; a short buffer or a missing key gives 0;
//       putBytes with length 0 stores nothing
//   P4  putString / getString: returns NVS's length with the terminator; short buffer 0
//   P5  begin twice is refused; read-only begin of a missing namespace fails and every
//       get gives its default; writes on a read-only space store nothing
// Forbidden: a value stored with another NVS type than the Arduino library used.
#include <unity.h>

#include "nvs.h"
#include "../../lib/smolino_hal/src/hal_nvs.cpp"
#include "../../src/smolino_apps/shim_idf/Preferences.h"

void setUp() { fake_nvs::reset(); }
void tearDown() {}

namespace {

nvs_type_t typeOf(const char* ns, const char* key) {
  return fake_nvs::store()[ns][key].type;
}

void test_P1_bool_is_u8() {
  Preferences p;
  TEST_ASSERT_TRUE(p.begin("buddy", false));
  TEST_ASSERT_EQUAL_UINT(1, p.putBool("s_snd", true));
  TEST_ASSERT_EQUAL_UINT(1, p.putBool("s_bt", false));
  TEST_ASSERT_EQUAL_INT(NVS_TYPE_U8, typeOf("buddy", "s_snd"));
  TEST_ASSERT_EQUAL_UINT8(1, fake_nvs::store()["buddy"]["s_snd"].bytes[0]);
  TEST_ASSERT_EQUAL_UINT8(0, fake_nvs::store()["buddy"]["s_bt"].bytes[0]);
  TEST_ASSERT_TRUE(p.getBool("s_snd", false));
  TEST_ASSERT_FALSE(p.getBool("s_bt", true));
  p.putUChar("s_led", 2);
  TEST_ASSERT_FALSE(p.getBool("s_led", true));   // Arduino: getUChar(...) == 1
  TEST_ASSERT_TRUE(p.getBool("missing", true));
  p.end();
}

void test_P2_integer_widths() {
  {
    // As the Arduino build left it: "buddy"/"species" u8 (0008 §1.5), "nap" u32, "appr" u16.
    nvs_handle_t h;
    nvs_open("buddy", NVS_READWRITE, &h);
    nvs_set_u8(h, "species", 4);
    nvs_set_u32(h, "nap", 123456);
    nvs_set_u16(h, "appr", 77);
    nvs_close(h);
  }
  Preferences p;
  TEST_ASSERT_TRUE(p.begin("buddy", true));
  TEST_ASSERT_EQUAL_UINT8(4, p.getUChar("species", 0xFF));
  TEST_ASSERT_EQUAL_UINT32(123456, p.getUInt("nap", 0));
  TEST_ASSERT_EQUAL_UINT16(77, p.getUShort("appr", 0));
  TEST_ASSERT_EQUAL_UINT16(9, p.getUShort("species", 9));   // u8 entry, u16 read: default
  TEST_ASSERT_EQUAL_UINT8(5, p.getUChar("nap", 5));
  p.end();
  TEST_ASSERT_TRUE(p.begin("buddy", false));
  TEST_ASSERT_EQUAL_UINT(1, p.putUChar("lvl", 3));
  TEST_ASSERT_EQUAL_UINT(2, p.putUShort("deny", 8));
  TEST_ASSERT_EQUAL_UINT(4, p.putUInt("tok", 150000));
  TEST_ASSERT_EQUAL_INT(NVS_TYPE_U8, typeOf("buddy", "lvl"));
  TEST_ASSERT_EQUAL_INT(NVS_TYPE_U16, typeOf("buddy", "deny"));
  TEST_ASSERT_EQUAL_INT(NVS_TYPE_U32, typeOf("buddy", "tok"));
  p.end();
}

void test_P3_bytes() {
  Preferences p;
  p.begin("buddy", false);
  uint16_t vel[8] = {1, 2, 3, 4, 5, 6, 7, 8};
  TEST_ASSERT_EQUAL_UINT(sizeof(vel), p.putBytes("vel", vel, sizeof(vel)));
  TEST_ASSERT_EQUAL_INT(NVS_TYPE_BLOB, typeOf("buddy", "vel"));
  uint16_t back[8] = {};
  TEST_ASSERT_EQUAL_UINT(sizeof(back), p.getBytes("vel", back, sizeof(back)));
  TEST_ASSERT_EQUAL_UINT16_ARRAY(vel, back, 8);
  uint16_t small[4] = {};
  TEST_ASSERT_EQUAL_UINT(0, p.getBytes("vel", small, sizeof(small)));
  TEST_ASSERT_EQUAL_UINT(0, p.getBytes("none", back, sizeof(back)));
  TEST_ASSERT_EQUAL_UINT(0, p.putBytes("empty", vel, 0));
  TEST_ASSERT_TRUE(fake_nvs::store()["buddy"].find("empty") == fake_nvs::store()["buddy"].end());
  p.end();
}

void test_P4_strings() {
  Preferences p;
  p.begin("buddy", false);
  TEST_ASSERT_EQUAL_UINT(5, p.putString("petname", "sprou"));
  TEST_ASSERT_EQUAL_INT(NVS_TYPE_STR, typeOf("buddy", "petname"));
  char buf[16] = {};
  TEST_ASSERT_EQUAL_UINT(6, p.getString("petname", buf, sizeof(buf)));
  TEST_ASSERT_EQUAL_STRING("sprou", buf);
  char tiny[3] = {};
  TEST_ASSERT_EQUAL_UINT(0, p.getString("petname", tiny, sizeof(tiny)));
  TEST_ASSERT_EQUAL_UINT(0, p.getString("owner", buf, sizeof(buf)));
  p.end();
}

void test_P5_open_rules() {
  Preferences p;
  TEST_ASSERT_FALSE(p.begin("buddy", true));      // nothing stored yet
  TEST_ASSERT_EQUAL_UINT8(0xFF, p.getUChar("species", 0xFF));
  TEST_ASSERT_TRUE(p.getBool("s_snd", true));
  TEST_ASSERT_TRUE(p.begin("buddy", false));
  TEST_ASSERT_FALSE(p.begin("buddy", false));     // already begun
  p.putUChar("species", 1);
  p.end();
  TEST_ASSERT_TRUE(p.begin("buddy", true));
  TEST_ASSERT_EQUAL_UINT(0, p.putUChar("species", 7));   // read-only: nothing stored
  TEST_ASSERT_EQUAL_UINT8(1, p.getUChar("species", 0xFF));
  p.end();
}

}  // namespace

int main(int, char**) {
  UNITY_BEGIN();
  RUN_TEST(test_P1_bool_is_u8);
  RUN_TEST(test_P2_integer_widths);
  RUN_TEST(test_P3_bytes);
  RUN_TEST(test_P4_strings);
  RUN_TEST(test_P5_open_rules);
  return UNITY_END();
}
