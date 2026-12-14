// smolino persona logic (see persona.h). No Arduino headers: this file is also
// built by env native-test.
#include "persona.h"

#include "pet_pack.h"

#include <string.h>

namespace app {

const char* personaName(Persona p) {
  // Upstream names (src/main.cpp stateNames).
  static const char* const kNames[kPersonaCount] = {
      "sleep", "idle", "busy", "attention", "celebrate", "dizzy", "heart"};
  return p < kPersonaCount ? kNames[p] : "idle";
}

Persona scenePersona(Scene s) {
  switch (s) {
    case kScSleep:      return kSleep;
    case kScThinking:
    case kScWorking:
    case kScSubagent:
    case kScCompact:    return kBusy;
    case kScPermission:
    case kScNotify:     return kAttention;
    case kScDone:       return kCelebrate;
    case kScError:      return kDizzy;
    default:            return kIdle;   // kScIdle, kSceneNone, out of range
  }
}

bool parseStateArg(const char* arg, Persona& persona, Scene& scene) {
  Persona f = kPersonaCount;
  for (int i = 0; i < kPersonaCount; i++) {
    if (strcmp(arg, personaName(static_cast<Persona>(i))) == 0) f = static_cast<Persona>(i);
  }
  const Scene sc = f < kPersonaCount ? kSceneNone : sceneFromName(arg);
  if (f >= kPersonaCount && sc == kSceneNone && strcmp(arg, "auto") != 0) return false;
  persona = sc != kSceneNone ? scenePersona(sc) : f;
  scene = sc;
  return true;
}

const char* forcedName(Persona persona, Scene scene) {
  return scene != kSceneNone ? sceneName(scene) : persona < kPersonaCount ? personaName(persona) : "auto";
}

int scenePackState(Scene s) {
  switch (s) {
    case kScThinking:   return pet::kStThinking;
    case kScSubagent:   return pet::kStSubagent;
    case kScCompact:    return pet::kStCompact;
    case kScPermission: return pet::kStPermission;
    case kScNotify:     return pet::kStNotify;
    default:            return scenePersona(s);
  }
}

// ================================================================ StateMachine
void StateMachine::begin(uint32_t now) {
  *this = StateMachine();
  lastActivityMs_ = now;
}

void StateMachine::onHeartbeat(const Snapshot& s, uint32_t now) {
  // Burn-in timer: only a change of running/waiting/completed is activity.
  // An identical keepalive (daemon sends one every 10 s) keeps the
  // connection alive but does not keep the panel lit (user decision
  // 2026-11-09). total and msg changes alone are not activity either.
  // The scene (line protocol 2) counts like the counts: thinking <-> working
  // is the agent doing something.
  if (s.running != snap_.running || s.waiting != snap_.waiting ||
      s.completed != snap_.completed || s.scene != snap_.scene) {
    lastActivityMs_ = now;
  }
  // smolino addition (user decision 2026-11-11, not in upstream): a new
  // "err:..." msg shows dizzy once. Compared with the previous msg, so the
  // 10 s keepalives that repeat it do not trigger again. The one-shot is a
  // persona change, which update() counts as activity (wakes a blank panel).
  // Only for a heartbeat without "st": a daemon that sends it shows the error
  // through the scene (2 s, daemon ERROR_HOLD_MS) and the two must not add up.
  const size_t plen = sizeof(cfg::kErrPrefix) - 1;
  if (s.scene == kSceneNone && strncmp(s.msg, cfg::kErrPrefix, plen) == 0 &&
      strcmp(s.msg, snap_.msg) != 0) {
    triggerOneShot(kDizzy, cfg::kErrDizzyMs, now);
  }
  snap_ = s;
  haveHb_ = true;
  lastHbMs_ = now;
}

void StateMachine::triggerOneShot(Persona p, uint32_t durMs, uint32_t now) {
  oneShot_ = true;
  oneShotP_ = p;
  oneShotUntil_ = now + durMs;
}

bool StateMachine::connected(uint32_t now) const {
  return haveHb_ && (now - lastHbMs_) <= cfg::kConnectedMs;
}

bool StateMachine::blank(uint32_t now) const {
  return (now - lastActivityMs_) >= cfg::kBlankAfterMs;
}

Scene StateMachine::derive(uint32_t now) const {
  // Not connected stays idle, as upstream: with the "not connected" text it
  // tells "daemon off" from "no sessions".
  if (!connected(now)) return kScIdle;
  // Line protocol 2: the daemon already chose (daemon/src/sessions.ts STATES
  // is its priority order).
  if (snap_.scene > kSceneNone && snap_.scene < kSceneCount) return static_cast<Scene>(snap_.scene);
  // Line protocol 1: the counts, in the order of upstream derive()
  // (src/main.cpp:479-485), with two smolino differences: the busy threshold
  // is cfg::kBusyRunningMin instead of upstream's 3, and "connected, no
  // session at all" is sleep, where upstream returns idle ("connected, 0+
  // sessions ... hang out"; user decision 2026-11-11). scenePersona() maps
  // these four back to the personas this function used to return.
  if (snap_.waiting > 0)                     return kScPermission;
  if (snap_.completed)                       return kScDone;
  if (snap_.running >= cfg::kBusyRunningMin) return kScWorking;
  if (snap_.total == 0)                      return kScSleep;
  return kScIdle;
}

Persona StateMachine::update(uint32_t now) {
  // Upstream: activeState holds the one-shot until oneShotUntil, then follows
  // the derived state (src/main.cpp:487-490, :1002).
  Persona p;
  Scene sc;
  if (oneShot_ && static_cast<int32_t>(now - oneShotUntil_) < 0) {
    p = oneShotP_;
    sc = p == kDizzy ? kScError : derive(now);
  } else {
    oneShot_ = false;
    sc = derive(now);
    p = scenePersona(sc);
  }
  // A change (including working -> idle when the connection goes stale) is
  // activity for the burn-in timer.
  if (p != lastPersona_ || sc != lastScene_) {
    lastPersona_ = p;
    lastScene_ = sc;
    lastActivityMs_ = now;
  }
  return p;
}

}  // namespace app
