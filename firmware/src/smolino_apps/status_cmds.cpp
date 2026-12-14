// smolino status app: the serial lines and the pet transfer (see status_cmds.h). Split out
// of status_app.cpp in refactoring R3; the bodies are the ones that were there.
#include "status_cmds.h"

#include <esp_app_desc.h>
#include <esp_heap_caps.h>
#include <string.h>

#include "../buddy.h"
#include "demo.h"
#include "extras.h"
#include "hal_audio.h"
#include "hal_display.h"
#include "hal_touch.h"
#include "heartbeat.h"
#include "persona.h"
#include "pet_pack.h"
#include "pet_view.h"
#include "rotation.h"
#include "sfx_player.h"
#include "status_state.h"
#include "tone.h"
#include "hal_serial.h"
#ifdef SMOLINO_DEV_TOOLS
#include "dev/screen_dump.h"   // contract SC: development builds only
#include "hal_sys.h"
#endif

namespace status_app {

void printHelp() {
  hal_serial::println("[m3] commands: demo | next | pet | state <name|auto> | screen <usage|char> | hello | tone [codec 0..77] | blip <0..500> | imu | rot [auto|0..3] | s (status) | h (help); heartbeat = one JSON line");
#ifdef SMOLINO_DEV_TOOLS
  hal_serial::println("[dev] scr (the screen as @scr lines, USB only, development build)");
#endif
  extras::printHelp();
}

static_assert(hal_audio::kVolumeTestMax == 77, "printHelp() names the test limit");

namespace {

void printStatus(uint32_t now) {
  const app::Snapshot& s = g_st.sm.snapshot();
  hal_serial::printf("[state] persona=%s scene=%s connected=%d blank=%d demo=%d species=%s\n",
                app::personaName(g_st.display.lastPersona), app::sceneName(g_st.display.lastScene), g_st.sm.connected(now),
                g_st.sm.blank(now), demo::active(), buddySpeciesName());
  // st: what the last heartbeat said ("?" = no "st": line protocol 1 or an unknown word).
  hal_serial::printf("[state] total=%u running=%u waiting=%u completed=%d st=%s sub=%u msg_len=%u\n", s.total,
                s.running, s.waiting, s.completed, app::sceneName(static_cast<app::Scene>(s.scene)), s.sub,
                static_cast<unsigned>(strlen(s.msg)));
  for (int i = 0; i < cfg::kUsageWindows; i++) {
    const app::UsageWindow& w = s.usage[i];
    if (w.has) {
      hal_serial::printf("[state] usage %s pct=%u min=%u\n", app::usageKey(i), w.pct, w.min);
    } else {
      hal_serial::printf("[state] usage %s -\n", app::usageKey(i));
    }
  }
  hal_serial::printf("[state] hb_ok=%lu hb_rejected=%lu hb_ignored_demo=%lu long_dropped=%lu cmds=%lu unknown=%lu\n",
                (unsigned long)g_st.counters.hbOk, (unsigned long)g_st.counters.hbRejected,
                (unsigned long)g_st.counters.hbIgnoredDemo, (unsigned long)g_st.reader.droppedLongLines(),
                (unsigned long)g_st.counters.cmds, (unsigned long)g_st.counters.unknownCmds);
  hal_serial::printf("[state] forced=%s\n", app::forcedName(g_st.forced.persona, g_st.forced.scene));
  hal_serial::printf("[state] view=%s stored=%d builtin=%d frame=%d decode_us=%lu\n", pet_view::viewName(),
                pet_view::storedOk(), pet_view::builtinOk(), pet_view::frame(), (unsigned long)pet_view::lastDecodeUs());
  hal_serial::printf("[state] audio=%s volume=%d muted=%d playing=%d\n", hal_audio::stateName(hal_audio::state()),
                extras::volume(), extras::muted(), hal_audio::busy());
  hal_serial::printf("[state] buttons presses=%lu user_dark=%d\n", (unsigned long)g_st.counters.buttonPresses,
                g_st.display.userDark);
  // Contract Q. The model name is received content: only its length is printed.
  hal_serial::printf("[state] screen=%s back=%s banner=%d touch=%s reports=%lu taps=%lu\n", usageOpen() ? "usage" : "char",
                g_st.screen.back, g_st.screen.mode.doneBanner(now), g_st.screen.touchOk ? hal_touch::modelName() : "off",
                (unsigned long)g_st.counters.touchReports, (unsigned long)g_st.counters.taps);
  if (s.q.hasAge) hal_serial::printf("[state] q age=%lu", (unsigned long)s.q.age); else hal_serial::print("[state] q age=-");
  if (s.q.hasCtx) hal_serial::printf(" ctx=%u", s.q.ctx); else hal_serial::print(" ctx=-");
  hal_serial::printf(" mdl_len=%u tools=%u\n", static_cast<unsigned>(strlen(s.q.mdl)), s.q.tools);
  extras::printStatus();
  rotation::printStatus();
  hal_serial::printf("[state] compose_us=%lu push_us=%lu heap_int=%u psram=%u\n",
                (unsigned long)g_st.display.lastComposeUs, (unsigned long)g_st.display.lastPushUs,
                (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
                (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM));
}

// `tone` / `tone <codec volume>`: the one-second test tone, at the user's volume or,
// for the volume test, at the given codec volume (0..kVolumeTestMax). Ignores mute:
// it is a test the user asked for at the board.
void playTone(int codec) {
  if (hal_audio::state() != hal_audio::State::kReady) {
    hal_serial::printf("[audio] audio off (%s)\n", hal_audio::stateName(hal_audio::state()));
    return;
  }
  const int v = codec < 0 ? testtone::codecVolume(extras::volume()) : codec;
  if (!sfx_player::play(testtone::Clip::kTest, v, codec >= 0)) {
    hal_serial::printf("[audio] tone: not played (codec volume %d%s)\n", v, hal_audio::busy() ? ", another sound is playing" : "");
    return;
  }
  hal_serial::printf("[audio] tone: codec volume %d, %lu frames, %u Hz, peak %d, playing\n", v,
                (unsigned long)testtone::kFrames, testtone::kHz, testtone::kPeak);
}

// ---------------------------------------------------------------- serial lines
// handleLine() picks one function per kind of line; each prints its own answers.

void heartbeatLine(const char* line, size_t len, uint32_t now) {
  if (demo::active()) { g_st.counters.hbIgnoredDemo++; return; }
  app::Snapshot s;
  if (app::parseHeartbeat(line, len, s)) {
    g_st.sm.onHeartbeat(s, now);
    g_st.counters.hbOk++;
    extras::onHeartbeat();   // contract BA (decision D4): a whole line comes from one link (hal_serial.h)
  } else {
    g_st.counters.hbRejected++;
    hal_serial::printf("[m3] heartbeat rejected (len=%u)\n", static_cast<unsigned>(len));
  }
}

// Answers only; changes nothing on the board and draws nothing.
// Contract U1: the running image's ELF sha256, straight from its app description
// (esp_app_desc_t app_elf_sha256). Not esp_app_get_elf_sha256(): its output length is tied
// to CONFIG_APP_RETRIEVE_LEN_ELF_SHA (9: framework-arduinoespressif32-esp32s3-libs 3.3.12
// qio_opi/include/sdkconfig.h:426, docs/decisions/0007), formatHello writes the hex.
void cmdHello(uint32_t now) {
  const esp_app_desc_t* desc = esp_app_get_description();
  char reply[cfg::kHelloReplyBytes];
  const extras::Caps x = extras::caps();   // contract F1: pet=0 snd=0 sfx=0 ble=0 without the extras
  if (app::formatHello(reply, sizeof(reply), x.pet, pet::kPackVersionMax, x.snd, x.sfx,
                       cfg::kUsageScreenVersion, x.ble, desc == nullptr ? nullptr : desc->app_elf_sha256) > 0) {
    hal_serial::println(reply);
  }
  extras::afterHello(now);   // contract BA: the PC has the battery at once
}

void cmdNext() {
  buddyNextSpecies();
  redrawNow();
  hal_serial::printf("[m3] species %s\n", buddySpeciesName());
}

void cmdView() {
  pet_view::selectNext();
  redrawNow();
  hal_serial::printf("[m3] view %s%s%s\n", pet_view::viewName(), pet_view::storedOk() ? "" : " (no stored pet)",
                pet_view::builtinOk() ? "" : " (no built-in sprout)");
}

// `state <arg>`: a persona name first (sleep and idle are both); else a scene name (persona.h).
void cmdState(const char* arg) {
  app::Persona p;
  app::Scene sc;
  if (app::parseStateArg(arg, p, sc)) {
    g_st.forced.persona = p;
    g_st.forced.scene = sc;
    hal_serial::printf("[m3] state %s\n", app::forcedName(p, sc));
  } else {
    g_st.counters.unknownCmds++;
    hal_serial::println("[m3] state: sleep|idle|busy|attention|celebrate|dizzy|heart|auto");
    hal_serial::println("[m3] state: thinking|working|subagent|compact|permission|notify|done|error");
  }
}

// `screen usage|char`; any other line starting with "screen" gets the usage.
void cmdScreen(const char* line, uint32_t now) {
  if (strcmp(line, "screen usage") == 0) {
    // Test: as a tap on a lit panel. A dark panel wakes straight onto the usage screen.
    if (extras::transferActive()) {
      hal_serial::println("[m3] screen: not during a transfer");
    } else {
      g_st.display.userDark = false;
      g_st.sm.poke(now);
      if (usageOpen()) g_st.screen.mode.onKey(now);   // already open: the auto return starts over
      else if (g_st.screen.mode.onTap(false, false, now) == app::ScreenMode::Tap::kToUsage) usageOpened("cmd");
    }
  } else if (strcmp(line, "screen char") == 0) {
    if (usageOpen()) {
      g_st.screen.mode.reset();
      usageClosed("cmd");
    } else {
      hal_serial::println("[m3] screen char (already)");
    }
  } else {
    g_st.counters.unknownCmds++;
    hal_serial::println("[m3] screen: usage|char");
  }
}

// `tone` or `tone <codec volume>`.
void cmdTone(const char* line) {
  if (line[4] == '\0') {
    playTone(-1);
    return;
  }
  const int v = testtone::parseVolume(line + 5, hal_audio::kVolumeTestMax);
  if (v < 0) {
    g_st.counters.unknownCmds++;
    hal_serial::printf("[audio] tone: codec volume is 0..%d (now %d = volume %d)\n", hal_audio::kVolumeTestMax,
                  testtone::codecVolume(extras::volume()), extras::volume());
  } else {
    playTone(v);
  }
}

// `blip <ms>`: lead-in test (2026-11-17), the volume blip after <ms> of silence, at the user's volume.
void cmdBlip(const char* arg) {
  const int ms = testtone::parseVolume(arg, hal_audio::kLeadInTestMaxMs);
  if (ms < 0) {
    g_st.counters.unknownCmds++;
    hal_serial::printf("[audio] blip: lead-in is 0..%d ms (default %d)\n", hal_audio::kLeadInTestMaxMs, hal_audio::kLeadInMs);
  } else {
    const int vol = extras::volume();
    const bool ok = sfx_player::play(testtone::Clip::kBlip, testtone::codecVolume(vol), false, static_cast<uint16_t>(ms));
    hal_serial::printf("[audio] blip: lead-in %d ms, volume %d, %s\n", ms, vol, ok ? "playing" : "not played");
  }
}

// `rot ...` (rotation.h): a refused argument counts as an unknown command.
void cmdRot(const char* line) {
  if (!rotation::command(line, g_st.display.forceFrame)) g_st.counters.unknownCmds++;
}

#ifdef SMOLINO_DEV_TOOLS
// Contract SC (docs/decisions/0013): `scr` sends the frame last pushed to the panel as @scr
// lines (dev/screen_dump.h). Development builds only. USB only: not from the second link,
// whose lines never reach here in a product build either (linkLineAllowed). Read only; the
// main loop waits while it runs (about a second or more), so not during a transfer and at
// most once per kMinIntervalMs. A host that stops reading ends it (no end line).
uint32_t g_scrLastMs = 0;
bool g_scrDone = false;

void cmdScr(uint32_t now) {
  if (hal_serial::lastReadFromLink()) {
    hal_serial::println("[dev] scr: USB only");
    return;
  }
  if (extras::transferActive()) {
    hal_serial::println("[dev] scr: not during a transfer");
    return;
  }
  if (g_scrDone && now - g_scrLastMs < screen_dump::kMinIntervalMs) {
    hal_serial::printf("[dev] scr: wait %lu ms\n", static_cast<unsigned long>(screen_dump::kMinIntervalMs - (now - g_scrLastMs)));
    return;
  }
  const uint16_t* frame = hal_display::lastFrame();
  if (frame == nullptr) {
    hal_serial::println("[dev] scr: no frame yet");
    return;
  }
  uint32_t lines = 0;
  const uint32_t t0 = hal_sys::millis();
  const bool ok = screen_dump::dump(frame, hal_display::kWidth, hal_display::kHeight, hal_display::lastFrameRotation(),
                                    [&lines](const char* s, size_t n) {
    // Every 16 lines one tick for the other tasks. The main task is not on the task watchdog
    // (idf_main.cpp:8-9: only CPU0's idle task is watched, and this runs on core 1); the tick
    // keeps core 1's lower-priority tasks going. SC-B1 runs it on the board.
    if (++lines % 16 == 0) hal_sys::delayMs(1);
    return hal_serial::writeUsbWait(s, n, 200) == n;
  });
  g_scrDone = true;
  g_scrLastMs = hal_sys::millis();
  hal_serial::printf("[dev] scr: %s, %lu lines, %lu ms\n", ok ? "sent" : "stopped (host not reading)",
                     static_cast<unsigned long>(lines), static_cast<unsigned long>(g_scrLastMs - t0));
  g_st.display.forceFrame = true;   // the panel was not refreshed while this ran
}
#endif

void handleLine(const char* line, size_t len, uint32_t now) {
  if (line[0] == '{') return heartbeatLine(line, len, now);
  if (extras::transferLine(line, len, now)) return;   // "pet ...", "sfx ...": counted apart, never echoed
  g_st.counters.cmds++;
  if (app::isHello(line)) return cmdHello(now);
  if (strcmp(line, "demo") == 0) demo::toggle(now);
  else if (strcmp(line, "next") == 0) cmdNext();
  else if (strcmp(line, "pet") == 0) cmdView();
  else if (strncmp(line, "state ", 6) == 0) cmdState(line + 6);
  else if (strncmp(line, "screen", 6) == 0) cmdScreen(line, now);
  else if (strcmp(line, "tone") == 0 || strncmp(line, "tone ", 5) == 0) cmdTone(line);
  else if (strncmp(line, "blip ", 5) == 0) cmdBlip(line + 5);
  else if (strcmp(line, "imu") == 0) rotation::printImu(now);
  else if (strcmp(line, "rot") == 0 || strncmp(line, "rot ", 4) == 0) cmdRot(line);
  else if (strcmp(line, "s") == 0) printStatus(now);
  else if (strcmp(line, "h") == 0) printHelp();
#ifdef SMOLINO_DEV_TOOLS
  else if (strcmp(line, "scr") == 0) cmdScr(now);
#endif
  else if (extras::command(line, now)) {}   // e.g. `snd`, `ble` (contract F1)
  else {
    g_st.counters.unknownCmds++;
    hal_serial::printf("[m3] unknown command (len=%u), h for help\n", static_cast<unsigned>(len));
  }
}


}  // namespace

void pollSerial(uint32_t now) {
  while (hal_serial::available() > 0) {
    const int c = hal_serial::read();
    if (hal_serial::takeLineDropped()) g_st.reader.reset();   // a half line of a link that went away
    if (c < 0) break;
    if (!g_st.reader.feed(static_cast<char>(c))) continue;
    // Contract BL1 (decision 2): a Bluetooth peer may send heartbeats, `hello` and `snd` only.
    // A whole line comes from one link (hal_serial.h), so its last byte names it.
    if (hal_serial::lastReadFromLink() && !extras::linkLineAllowed(g_st.reader.line())) {
      hal_serial::printf("[m3] not over Bluetooth (len=%u)\n", static_cast<unsigned>(g_st.reader.length()));
      continue;
    }
    handleLine(g_st.reader.line(), g_st.reader.length(), now);
  }
}

}  // namespace status_app
