#include "ble_bridge.h"
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLESecurity.h>
#include <BLE2902.h>
#include <Arduino.h>
#include <string.h>
#if defined(CONFIG_NIMBLE_ENABLED)  // defined by sdkconfig.h via BLEDevice.h
#include <host/ble_store.h>         // ble_store_clear, ble_store_util_count
#endif

// Nordic UART Service UUIDs — every BLE serial example uses these, so
// existing tools (nRF Connect, bluefy, Web Bluetooth examples) can talk to
// us without custom UUIDs.
#define NUS_SERVICE_UUID "6e400001-b5a3-f393-e0a9-e50e24dcca9e"
#define NUS_RX_UUID      "6e400002-b5a3-f393-e0a9-e50e24dcca9e"
#define NUS_TX_UUID      "6e400003-b5a3-f393-e0a9-e50e24dcca9e"

// Incoming bytes are buffered in a simple ring for bleRead()/bleAvailable().
// Sized to hold a transcript snapshot JSON plus headroom; the GATT layer
// will flow-control if we fall behind.
static const size_t RX_CAP = 2048;
static uint8_t  rxBuf[RX_CAP];
static volatile size_t rxHead = 0;
static volatile size_t rxTail = 0;

static BLEServer*         server = nullptr;
static BLECharacteristic* txChar = nullptr;
static BLECharacteristic* rxChar = nullptr;
static volatile bool      connected = false;
static volatile bool      secure = false;
static volatile uint32_t  passkey = 0;
static volatile uint16_t  mtu = 23;

#if defined(CONFIG_NIMBLE_ENABLED)
// RX gate. rxFlushReq is shared by two tasks: set by NimBLE host-task callbacks
// (disconnect, auth failure), consumed only by the loop task in bleAvailable()/
// bleRead(), which alone moves rxTail (the ring stays single-producer/single-
// consumer, so no lock). volatile forces a real load/store on every access; the
// Xtensa GCC default -mserialize-volatile adds MEMW before volatile accesses
// (gcc.gnu.org/onlinedocs/gcc/Xtensa-Options.html), and a bool store is a single
// byte write [assumption: default toolchain flags]. A lost race only flushes
// later; secure is cleared before the request, so no unsecured byte is kept.
// rxDropped is touched by the host task only (onWrite, onDisconnect).
static volatile bool     rxFlushReq = false;
static volatile uint32_t rxDropped  = 0;
static void rxFlushIfRequested() {
  if (rxFlushReq) { rxFlushReq = false; rxTail = rxHead; }
}
#endif

static void rxPush(const uint8_t* p, size_t n) {
  for (size_t i = 0; i < n; i++) {
    size_t next = (rxHead + 1) % RX_CAP;
    if (next == rxTail) return;  // full — drop (upstream should keep up)
    rxBuf[rxHead] = p[i];
    rxHead = next;
  }
}

class RxCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* c) override {
    // std::string on core 2.x, String on core 3.x: both have length()/c_str().
    auto v = c->getValue();
#if defined(CONFIG_NIMBLE_ENABLED)
    // *_ENC flags also admit encrypted-but-unauthenticated links: keep bytes
    // only after onAuthenticationComplete() marked the link secure (MITM).
    if (!v.length()) return;
    if (!secure) {
      if (rxDropped == 0) Serial.println("[ble] rx dropped (not secure)");
      rxDropped += v.length();
      return;
    }
    rxPush((const uint8_t*)v.c_str(), v.length());
#else
    if (v.length()) rxPush((const uint8_t*)v.c_str(), v.length());
#endif
  }
};

class ServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer* s) override {
    connected = true;
    Serial.println("[ble] connected");
  }
  void onDisconnect(BLEServer* s) override {
    connected = false;
    secure = false;
    passkey = 0;
    mtu = 23;
#if defined(CONFIG_NIMBLE_ENABLED)
    rxFlushReq = true;  // after secure = false (see RX gate above)
    if (rxDropped) Serial.printf("[ble] rx dropped total=%lu\n", (unsigned long)rxDropped);
    rxDropped = 0;
#endif
    Serial.println("[ble] disconnected");
    // Restart advertising so the next client can find us.
    BLEDevice::startAdvertising();
  }
