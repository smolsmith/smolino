#include "hal_touch.h"

#include <driver/gpio.h>
#include <esp_attr.h>
#include <freertos/FreeRTOS.h>
#include <TouchDrvCSTXXX.hpp>

#include "hal_gpio.h"
#include "hal_i2c.h"
#include "hal_serial.h"
#include "sensor_glue.h"
#include "smolino_board.h"

namespace hal_touch {
namespace {

namespace B = smolino_board;

// The controller's address (SensorLib touch/TouchDrvCST92xx.h:34). Its Device is made
// here and only for this address (check_pmu_writes.py S5).
constexpr uint8_t kTouchAddress = 0x5A;
static_assert(kTouchAddress == CST92XX_SLAVE_ADDRESS, "TouchDrvCST92xx.h:34");

TouchDrvCST92xx g_touch;
hal_i2c::Device* g_dev = nullptr;
bool g_ready = false;
volatile bool g_pending = false;
// Read-and-clear against the ISR (noInterrupts()/interrupts() before contract L).
portMUX_TYPE g_pendingMux = portMUX_INITIALIZER_UNLOCKED;

void IRAM_ATTR onTouchInt(void*) {
  portENTER_CRITICAL_ISR(&g_pendingMux);
  g_pending = true;
  portEXIT_CRITICAL_ISR(&g_pendingMux);
}

bool takePending() {
  portENTER_CRITICAL(&g_pendingMux);
  const bool p = g_pending;
  g_pending = false;
  portEXIT_CRITICAL(&g_pendingMux);
  return p;
}

bool touchBus(uint8_t addr, uint8_t reg, uint8_t* buf, size_t len, bool writeReg, bool isWrite) {
  return sensor_glue::busCall(g_dev, kTouchAddress, addr, reg, buf, len, writeReg, isWrite);
}

// attachInterrupt(pin, isr, FALLING) before contract L (esp32-hal-gpio.c:224-276,
// Apache-2.0, read for behaviour only): the shared GPIO ISR service with no flags
// (ARDUINO_ISR_FLAG is 0, esp32-hal.h:76-79: CONFIG_ARDUINO_ISR_IRAM is absent from
// framework-arduinoespressif32-esp32s3-libs 3.3.12 qio_opi/include/sdkconfig.h), falling edge, enabled.
bool attachFalling(int8_t pin) {
  const esp_err_t svc = gpio_install_isr_service(0);
  if (svc != ESP_OK && svc != ESP_ERR_INVALID_STATE) return false;   // INVALID_STATE: already installed
  const gpio_num_t p = static_cast<gpio_num_t>(pin);
  return gpio_set_intr_type(p, GPIO_INTR_NEGEDGE) == ESP_OK && gpio_isr_handler_add(p, onTouchInt, nullptr) == ESP_OK &&
         gpio_intr_enable(p) == ESP_OK;
}

}  // namespace

bool begin() {
  // Sequence from Waveshare 05_LVGL_Widgets.ino:121-138 (SensorLib 0.3.3,
  // the bundled copy's TouchDrvCST92xx.{h,cpp} and TouchDrvCSTXXX.hpp are
  // identical to the registry package). The cover-screen callback is not used.
  // Requires hal_i2c::begin(). SensorLib reaches the bus only through touchBus().
  if (!g_dev) g_dev = hal_i2c::addDevice(kTouchAddress);
  g_touch.setPins(B::kTouchRst, B::kTouchInt);
  if (!g_dev || !g_touch.begin(touchBus, sensor_glue::halCall, kTouchAddress)) {
    hal_serial::println("[touch] begin FAILED");
    return false;
  }
  g_touch.setMaxCoordinates(B::kLcdWidth, B::kLcdHeight);  // :134
  g_touch.setSwapXY(true);                                  // :135
  g_touch.setMirrorXY(true, false);                         // :136 (with MADCTL 0xA0, :154)
  hal_gpio::input(B::kTouchInt, true);                      // :137 pinMode(INPUT_PULLUP)
  if (!attachFalling(B::kTouchInt)) {                       // :138
    hal_serial::println("[touch] begin FAILED");
    return false;
  }
  g_ready = true;
  hal_serial::printf("[touch] model=%s\n", g_touch.getModelName());
  return true;
}

const char* modelName() { return g_ready ? g_touch.getModelName() : "none"; }

bool poll(Point& out) {
  if (!g_ready || !takePending()) return false;
  int16_t xs[2] = {0, 0}, ys[2] = {0, 0};
  const uint8_t n = g_touch.getPoint(xs, ys, 1);
  out.touched = n > 0;
  out.count = n;
  out.x = xs[0];
  out.y = ys[0];
  return true;
}

}  // namespace hal_touch
