// Contract U2, H1 and H2: the Web Serial shim (src/flash/node-serial.ts) under esptool-js's own
// Transport and reset classes, on a fake device (SerialPortMock from serialport 13.0.0).
// H1 pass: every signal change reaches the device with both DTR and RTS at the values esptool-js
//          last asked for; the USB-Serial/JTAG reset (esptool-js lib/reset.js:53-69) arrives as
//          the expected sequence. Forbidden: a signal that was not named going back to true.
// H2 pass: bytes go both ways unchanged; after disconnect the port can be opened again.
// esptool-js is imported here only to drive the shim; under src/ only flasher.ts imports it (H8).
import assert from "node:assert/strict";
import { test } from "node:test";
import { SerialPortMock } from "serialport";
import { Transport, UsbJtagSerialReset } from "esptool-js";
import { NodeWebSerialPort, type SignalPort, type SignalPortFactory } from "../src/flash/node-serial.ts";

const MockBinding = SerialPortMock.binding;
const INFO = { usbVendorId: 0x303a, usbProductId: 0x1001 };

function spyFactory(sets: string[]): SignalPortFactory {
  return (path, baudRate) => {
    const port = new SerialPortMock({ path, baudRate, autoOpen: false });
    const set = port.set.bind(port);
    (port as any).set = (o: any, cb: any) => { sets.push(`${o.dtr ? "D1" : "D0"}${o.rts ? "R1" : "R0"}${o.brk ? "B1" : ""}`); return set(o, cb); };
    return port as unknown as SignalPort;
  };
}

test("H1 signals: each change sends both lines at their last values", async () => {
  MockBinding.reset();
  MockBinding.createPort("/dev/fake-flash", { echo: false, record: true });
  const sets: string[] = [];
  const dev = new NodeWebSerialPort("/dev/fake-flash", INFO, spyFactory(sets));
  await dev.open({ baudRate: 115200 });
  assert.deepEqual(sets, ["D0R0"], "opening sets both low");
  await dev.setSignals({ dataTerminalReady: true });
  await dev.setSignals({ requestToSend: false });
  await dev.setSignals({ requestToSend: true });
  await dev.setSignals({ dataTerminalReady: false, requestToSend: undefined });
  assert.deepEqual(sets, ["D0R0", "D1R0", "D1R0", "D1R1", "D0R1"]);
  await dev.close();
  await assert.rejects(dev.setSignals({ requestToSend: true }), /not open/);
});

test("H1 the USB-Serial/JTAG reset of esptool-js arrives as its sequence", async () => {
  MockBinding.reset();
  MockBinding.createPort("/dev/fake-flash", { echo: false, record: true });
  const sets: string[] = [];
  const dev = new NodeWebSerialPort("/dev/fake-flash", INFO, spyFactory(sets));
  const t = new Transport(dev as never);
  await t.connect(115200);
  sets.length = 0;
  await new UsbJtagSerialReset(t).reset();
  // lib/reset.js:58-69; every setRTS is followed by a setDTR with the same DTR (webserial.js:418-425).
  assert.deepEqual(sets, [
    "D0R0", "D0R0",   // setRTS(false)
    "D0R0",           // setDTR(false)
    "D1R0",           // setDTR(true)
    "D1R0", "D1R0",   // setRTS(false)
    "D1R1", "D1R1",   // setRTS(true)
    "D0R1",           // setDTR(false)
    "D0R1", "D0R1",   // setRTS(true)
    "D0R0", "D0R0",   // setRTS(false)
    "D0R0",           // setDTR(false)
  ]);
  assert.equal(t.getPid(), 0x1001);
  assert.equal(t.getVid(), 0x303a);
  await t.disconnect();
});

test("H2 bytes both ways; disconnect frees the port for another open", async () => {
  MockBinding.reset();
  MockBinding.createPort("/dev/fake-flash", { echo: true, record: true });
  const dev = new NodeWebSerialPort("/dev/fake-flash", INFO, spyFactory([]));
  const t = new Transport(dev as never, false, false);
  await t.connect(115200);
  void t.readLoop();
  const sent = new Uint8Array([0x01, 0xc0, 0xdb, 0x7f, 0x00]);
  await t.write(sent);                      // SLIP-framed by the Transport
  await new Promise((r) => setTimeout(r, 50));
  const back = t.peek();
  assert.deepEqual([...back], [0xc0, 0x01, 0xdb, 0xdc, 0xdb, 0xdd, 0x7f, 0x00, 0xc0], "echoed SLIP frame");
  await t.disconnect();
  assert.equal(dev.readable, null);
  assert.equal(dev.writable, null);
  await dev.open({ baudRate: 115200 });     // the fake port is not held by the first open
  await dev.close();
});

test("H2 an unplugged port ends the reader and close() still resolves", async () => {
  MockBinding.reset();
  MockBinding.createPort("/dev/fake-flash", { echo: false, record: true });
  const dev = new NodeWebSerialPort("/dev/fake-flash", INFO, (path, baudRate) => {
    const p = new SerialPortMock({ path, baudRate, autoOpen: false });
    setTimeout(() => p.close(), 30);
    return p as unknown as SignalPort;
  });
  await dev.open({ baudRate: 115200 });
  const reader = dev.readable!.getReader();
  const r = await reader.read();
  assert.equal(r.done, true);
  reader.releaseLock();
  await dev.close();
});