#if defined(CONFIG_NIMBLE_ENABLED)
  // NimBLE signature (BLEServer.h, NimBLE declarations; called from
  // BLE_GAP_EVENT_MTU with the negotiated ATT MTU).
  void onMtuChanged(BLEServer*, ble_gap_conn_desc*, uint16_t value) override {
    mtu = value;
    Serial.printf("[ble] mtu=%u\n", mtu);
  }
#else
  void onMtuChanged(BLEServer*, esp_ble_gatts_cb_param_t* param) override {
    mtu = param->mtu.mtu;
    Serial.printf("[ble] mtu=%u\n", mtu);
  }
#endif
};

// LE Secure Connections, passkey-entry: we are DisplayOnly, the central
// is KeyboardOnly. The stack picks a random 6-digit passkey, calls
// onPassKeyNotify here, and the user types it on the desktop. main.cpp
// polls blePasskey() to render it.
class SecCallbacks : public BLESecurityCallbacks {
  uint32_t onPassKeyRequest() override { return 0; }
  bool onConfirmPIN(uint32_t) override { return false; }
  bool onSecurityRequest() override { return true; }
  void onPassKeyNotify(uint32_t pk) override {
    passkey = pk;
    Serial.printf("[ble] passkey %06lu\n", (unsigned long)pk);
  }
#if defined(CONFIG_NIMBLE_ENABLED)
  // NimBLE: called on BLE_GAP_EVENT_ENC_CHANGE for success AND failure
  // (status = 0 or a BLE_HS_* code). The one-argument overload only fires on
  // success, so this one is needed to keep "disconnect on failure".
  // An encrypted but unauthenticated (no MITM) link is treated as a failure.
  void onAuthenticationComplete(ble_gap_conn_desc* desc, int status) override {
    passkey = 0;
    // Defensive: the wrapper passes &local desc (BLE/BLEServer.cpp:791,1013).
    if (!desc) { secure = false; rxFlushReq = true; return; }
    const bool ok = status == 0 && desc->sec_state.encrypted && desc->sec_state.authenticated;
    secure = ok;
    if (!ok) rxFlushReq = true;  // after secure = false
    Serial.printf("[ble] auth %s status=0x%x enc=%u authn=%u bond=%u key=%u\n", ok ? "ok" : "FAIL",
                  (unsigned)status, desc->sec_state.encrypted, desc->sec_state.authenticated,
                  desc->sec_state.bonded, desc->sec_state.key_size);
    if (!ok && server) server->disconnect(desc->conn_handle);
  }
#else
  void onAuthenticationComplete(esp_ble_auth_cmpl_t cmpl) override {
    passkey = 0;
    secure = cmpl.success;
    Serial.printf("[ble] auth %s\n", cmpl.success ? "ok" : "FAIL");
    if (!cmpl.success && server) server->disconnect(server->getConnId());
  }
#endif
};

