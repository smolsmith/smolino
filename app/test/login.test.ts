// Open at login (P4 step 6).
// Pass: offered only in a packaged app; the answer is what the system reports afterwards.
// Forbidden: a login item registered from a development run (it would open the bare Electron
// binary at login); "enabled" reported from the value asked for instead of the one read back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loginStatus, setLogin } from "../src/main/login.ts";

function fakeApp(isPackaged: boolean, honours = true) {
  const calls: unknown[] = [];
  let open = false;
  return {
    calls,
    isPackaged,
    getLoginItemSettings: () => ({ openAtLogin: open }) as any,
    setLoginItemSettings: (s: { openAtLogin?: boolean }) => { calls.push(s); if (honours) open = s.openAtLogin === true; },
  };
}

test("L1 development run: not available, nothing registered", () => {
  const app = fakeApp(false);
  assert.deepEqual(loginStatus(app), { available: false, enabled: false });
  assert.deepEqual(setLogin(app, true), { available: false, enabled: false });
  assert.deepEqual(app.calls, []);
});

test("L2 packaged: on and off, status read back", () => {
  const app = fakeApp(true);
  assert.deepEqual(loginStatus(app), { available: true, enabled: false });
  assert.deepEqual(setLogin(app, true), { available: true, enabled: true });
  assert.deepEqual(setLogin(app, false), { available: true, enabled: false });
  assert.deepEqual(app.calls, [{ openAtLogin: true }, { openAtLogin: false }]);
});

test("L3 a change the system did not take is reported as it is", () => {
  const app = fakeApp(true, false);
  assert.deepEqual(setLogin(app, true), { available: true, enabled: false });
});
