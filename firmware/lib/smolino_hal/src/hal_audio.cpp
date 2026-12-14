#include "hal_audio.h"

#include <driver/i2s_std.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <freertos/task.h>

#include "es8311/es8311.h"
#include "hal_gpio.h"
#include "hal_i2c.h"
#include "hal_serial.h"
#include "hal_sys.h"
#include "smolino_board.h"

namespace hal_audio {
namespace {

namespace B = smolino_board;

// The codec's I2C address. A constant, never an argument: nothing in this
// file can address another device (the PMU is 0x34 and only hal_power.cpp
// talks to it). SCH: CE through R28 10K to ground -> 0x18; M1 I2C scan found
// it there. check_pmu_writes.py S4 checks this line and its uses.
constexpr uint8_t kCodecAddress = 0x18;
// Highest register the driver may write (es8311_reg.h ES8311_GP_REG45); the
// chip-ID registers 0xFD..0xFF above it are read-only.
constexpr uint8_t kCodecMaxWriteReg = 0x45;

// The codec's Device, made only here and only for kCodecAddress
// (check_pmu_writes.py S4/S5). Made on first use, after hal_i2c::begin().
hal_i2c::Device* codecDevice() {
  static hal_i2c::Device* dev = nullptr;
  if (!dev) dev = hal_i2c::addDevice(kCodecAddress);
  return dev;
}

// The only bus transfer in this file (check_pmu_writes.py S3). Register reads
// also need it to send the register address (write, repeated start, read).
bool codecTransfer(const uint8_t* tx, size_t txLen, uint8_t* rx, size_t rxLen) {
  return hal_i2c::transfer(codecDevice(), tx, txLen, rx, rxLen);
}

i2s_chan_handle_t g_tx = nullptr;
es8311_handle_t g_codec = nullptr;
State g_state = State::kNotStarted;

// The I2S driver's DMA buffers, as the Arduino ESP_I2S I2SClass had them
// before contract L: dma_desc_num = 6 and dma_frame_num = 240
// (framework-arduinoespressif32 4.30312.261024, libraries/ESP_I2S/src/ESP_I2S.cpp:33,
// read in an earlier contract), i.e. 1440 frames = 90 ms at 16 kHz.
constexpr uint32_t kDmaDescs = 6;
constexpr uint32_t kDmaFrameNum = 240;
constexpr uint32_t kDmaFrames = kDmaDescs * kDmaFrameNum;
// A write waits at most this long for room in the DMA buffers (a 128-frame
// chunk needs 8 ms); a longer stall ends the sound.
constexpr uint32_t kWriteTimeoutMs = 1000;
// Silence written by stop() before muting: the buffers, one more descriptor that may be
// on its way out, and 10 ms. 120 ms in all.
constexpr uint32_t kDrainFrames = kDmaFrames + 240 + kSampleRate / 100;
static_assert(kDrainFrames > kDmaFrames, "stop() must push every queued sample out before muting");

// One sound handed to the playback task (defined below, after begin()).
struct Job { const int16_t* mono; uint32_t frames; int16_t volume; bool test; uint16_t leadInMs; };
QueueHandle_t g_jobs = nullptr;
volatile bool g_working = false;
void playTask(void*);

void ampOn(bool on) { hal_gpio::write(B::kAmpCtrl, on); }

bool codecInit() {
  g_codec = es8311_create();
  if (!g_codec) return false;
  // Same settings as Waveshare 07_ES8311.ino:26-34: MCLK from the pin, 256 x
  // the sample rate, 16-bit both ways.
  es8311_clock_config_t clk = {};
  clk.mclk_inverted = false;
  clk.sclk_inverted = false;
  clk.mclk_from_mclk_pin = true;
  clk.mclk_frequency = static_cast<int>(kSampleRate * 256);
  clk.sample_frequency = static_cast<int>(kSampleRate);
  if (es8311_init(g_codec, &clk, ES8311_RESOLUTION_16, ES8311_RESOLUTION_16) != ESP_OK) return false;
  if (es8311_sample_frequency_config(g_codec, clk.mclk_frequency, clk.sample_frequency) != ESP_OK) return false;
  if (es8311_voice_volume_set(g_codec, kVolumeDefault, nullptr) != ESP_OK) return false;
  return es8311_voice_mute(g_codec, true) == ESP_OK;
}

// The amplifier pin: low (off) before it is driven, then an output
// (Arduino pinMode(OUTPUT) + digitalWrite(LOW) before contract L; hal_gpio.h).
void ampPinBegin() {
  hal_gpio::write(B::kAmpCtrl, false);
  hal_gpio::output(B::kAmpCtrl);
  ampOn(false);
}

// I2S out to the codec, as the Arduino I2SClass call before contract L set it
// up (setPins(BCLK 9, WS 45, DOUT 8, no DIN, MCLK 42), begin(I2S_MODE_STD,
// 16000, 16 bit, stereo, I2S_STD_SLOT_BOTH), Waveshare 07_ES8311.ino:48):
// standard mode, "The communication format for the slots follows the Philips
// standard." (https://docs.espressif.com/projects/arduino-esp32/en/latest/api/i2s.html),
// both slots, MCLK = 256 x the sample rate (I2S_STD_CLK_DEFAULT_CONFIG, ESP-IDF v5.5.5
// driver/i2s_std.h:216-222 for SOC_I2S_HW_VERSION_2 (soc_caps.h:229, ESP32-S3); the
// codec is set to the same ratio in codecInit()). auto_clear: the DMA sends
// zeros, not old samples, if a write ever comes late.
bool i2sStart() {
  i2s_chan_config_t chan = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_AUTO, I2S_ROLE_MASTER);
  chan.dma_desc_num = kDmaDescs;
  chan.dma_frame_num = kDmaFrameNum;
  chan.auto_clear = true;
  if (i2s_new_channel(&chan, &g_tx, nullptr) != ESP_OK) {
    g_tx = nullptr;
    return false;
  }
  i2s_std_config_t std = {};
  std.clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(kSampleRate);
  std.slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO);
  std.slot_cfg.slot_mask = I2S_STD_SLOT_BOTH;
  std.gpio_cfg.mclk = static_cast<gpio_num_t>(B::kI2sMclk);
  std.gpio_cfg.bclk = static_cast<gpio_num_t>(B::kI2sBclk);
  std.gpio_cfg.ws = static_cast<gpio_num_t>(B::kI2sLrck);
  std.gpio_cfg.dout = static_cast<gpio_num_t>(B::kI2sDout);
  std.gpio_cfg.din = I2S_GPIO_UNUSED;   // GPIO10 belongs to the microphone ADC
  if (i2s_channel_init_std_mode(g_tx, &std) != ESP_OK || i2s_channel_enable(g_tx) != ESP_OK) {
    i2s_del_channel(g_tx);
    g_tx = nullptr;
    return false;
  }
  return true;
}

