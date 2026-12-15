// smolino HAL: CO5300 AMOLED panel over QSPI, ESP-IDF spi_master only (contract L,
// docs/decisions/0008). Replaces Arduino_GFX's Arduino_ESP32QSPI + Arduino_CO5300 and
// sends the panel the same bytes in the same order.
//
// Facts taken from GFX Library for Arduino 1.6.5 (BSD-2-Clause style, Copyright (c) 2012
// Adafruit Industries; the notice is in the free edition's third-party notices,
// app/resources/THIRD_PARTY_NOTICES.txt, contract RL1), files under
// .pio/libdeps/*/GFX Library for Arduino/src/:
//   bus      databus/Arduino_ESP32QSPI.h:9-21, .cpp:11-118: SPI2_HOST, 40 MHz, mode 0, DMA
//            auto, max transfer 1024 * 16 + 8 bytes, command 8 bits + address 24 bits,
//            half duplex, queue 1, CS driven as a GPIO (high = idle), bus acquired for good
//   command  .cpp:132-276: opcode 0x02, address = register << 8, data on one line
//   pixels   .cpp:435-467: opcode 0x32, address 0x003C00, quad data, 2048-byte chunks
//            under one CS low, later chunks without command/address
//   reset    display/Arduino_CO5300.cpp tftInit(): RST high 10 ms, low 200 ms, high 200 ms
//   init     display/Arduino_CO5300.h:121-149 co5300_init_operations, then INVOFF (0x20),
//            MADCTL (0x36) 0x00 for rotation 0, and the full-screen window
//            (Arduino_TFT::begin, setAddrWindow; CASET 0x2A / PASET 0x2B, then RAMWR 0x2C)
//   bright   Arduino_CO5300::setBrightness: register 0x51
//   frames   Arduino_CO5300::writeAddrWindow sends CASET/PASET only when the window
//            differs from the last one (cache reset to 0xFFFF by setRotation,
//            Arduino_TFT.cpp:188-191), so every full-screen frame after begin() was
//            RAMWR + pixels only; pushFrame() does the same
#pragma once
#include <stdint.h>

namespace co5300 {

struct Pins {
  int8_t cs, sclk, d0, d1, d2, d3, rst;
};

// Starts the bus, resets the panel and sends the init sequence for a w x h window at
// (0, 0). False when the SPI driver refuses; nothing else is checked (the panel does
// not answer).
bool begin(const Pins& pins, uint16_t w, uint16_t h);

// One register write: opcode 0x02, the register, one data byte.
void writeC8D8(uint8_t reg, uint8_t data);
// Normal-mode brightness, register 0x51.
inline void setBrightness(uint8_t value) { writeC8D8(0x51, value); }

// RAMWR, then w * h big-endian RGB565 pixels (2 bytes each) for the window begin() set.
void pushFrame(const uint16_t* pixels, uint32_t count);

}  // namespace co5300
