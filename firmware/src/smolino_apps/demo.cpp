// smolino demo mode (see demo.h). Moved from status_app.cpp in refactoring R3; the table and
// the bodies are the ones that were there.
#include "demo.h"

#include <string.h>

#include "app_config.h"
#include "hal_serial.h"

namespace demo {
namespace {

// Demo scenarios: upstream data.h _FAKES (names used as msg) gave the five
// that the counts can tell apart; contract H adds a scene to each and five
// more, so that every scene is seen once.
struct DemoScenario { const char* name; uint8_t total, running, waiting; bool completed; app::Scene scene; };
constexpr DemoScenario kDemoScenarios[] = {
    {"asleep", 0, 0, 0, false, app::kScSleep},      {"one idle", 1, 0, 0, false, app::kScIdle},
    {"thinking", 1, 1, 0, false, app::kScThinking}, {"busy", 4, 3, 0, false, app::kScWorking},
    {"2 agents", 1, 1, 0, false, app::kScSubagent}, {"compacting", 1, 1, 0, false, app::kScCompact},
    {"attention", 2, 1, 1, false, app::kScPermission}, {"needs input", 1, 0, 0, false, app::kScNotify},
    {"completed", 1, 0, 0, true, app::kScDone},     {"err:demo", 1, 0, 0, false, app::kScError},
};
constexpr size_t kDemoScenarioCount = sizeof(kDemoScenarios) / sizeof(kDemoScenarios[0]);

size_t   g_demoIdx = 0;
uint32_t g_demoNextMs = 0;
bool     g_demo = false;   // last: a 1-byte flag after the 4-byte ones leaves no padding

}  // namespace

bool active() { return g_demo; }

void toggle(uint32_t now) {
  g_demo = !g_demo;
  g_demoIdx = 0;
  g_demoNextMs = now;
  hal_serial::printf("[m3] demo %s\n", g_demo ? "on" : "off");
}

void tick(uint32_t now, app::StateMachine& sm) {
  if (!g_demo || static_cast<int32_t>(now - g_demoNextMs) < 0) return;
  const DemoScenario& f = kDemoScenarios[g_demoIdx];
  app::Snapshot s = {};
  s.total = f.total;
  s.running = f.running;
  s.waiting = f.waiting;
  s.completed = f.completed;
  s.scene = f.scene;
  strncpy(s.msg, f.name, sizeof(s.msg) - 1);
  sm.onHeartbeat(s, now);
  hal_serial::printf("[m3] demo %u/%u %s\n", static_cast<unsigned>(g_demoIdx + 1),
                static_cast<unsigned>(kDemoScenarioCount), f.name);
  g_demoIdx = (g_demoIdx + 1) % kDemoScenarioCount;
  g_demoNextMs = now + cfg::kDemoStepMs;
}

}  // namespace demo
