// smolino persona logic — Snapshot -> which persona to show and when the panel
// goes dark (upstream derive() and one-shot, plus the smolino rules noted
// below), plain C++ (no Arduino), host-tested in test/test_app_logic. Times are
// millis() values passed in by the caller; all comparisons use unsigned
// differences, so millis() wrap-around is safe.
#pragma once
#include <stdint.h>

#include "heartbeat.h"
#include "app_config.h"

namespace app {

// Same order as upstream PersonaState (src/main.cpp:32) and the species state
// table (src/buddy.h, states[7]): the value is passed straight to buddyTick().
enum Persona : uint8_t { kSleep, kIdle, kBusy, kAttention, kCelebrate, kDizzy, kHeart, kPersonaCount };
const char* personaName(Persona p);

// Which of the seven upstream personas draws a scene (contract H step 4): the
// ASCII buddy and a pet pack without a picture for the scene show this one.
//   thinking, working, subagent, compact -> busy
//   permission, notify                   -> attention
//   done -> celebrate, error -> dizzy, sleep -> sleep, idle and none -> idle
Persona scenePersona(Scene s);
// The pet pack state table slot of a scene (pet_pack.h): its own slot for
// thinking, subagent, compact, permission and notify, else scenePersona(). A
// pack without that slot draws the stand-in itself (pet::Pack::resolve).
int scenePackState(Scene s);

// The `state <arg>` test command (status_app.cpp). A persona name first (sleep and idle
// are both a persona and a scene), else a scene name, else "auto". On success `persona`
// is the persona to force (the scene's persona for a scene, kPersonaCount for "auto") and
// `scene` the scene (kSceneNone for a persona or "auto"). False for any other word, and
// both are left as they were.
bool parseStateArg(const char* arg, Persona& persona, Scene& scene);
// What a forced state is called in the log and in `s`: the scene's word, else the
// persona's, else "auto" (persona kPersonaCount: not forced).
const char* forcedName(Persona persona, Scene scene);

// ---------------------------------------------------------------- state
class StateMachine {
 public:
  void begin(uint32_t now);                        // boot: not connected, blank timer starts
  // Stores the snapshot. For a heartbeat without "st" (line protocol 1), a msg
  // that starts with kErrPrefix and differs from the previous msg also
  // triggers a dizzy one-shot of kErrDizzyMs (an identical keepalive does not
  // repeat it). With "st" the daemon times the error state itself.
  void onHeartbeat(const Snapshot& s, uint32_t now);
  void triggerOneShot(Persona p, uint32_t durMs, uint32_t now);   // upstream main.cpp:487-490
  // Active persona after one-shot; a change of scene or persona is activity.
  Persona update(uint32_t now);
  // The scene update() last worked out (kScError during the dizzy one-shot,
  // kScIdle before the first update()). Never kSceneNone.
  Scene scene() const { return lastScene_; }
  bool connected(uint32_t now) const;              // heartbeat within kConnectedMs
  // Contract Q: whether a heartbeat ever came, and when the last one did (the usage screen
  // counts the age of its numbers on from there, also while the PC is gone).
  bool hadHeartbeat() const { return haveHb_; }
  uint32_t lastHeartbeatMs() const { return lastHbMs_; }
  // No activity for kBlankAfterMs. Activity = boot, a change of running/waiting/
  // completed/scene in a heartbeat, or a scene or persona change seen by
  // update(). Identical keepalive heartbeats are not activity.
  bool blank(uint32_t now) const;
  // Something the user did at the board (a button): activity, so the blank
  // timer starts over and a blank panel wakes.
  void poke(uint32_t now) { lastActivityMs_ = now; }
  const Snapshot& snapshot() const { return snap_; }

 private:
  // The heartbeat's "st" when it has one. Without it, the counts in upstream's
  // order (main.cpp:479-485): waiting -> permission, completed -> done,
  // running -> working, plus: connected with total == 0 -> sleep (upstream:
  // idle). Not connected stays idle.
  Scene derive(uint32_t now) const;
  Snapshot snap_ = {};
  bool     haveHb_ = false;
  uint32_t lastHbMs_ = 0;
  uint32_t lastActivityMs_ = 0;
  Persona  lastPersona_ = kIdle;                   // boot persona (not connected) is idle
  Scene    lastScene_ = kScIdle;
  bool     oneShot_ = false;
  Persona  oneShotP_ = kIdle;
  uint32_t oneShotUntil_ = 0;
};

}  // namespace app