void bleInit(const char* deviceName) {
  BLEDevice::init(deviceName);
  // Request the biggest MTU we can get. macOS negotiates to 185 typically.
  BLEDevice::setMTU(517);

#if !defined(CONFIG_NIMBLE_ENABLED)
  // Bluedroid only. On NimBLE the level comes from the auth mode below plus the
  // per-characteristic *_ENC flags.
  BLEDevice::setEncryptionLevel(ESP_BLE_SEC_ENCRYPT_MITM);
#endif
  BLEDevice::setSecurityCallbacks(new SecCallbacks());

  server = BLEDevice::createServer();
  server->setCallbacks(new ServerCallbacks());

  BLEService* svc = server->createService(NUS_SERVICE_UUID);

#if defined(CONFIG_NIMBLE_ENABLED)
  // NimBLE: setAccessPermissions() does nothing (its body is Bluedroid-only)
  // and the CCCD is created automatically, so encryption is required through
  // the characteristic flags instead. TX: the CCCD write (subscribe) needs an
  // encrypted link (BLE_GATT_CHR_F_NOTIFY_INDICATE_ENC = 0x8000, fits the
  // wrapper's uint16_t property field). RX: writes need an encrypted link.
  txChar = svc->createCharacteristic(
    NUS_TX_UUID,
    BLECharacteristic::PROPERTY_NOTIFY | BLE_GATT_CHR_F_NOTIFY_INDICATE_ENC
  );
  rxChar = svc->createCharacteristic(
    NUS_RX_UUID,
    BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR |
      BLECharacteristic::PROPERTY_WRITE_ENC
  );
#else
  txChar = svc->createCharacteristic(
    NUS_TX_UUID,
    BLECharacteristic::PROPERTY_NOTIFY
  );
  txChar->setAccessPermissions(ESP_GATT_PERM_READ_ENCRYPTED);
  BLE2902* cccd = new BLE2902();
  cccd->setAccessPermissions(ESP_GATT_PERM_READ_ENCRYPTED | ESP_GATT_PERM_WRITE_ENCRYPTED);
  txChar->addDescriptor(cccd);

  rxChar = svc->createCharacteristic(
    NUS_RX_UUID,
    BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR
  );
  rxChar->setAccessPermissions(ESP_GATT_PERM_WRITE_ENCRYPTED);
#endif
  rxChar->setCallbacks(new RxCallbacks());

  svc->start();

  BLESecurity* sec = new BLESecurity();
  sec->setAuthenticationMode(ESP_LE_AUTH_REQ_SC_MITM_BOND);
  sec->setCapability(ESP_IO_CAP_OUT);
  sec->setKeySize(16);
  sec->setInitEncryptionKey(ESP_BLE_ENC_KEY_MASK | ESP_BLE_ID_KEY_MASK);
  sec->setRespEncryptionKey(ESP_BLE_ENC_KEY_MASK | ESP_BLE_ID_KEY_MASK);
#if defined(CONFIG_NIMBLE_ENABLED)
  // NimBLE otherwise displays and injects the fixed default passkey 123456.
  // Random passkey (random() -> esp_random() unless randomSeed() is called),
  // drawn again for every pairing. setKeySize() above is a no-op on NimBLE.
  sec->setPassKey(false);
  sec->regenPassKeyOnConnect(true);
#endif

  BLEAdvertising* adv = BLEDevice::getAdvertising();
  adv->addServiceUUID(NUS_SERVICE_UUID);
  adv->setScanResponse(true);
  adv->setMinPreferred(0x06);   // iOS-friendly connection interval
  adv->setMaxPreferred(0x12);
  BLEDevice::startAdvertising();
  Serial.printf("[ble] advertising as '%s'\n", deviceName);
}

bool bleConnected() { return connected; }
bool bleSecure()    { return secure; }
uint32_t blePasskey() { return passkey; }

void bleClearBonds() {
#if defined(CONFIG_NIMBLE_ENABLED)
  int n = 0;
  ble_store_util_count(BLE_STORE_OBJ_TYPE_OUR_SEC, &n);
  int rc = ble_store_clear();
  if (rc == 0) Serial.printf("[ble] cleared %d bond(s)\n", n);
  else         Serial.printf("[ble] clear FAILED rc=%d (%d bond(s) before)\n", rc, n);
#else
  int n = esp_ble_get_bond_device_num();
  if (n <= 0) return;
  esp_ble_bond_dev_t* list = (esp_ble_bond_dev_t*)malloc(n * sizeof(esp_ble_bond_dev_t));
  if (!list) return;
  esp_ble_get_bond_device_list(&n, list);
  for (int i = 0; i < n; i++) esp_ble_remove_bond_device(list[i].bd_addr);
  free(list);
  Serial.printf("[ble] cleared %d bond(s)\n", n);
#endif
}

size_t bleAvailable() {
#if defined(CONFIG_NIMBLE_ENABLED)
  rxFlushIfRequested();
#endif
  return (rxHead + RX_CAP - rxTail) % RX_CAP;
}

int bleRead() {
#if defined(CONFIG_NIMBLE_ENABLED)
  rxFlushIfRequested();
#endif
  if (rxHead == rxTail) return -1;
  int b = rxBuf[rxTail];
  rxTail = (rxTail + 1) % RX_CAP;
  return b;
}

size_t bleWrite(const uint8_t* data, size_t len) {
  if (!connected || !txChar) return 0;
  // ATT notify payload is limited to (MTU - 3). macOS negotiates 185, so
  // the 182-byte chunk works there; use the live mtu so a peer that caps
  // at the 23-byte default doesn't get truncated notifies.
  size_t chunk = mtu > 3 ? mtu - 3 : 20;
  if (chunk > 180) chunk = 180;
  size_t sent = 0;
  while (sent < len) {
    size_t n = len - sent;
    if (n > chunk) n = chunk;
    txChar->setValue((uint8_t*)(data + sent), n);
    txChar->notify();
    sent += n;
    // Small yield so the BLE stack flushes before the next chunk.
    delay(4);
  }
  return sent;
}