void i2sEnd() {
  if (!g_tx) return;
  i2s_channel_disable(g_tx);
  i2s_del_channel(g_tx);
  g_tx = nullptr;
}

}  // namespace

const char* stateName(State s) {
  switch (s) {
    case State::kNotStarted:  return "not started";
    case State::kRailOff:     return "rail off";
    case State::kI2sFailed:   return "i2s failed";
    case State::kCodecFailed: return "codec failed";
    case State::kReady:       return "ready";
  }
  return "?";
}

State state() { return g_state; }

State begin(bool analogRailOn) {
  if (g_state != State::kNotStarted) return g_state;
  if (!analogRailOn) {
    // Nothing is driven: the amplifier stays off through R45 (10K to ground).
    hal_serial::println("[audio] off: codec analog rail (ALDO1) is not on");
    return g_state = State::kRailOff;
  }
  // Amplifier off before anything can reach its input. GPIO46 is a strapping
  // pin: this runs in setup(), long after the strap was sampled at reset.
  ampPinBegin();

  // Output only: no data-in pin (GPIO10 belongs to the microphone ADC).
  if (!i2sStart()) {
    hal_serial::println("[audio] off: I2S did not start");
    return g_state = State::kI2sFailed;
  }
  if (!codecInit()) {
    hal_serial::println("[audio] off: codec init failed");
    i2sEnd();
    return g_state = State::kCodecFailed;
  }
  g_jobs = xQueueCreate(1, sizeof(Job));
  if (!g_jobs || xTaskCreate(playTask, "smolino_audio", 4096, nullptr, 1, nullptr) != pdPASS) {
    hal_serial::println("[audio] off: playback task did not start");
    i2sEnd();
    return g_state = State::kCodecFailed;
  }
  hal_serial::printf("[audio] ready: %lu Hz, volume %d (max %d), DAC muted, amplifier off\n",
                static_cast<unsigned long>(kSampleRate), kVolumeDefault, kVolumeMax);
  return g_state = State::kReady;
}

