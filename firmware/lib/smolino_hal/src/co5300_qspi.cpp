#include "co5300_qspi.h"

#include <string.h>

#include <driver/spi_master.h>
#include <freertos/FreeRTOS.h>

#include "hal_gpio.h"
#include "hal_sys.h"

namespace co5300 {
namespace {

constexpr spi_host_device_t kHost = SPI2_HOST;
constexpr int kClockHz = 40000000;
constexpr uint32_t kChunkBytes = 1024 * 2;              // ESP32QSPI_MAX_PIXELS_AT_ONCE << 1
constexpr int kMaxTransfer = 1024 * 16 + 8;

// Panel commands (Arduino_CO5300.h:10-12, 26-70, 98).
constexpr uint8_t kSlpOut = 0x11, kInvOff = 0x20, kDispOn = 0x29, kCaset = 0x2A, kPaset = 0x2B,
                  kRamWr = 0x2C, kMadctl = 0x36, kPixFmt = 0x3A, kBrightNor = 0x51, kCtrlD1 = 0x53,
                  kWce = 0x58, kBrightHbm = 0x63, kSpiModeCtl = 0xC4;
constexpr uint32_t kResetMs = 200, kSlpOutMs = 120;

spi_device_handle_t g_dev = nullptr;
int8_t g_cs = -1;
spi_transaction_ext_t g_t;

void csLow() { hal_gpio::write(g_cs, false); }
void csHigh() { hal_gpio::write(g_cs, true); }

void run() {
  spi_device_polling_start(g_dev, &g_t.base, portMAX_DELAY);
  spi_device_polling_end(g_dev, portMAX_DELAY);
}

// Opcode 0x02, register in the address phase, up to 4 data bytes on one line.
void command(uint8_t reg, const uint8_t* data, uint8_t n) {
  csLow();
  memset(&g_t, 0, sizeof(g_t));
  g_t.base.flags = SPI_TRANS_MULTILINE_CMD | SPI_TRANS_MULTILINE_ADDR | (n ? SPI_TRANS_USE_TXDATA : 0);
  g_t.base.cmd = 0x02;
  g_t.base.addr = static_cast<uint32_t>(reg) << 8;
  for (uint8_t i = 0; i < n; i++) g_t.base.tx_data[i] = data[i];
  g_t.base.length = 8u * n;
  run();
  csHigh();
}

void command16x2(uint8_t reg, uint16_t a, uint16_t b) {
  const uint8_t d[4] = {static_cast<uint8_t>(a >> 8), static_cast<uint8_t>(a), static_cast<uint8_t>(b >> 8),
                        static_cast<uint8_t>(b)};
  command(reg, d, 4);
}

}  // namespace

void writeC8D8(uint8_t reg, uint8_t data) {
  if (g_dev) command(reg, &data, 1);
}

bool begin(const Pins& p, uint16_t w, uint16_t h) {
  if (g_dev) return true;
  g_cs = p.cs;
  hal_gpio::output(p.cs);
  csHigh();

  spi_bus_config_t bus = {};
  bus.mosi_io_num = p.d0;
  bus.miso_io_num = p.d1;
  bus.sclk_io_num = p.sclk;
  bus.quadwp_io_num = p.d2;
  bus.quadhd_io_num = p.d3;
  bus.data4_io_num = bus.data5_io_num = bus.data6_io_num = bus.data7_io_num = -1;
  bus.max_transfer_sz = kMaxTransfer;
  bus.flags = SPICOMMON_BUSFLAG_MASTER | SPICOMMON_BUSFLAG_GPIO_PINS;
  bus.isr_cpu_id = ESP_INTR_CPU_AFFINITY_AUTO;
  bus.intr_flags = 0;
  if (spi_bus_initialize(kHost, &bus, SPI_DMA_CH_AUTO) != ESP_OK) return false;

  spi_device_interface_config_t dev = {};
  dev.command_bits = 8;
  dev.address_bits = 24;
  dev.dummy_bits = 0;
  dev.mode = 0;
  dev.clock_source = SPI_CLK_SRC_DEFAULT;
  dev.clock_speed_hz = kClockHz;
  dev.spics_io_num = -1;   // CS is driven by csLow()/csHigh()
  dev.flags = SPI_DEVICE_HALFDUPLEX;
  dev.queue_size = 1;
  if (spi_bus_add_device(kHost, &dev, &g_dev) != ESP_OK) {
    g_dev = nullptr;
    return false;
  }
  spi_device_acquire_bus(g_dev, portMAX_DELAY);   // the panel is the bus's only device

  if (p.rst >= 0) {
    hal_gpio::output(p.rst);
    hal_gpio::write(p.rst, true);
    hal_sys::delayMs(10);
    hal_gpio::write(p.rst, false);
    hal_sys::delayMs(kResetMs);
    hal_gpio::write(p.rst, true);
    hal_sys::delayMs(kResetMs);
  }

  command(kSlpOut, nullptr, 0);
  hal_sys::delayMs(kSlpOutMs);
  writeC8D8(0xFE, 0x00);
  writeC8D8(kSpiModeCtl, 0x80);
  writeC8D8(kPixFmt, 0x55);   // 16 bits per pixel
  writeC8D8(kCtrlD1, 0x20);
  writeC8D8(kBrightHbm, 0xFF);
  command(kDispOn, nullptr, 0);
  writeC8D8(kBrightNor, 0xD0);
  writeC8D8(kWce, 0x00);      // high-contrast mode off
  hal_sys::delayMs(10);
  command(kInvOff, nullptr, 0);
  writeC8D8(kMadctl, 0x00);   // rotation 0, RGB order
  command16x2(kCaset, 0, w - 1);
  command16x2(kPaset, 0, h - 1);
  command(kRamWr, nullptr, 0);
  return true;
}

void pushFrame(const uint16_t* pixels, uint32_t count) {
  if (!g_dev || !pixels) return;
  command(kRamWr, nullptr, 0);
  const uint8_t* data = reinterpret_cast<const uint8_t*>(pixels);
  uint32_t left = count * 2;
  bool first = true;
  csLow();
  while (left) {
    const uint32_t n = left >= kChunkBytes ? kChunkBytes : left;
    memset(&g_t, 0, sizeof(g_t));
    if (first) {
      g_t.base.flags = SPI_TRANS_MODE_QIO;
      g_t.base.cmd = 0x32;
      g_t.base.addr = 0x003C00;
      first = false;
    } else {
      // No command, address or dummy phase: the panel takes it as more pixels.
      g_t.base.flags = SPI_TRANS_MODE_QIO | SPI_TRANS_VARIABLE_CMD | SPI_TRANS_VARIABLE_ADDR | SPI_TRANS_VARIABLE_DUMMY;
    }
    g_t.base.tx_buffer = data;
    g_t.base.length = n * 8;
    run();
    left -= n;
    data += n;
  }
  csHigh();
}

}  // namespace co5300