namespace {

bool setVolumeUpTo(int volume, int limit) {
  if (volume < 0) volume = 0;
  if (volume > limit) volume = limit;
  return es8311_voice_volume_set(g_codec, volume, nullptr) == ESP_OK;
}

bool start() {
  // The DAC is muted (begin() / stop()): the amplifier comes up on silence.
  ampOn(true);
  hal_sys::delayMs(20);
  if (es8311_voice_mute(g_codec, false) != ESP_OK) {
    ampOn(false);
    return false;
  }
  return true;
}

size_t writeMono(const int16_t* mono, size_t frames) {
  int16_t stereo[2 * 128];
  size_t done = 0;
  while (done < frames) {
    const size_t n = frames - done < 128 ? frames - done : 128;
    for (size_t i = 0; i < n; i++) stereo[2 * i] = stereo[2 * i + 1] = mono[done + i];
    const size_t want = n * 2 * sizeof(int16_t);
    size_t wrote = 0;
    if (i2s_channel_write(g_tx, stereo, want, &wrote, pdMS_TO_TICKS(kWriteTimeoutMs)) != ESP_OK || wrote != want) break;
    done += n;
  }
  return done;
}

void stop() {
  // write() returns as soon as the samples are in the I2S DMA buffers, not when they have
  // been played. So before muting, write more silence than those buffers hold: when the
  // last write returns, only silence is left in them and every real sample has gone out.
  // Board check 2026-11-17: with 50 ms here (less than the buffers) the 80 ms volume blip
  // was not heard - it was muted while still queued.
  static const int16_t kSilence[128] = {};
  for (uint32_t sent = 0; sent < kDrainFrames; sent += 128) writeMono(kSilence, 128);
  es8311_voice_mute(g_codec, true);
  hal_sys::delayMs(20);
  ampOn(false);
}

// The only code that touches the codec and the amplifier after begin().
void playTask(void*) {
  Job j;
  for (;;) {
    if (xQueueReceive(g_jobs, &j, portMAX_DELAY) != pdTRUE) continue;
    // Volume first, while the DAC is muted and the amplifier is off: no jump is heard.
    if (setVolumeUpTo(j.volume, j.test ? kVolumeTestMax : kVolumeMax) && start()) {
      // Lead-in: the output is on and unmuted, but plays silence first (kLeadInMs).
      static const int16_t kQuiet[128] = {};
      const uint32_t lead = static_cast<uint32_t>(j.leadInMs) * kSampleRate / 1000;
      for (uint32_t sent = 0; sent < lead; sent += 128) writeMono(kQuiet, lead - sent < 128 ? lead - sent : 128);
      writeMono(j.mono, j.frames);
      stop();
    }
    g_working = false;
  }
}

}  // namespace

bool play(const int16_t* mono, size_t frames, int volume, bool test, uint16_t leadInMs) {
  if (leadInMs > kLeadInTestMaxMs) leadInMs = kLeadInTestMaxMs;
  if (g_state != State::kReady || !g_jobs || !mono || frames == 0 || volume <= 0) return false;
  if (g_working) return false;
  g_working = true;
  const Job j = {mono, static_cast<uint32_t>(frames), static_cast<int16_t>(volume), test, leadInMs};
  if (xQueueSend(g_jobs, &j, 0) != pdTRUE) {
    g_working = false;
    return false;
  }
  return true;
}

bool busy() { return g_working; }

}  // namespace hal_audio

// The codec driver's I2C access (lib/smolino_hal/src/es8311/es8311.c). No
// address argument: every transfer goes to hal_audio's kCodecAddress.
extern "C" int smolino_codec_write_reg(uint8_t reg, uint8_t value) {
  if (reg > hal_audio::kCodecMaxWriteReg) return 0;
  const uint8_t tx[2] = {reg, value};
  return hal_audio::codecTransfer(tx, 2, nullptr, 0) ? 1 : 0;
}

extern "C" int smolino_codec_read_reg(uint8_t reg, uint8_t* value) {
  if (!value) return 0;
  return hal_audio::codecTransfer(&reg, 1, value, 1) ? 1 : 0;
}
