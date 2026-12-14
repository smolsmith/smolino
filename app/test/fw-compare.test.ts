// Contract U1: the board's firmware next to the one this app carries.
// Pass: each of the seven verdicts comes out for its case; the manifest is read only in its
// exact shape; the page wording names what an update adds.
// Forbidden: "same" without an elf from the board; "update" offered when the board is newer
// in any number; a manifest of another shape (or too big) half-read.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createUpdater, readManifest } from "../src/main/updater.ts";
import {
  backupLabel, backupTimeText, compareFirmware, firmwareEventForLog, firmwareResultText, firmwareStageText, installBlockText, installPetHint,
  MANIFEST_MAX_BYTES, freeVerdictText, parseManifest, recoveryBackupLabel, verdictText, writeBlockText,
  type BoardHelloLike, type FwManifest,
} from "../src/shared/fw-compare.ts";
import type { FirmwareEvent, FirmwareStage } from "../src/shared/api.ts";
import { setLang } from "../src/shared/i18n/index.ts";

// Contract I18N: these tests check the Korean wording.
setLang("ko");
const INSTALL_PET_HINT = installPetHint(), BACKUP_LABEL = backupLabel(), RECOVERY_BACKUP_LABEL = recoveryBackupLabel();

const ELF = "9627d340b9181a5e";
const MANIFEST: FwManifest = {
  schema: 3, env: "amoled216-m3", tag: "u1",
  numbers: { protocol: 2, pet: 1, pack: 2, snd: 1, sfx: 1, use: 1 },
  elf: ELF, size: 879_632, sha256: "0f92c61fd1935b0e822cf688b0b311e75969549228e9e2861b062d6cac25fa20",
  commit: "07e00f9edec9ef5d04ca096741554fd62ae01b47", dirty: false, built: "2026-11-27T05:04:30.214Z",
  partitions: { size: 3072, md5: "0123456789abcdef0123456789abcdef" },
  install: { bootloader: { size: 19968, md5: "fedcba9876543210fedcba9876543210" } },
};
const board = (o: Partial<BoardHelloLike> = {}): BoardHelloLike => ({
  status: "ok", protocol: 2, firmware: "u1", petProtocol: 1, packVersion: 2, sound: 1, sfx: 1, use: 1, elf: ELF, ...o,
});
const NOTHING: BoardHelloLike = {
  status: "unknown", protocol: null, firmware: null, petProtocol: null, packVersion: null, sound: null, sfx: null, use: null, elf: null, ble: null,
};

test("F1 the seven verdicts", () => {
  assert.deepEqual(compareFirmware(board(), null), { kind: "no-manifest" });
  assert.deepEqual(compareFirmware(null, MANIFEST), { kind: "no-board" });
  assert.deepEqual(compareFirmware(NOTHING, MANIFEST), { kind: "no-board" });
  assert.deepEqual(compareFirmware({ ...NOTHING, status: "asking" }, MANIFEST), { kind: "no-board" });
  assert.deepEqual(compareFirmware({ ...NOTHING, status: "no-answer" }, MANIFEST), { kind: "no-answer" });
  assert.deepEqual(compareFirmware(board(), MANIFEST), { kind: "same" });
  assert.deepEqual(compareFirmware(board({ elf: "0000000000000000" }), MANIFEST), { kind: "different", boardHasId: true });
  // The board on now (fw 3b0f429, tag q1): same numbers, no build id.
  assert.deepEqual(compareFirmware(board({ firmware: "q1", elf: null }), MANIFEST), { kind: "different", boardHasId: false });
  // Firmware 3b7288f (sf1): no usage screen.
  assert.deepEqual(compareFirmware(board({ firmware: "sf1", use: 0, elf: null }), MANIFEST), { kind: "update", gained: ["use"] });
  // Firmware f6a77a0 (p4): protocol 1, pack 1, no sound.
  assert.deepEqual(compareFirmware(board({ status: "board-older", protocol: 1, firmware: "p4", packVersion: 1, sound: 0, sfx: 0, use: 0, elf: null }), MANIFEST),
    { kind: "update", gained: ["protocol", "pack", "snd", "sfx", "use"] });
  assert.deepEqual(compareFirmware(board({ status: "app-older", protocol: 3, elf: null }), MANIFEST), { kind: "board-newer", higher: ["protocol"] });
});

test("F2 forbidden: same without an elf, update when the board is newer anywhere", () => {
  // A board without elf= is never "same", whatever its numbers and tag.
  assert.notEqual(compareFirmware(board({ elf: null }), MANIFEST).kind, "same");
  // Higher in one number, lower in another: not offered as an update (that would take something away).
  assert.deepEqual(compareFirmware(board({ use: 0, packVersion: 3, elf: null }), MANIFEST),
    { kind: "board-newer", higher: ["pack"] });
  // An answered status with a missing number (should not happen) is not compared.
  assert.deepEqual(compareFirmware(board({ use: null }), MANIFEST), { kind: "no-board" });
});

test("F3 the manifest: exactly its shape or nothing", () => {
  const text = JSON.stringify(MANIFEST);
  assert.deepEqual(parseManifest(text), MANIFEST);
  const bad: Array<[string, unknown]> = [
    ["schema", 1], ["schema", 2], ["schema", 4], ["env", "Amoled"], ["tag", "U1"], ["tag", "a".repeat(17)], ["elf", ELF.toUpperCase()], ["elf", ELF.slice(1)],
    ["sha256", "0".repeat(63)], ["commit", "07e00f9"], ["dirty", "no"], ["built", "yesterday"], ["size", 0], ["size", 0x640001],
    ["size", 1.5], ["numbers", { ...MANIFEST.numbers, use: -1 }], ["numbers", { ...MANIFEST.numbers, extra: 1 }],
    ["numbers", { protocol: 2 }], ["numbers", [2, 1, 2, 1, 1, 1]],
    // contract U2 (H9): the partition table entry
    ["partitions", undefined], ["partitions", { size: 3072 }], ["partitions", { size: 3072, md5: "0".repeat(31) }],
    ["partitions", { size: 3072, md5: "A".repeat(32) }], ["partitions", { size: 3073, md5: "0".repeat(32) }],
    ["partitions", { size: 0xc20, md5: "0".repeat(32) }], ["partitions", { size: 0, md5: "0".repeat(32) }],
    ["partitions", { size: 3072, md5: "0".repeat(32), extra: 1 }],
    // contract U3 (M1): the bootloader entry
    ["install", undefined], ["install", {}], ["install", { bootloader: { size: 19968 } }],
    ["install", { bootloader: { size: 19968, md5: "A".repeat(32) } }], ["install", { bootloader: { size: 0x8001, md5: "0".repeat(32) } }],
    ["install", { bootloader: { size: 16, md5: "0".repeat(32) } }], ["install", { bootloader: { size: 19968.5, md5: "0".repeat(32) } }],
    ["install", { bootloader: { size: 19968, md5: "0".repeat(32), extra: 1 } }],
    ["install", { bootloader: { size: 19968, md5: "0".repeat(32) }, extra: 1 }],
  ];
  for (const [k, v] of bad) assert.equal(parseManifest(JSON.stringify({ ...MANIFEST, [k]: v })), null, `${k}=${JSON.stringify(v)}`);
  assert.equal(parseManifest(JSON.stringify({ ...MANIFEST, extra: 1 })), null, "an unknown key");
  const { elf: _e, ...noElf } = MANIFEST;
  assert.equal(parseManifest(JSON.stringify(noElf)), null, "a missing key");
  assert.equal(parseManifest("{"), null);
  assert.equal(parseManifest("[]"), null);
  assert.equal(parseManifest(JSON.stringify({ ...MANIFEST, env: "x" }) + " ".repeat(MANIFEST_MAX_BYTES)), null, "too big");
  assert.deepEqual(parseManifest(JSON.stringify({ ...MANIFEST, commit: "" })), { ...MANIFEST, commit: "" }, "commit unknown");
});

const dir = mkdtempSync(join(tmpdir(), "smolino-fw-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("F4 the updater reads the file each time; without write dependencies it never can write", async () => {
  const file = join(dir, "manifest.json");
  const u = createUpdater(file, join(dir, "firmware.bin"));
  let c = await u.check(board());
  assert.deepEqual([c.canWrite, c.verdict.kind, c.bundled], [false, "no-manifest", null]);
  writeFileSync(file, JSON.stringify(MANIFEST));
  c = await u.check(board());
  assert.equal(c.verdict.kind, "same");
  assert.deepEqual(c.bundled, { tag: "u1", elf: ELF, commit: MANIFEST.commit, dirty: false, built: MANIFEST.built });
  assert.deepEqual(c.board, { tag: "u1", elf: ELF });
  assert.equal((await u.check(null)).board, null);
  writeFileSync(file, "x".repeat(MANIFEST_MAX_BYTES + 1));
  assert.equal(readManifest(file), null, "too big");
  assert.equal(readManifest(dir), null, "a folder");
});

test("F5 page wording: what an update adds, and a line for every verdict", () => {
  assert.equal(verdictText({ kind: "update", gained: ["sfx", "use"] }).head, "업데이트하면 켜지는 기능: 사운드 팩, 사용량 화면");
  assert.equal(verdictText({ kind: "same" }).tone, "ok");
  assert.match(verdictText({ kind: "board-newer", higher: ["protocol"] }).detail, /새 통신 규약/);
  // No build ids, commits or development terms on the page (2026-11-27): every firmware text.
  const DEV = /U1|빌드|커밋|npm|pio|터미널|데몬|프로토콜|포트|파티션|stub|elf/i;
  const texts: string[] = [];
  for (const v of [{ kind: "different", boardHasId: false }, { kind: "different", boardHasId: true }, { kind: "same" },
    { kind: "no-manifest" }, { kind: "no-board" }, { kind: "no-answer" }, { kind: "board-newer", higher: ["use"] },
    { kind: "update", gained: ["use"] }] as const) {
    const t = verdictText(v);
    texts.push(t.head, t.detail);
  }
  for (const b of ["check-mode", "closing", "no-manifest", "no-image", "no-daemon", "no-board", "not-smolino", "transferring", "flashing"] as const) {
    texts.push(writeBlockText(b));
  }
  texts.push(...(["release", "connect", "check", "backup", "write", "reset", "reconnect"] as FirmwareStage[]).map(firmwareStageText));
  for (const failure of ["blocked", "cancelled", "busy", "no-board", "many-boards", "image", "connect", "chip", "stub", "layout", "write", "reset"] as const) {
    const t = firmwareResultText({ fw: "error", failure, wrote: failure === "write" });
    if (t !== null) texts.push(t.head, t.detail);
  }
  for (const build of ["same", "different", "unknown"] as const) {
    const t = firmwareResultText({ fw: "done", ms: 7000, build })!;
    texts.push(t.head, t.detail);
  }
  // Contract U3: the first install's lines too.
  for (const b of ["is-smolino", "asking", "no-image", "check-mode", "no-board", "transferring"] as const) texts.push(installBlockText(b));
  for (const failure of ["blocked", "busy", "no-board", "many-boards", "image", "connect", "chip", "stub", "backup", "write", "reset"] as const) {
    const t = firmwareResultText({ fw: "error", failure, wrote: failure === "write", mode: "install" });
    if (t !== null) texts.push(t.head, t.detail);
  }
  const refusals = ["flash-size", "psram", "partitions", "secure-boot", "encryption", "secure-download", "unknown"] as const;
  const refusalLines = refusals.map((install) => firmwareResultText({ fw: "error", failure: "layout", wrote: false, mode: "install", install })!.detail);
  assert.equal(new Set(refusalLines).size, refusals.length, "one line per refusal");
  texts.push(...refusalLines);
  for (const build of ["same", "different", "unknown"] as const) {
    const t = firmwareResultText({ fw: "done", ms: 7000, build, mode: "install" })!;
    texts.push(t.head, t.detail);
  }
  assert.notEqual(installBlockText("is-smolino"), writeBlockText("not-smolino"));
  for (const t of texts) assert.ok(!DEV.test(t), t);
  assert.equal(verdictText({ kind: "different", boardHasId: true }).detail, "");
  const heads = new Set(
    (["no-manifest", "no-board", "no-answer", "same"] as const).map((kind) => verdictText({ kind }).head)
      .concat([verdictText({ kind: "update", gained: ["use"] }).head, verdictText({ kind: "board-newer", higher: ["use"] }).head,
               verdictText({ kind: "different", boardHasId: true }).head]),
  );
  assert.equal(heads.size, 7, "seven verdicts, seven different lines");
});

// F6 pass (contract U3): once the backup was saved, every result names its full path, done and
//    error alike; only an install's done adds the pet hint. Forbidden: a result after a saved
//    backup without the path; the hint on an update.
test("F6 the backup's path on every result after it, the pet hint on an install only", () => {
  const saved = "/home/x/.smolino/backup/board-backup-20261128-091659.bin";
  const results: FirmwareEvent[] = [
    ...(["same", "different", "unknown"] as const).map((build): FirmwareEvent => ({ fw: "done", ms: 7000, build, mode: "install", backup: saved })),
    ...(["connect", "chip", "stub", "layout", "write", "reset"] as const)
      .map((failure): FirmwareEvent => ({ fw: "error", failure, wrote: failure === "write" || failure === "reset", mode: "install", backup: saved })),
  ];
  for (const e of results) {
    const t = firmwareResultText(e)!;
    assert.ok(t.detail.endsWith(`${BACKUP_LABEL}: ${saved}`), JSON.stringify(e));
  }
  assert.ok(firmwareResultText({ fw: "done", ms: 7000, build: "same", mode: "install" })!.detail.includes(INSTALL_PET_HINT));
  for (const build of ["same", "different", "unknown"] as const) {
    const t = firmwareResultText({ fw: "done", ms: 7000, build })!;
    assert.ok(!t.detail.includes(INSTALL_PET_HINT) && !t.detail.includes(BACKUP_LABEL), build);
  }
  assert.ok(!firmwareResultText({ fw: "error", failure: "write", wrote: true, mode: "install" })!.detail.includes(BACKUP_LABEL));
  assert.equal(firmwareResultText({ fw: "error", failure: "cancelled", wrote: false, mode: "install" }), null);
});

// L1 pass (contract U3): the app log keeps the backup's file name only. Forbidden: its folder
//    (the home path) in a log line.
test("L1 the log line carries the backup's file name, not its folder", () => {
  for (const path of ["/home/x/.smolino/backup/b.bin", "C:\\Users\\x\\.smolino\\backup\\b.bin"]) {
    for (const e of [
      { fw: "done", ms: 1, build: "same", mode: "install", backup: path },
      { fw: "error", failure: "write", wrote: true, mode: "install", backup: path },
    ] as FirmwareEvent[]) {
      const line = JSON.stringify(firmwareEventForLog(e));
      assert.ok(line.includes('"backup":"b.bin"') && !line.includes(".smolino") && !line.includes("home") && !line.includes("Users"), line);
    }
  }
  const plain: FirmwareEvent = { fw: "done", ms: 1, build: "same" };
  assert.equal(firmwareEventForLog(plain), plain);
});

// F7 pass: no backup is called the original (a half-written board can pass as a first install
//    after the app restarted); a recovery install's backup says it is not the board as shipped.
//    Forbidden: "원본" on any result; the recovery note on a first install's backup.
test("F7 no backup is called the original; a recovery backup says it is not as shipped", () => {
  const saved = "/home/x/.smolino/backup/b.bin";
  const NOT_SHIPPED = "처음 출고된 상태가 아닐 수 있어요";
  for (const recovering of [true, undefined] as const) {
    for (const e of [
      { fw: "done", ms: 1, build: "same", mode: "install", backup: saved, ...(recovering ? { recovering } : {}) },
      { fw: "error", failure: "write", wrote: true, mode: "install", backup: saved, ...(recovering ? { recovering } : {}) },
    ] as FirmwareEvent[]) {
      const d = firmwareResultText(e)!.detail;
      assert.ok(!d.includes("원본"), d);
      assert.equal(d.endsWith(`${RECOVERY_BACKUP_LABEL}: ${saved}`), recovering === true, d);
      assert.equal(d.includes(NOT_SHIPPED), recovering === true, d);
    }
  }
});

// F8 pass (contract R): every restore result has its own line, none in development terms; a
//    refusal after reading says why (another board); "image" says the file, not the app's image;
//    the backup's time is shown in local time. Forbidden: an install or update line for a restore.
test("F8 restore wording", () => {
  const DEV = /U1|빌드|커밋|npm|pio|터미널|데몬|프로토콜|포트|파티션|stub|elf|MAC|해시/i;
  const done = firmwareResultText({ fw: "done", ms: 95_000, build: "unknown", mode: "restore" })!;
  assert.equal(done.tone, "ok");
  assert.match(done.head, /되돌렸어요/);
  assert.ok(done.detail.includes("95초") && done.detail.includes("처음 설치"));
  assert.ok(!done.detail.includes(INSTALL_PET_HINT));
  const texts = [done.head, done.detail];
  for (const failure of ["blocked", "busy", "no-board", "many-boards", "image", "connect", "chip", "stub", "write", "reset"] as const) {
    const t = firmwareResultText({ fw: "error", failure, wrote: failure === "write" || failure === "reset", mode: "restore" })!;
    texts.push(t.head, t.detail);
  }
  const refusals = ["board", "flash-size", "psram", "secure-boot", "encryption", "secure-download", "unknown"] as const;
  const lines = refusals.map((restore) => firmwareResultText({ fw: "error", failure: "layout", wrote: false, mode: "restore", restore })!.detail);
  assert.equal(new Set(lines).size, refusals.length);
  assert.match(lines[0]!, /이 백업을 만든 보드가 아니에요/);
  texts.push(...lines);
  assert.match(firmwareResultText({ fw: "error", failure: "image", wrote: false, mode: "restore" })!.head, /백업 파일/);
  assert.match(firmwareResultText({ fw: "error", failure: "write", wrote: true, mode: "restore" })!.detail, /같은 백업으로 다시/);
  for (const t of texts) assert.ok(!DEV.test(t), t);
  const local = new Date(2026, 10, 28, 9, 16, 59);
  assert.equal(backupTimeText(local.toISOString()), "2026-11-28 09:16");
  assert.equal(backupTimeText("nope"), "알 수 없는 시각");
});

// Contract F1, F1-H6 (docs/decisions/0012): the free edition's comparison card. A Smolino board
// with another build is told to restore and then install first (never offered an update); the
// other verdicts read as before, without the update's details. The page shows this card in
// place of the update card (pages/FirmwarePage.tsx BuildCard; the package check T8d sees it).
test("F1-H6 free edition: another build is told how to match it, nothing offers an update", () => {
  const other = "보드 펌웨어가 이 앱과 다른 빌드예요. 이 앱은 Smolino 펌웨어가 있는 보드에 쓰지 않아요. 맞추려면 '백업으로 되돌리기'로 처음 상태로 돌린 뒤 '처음 설치'를 해 주세요.";
  for (const v of [{ kind: "board-newer", higher: ["use"] }, { kind: "update", gained: ["pet"] }, { kind: "different", boardHasId: true }] as const) {
    assert.deepEqual(freeVerdictText(v), { tone: "warn", head: other, detail: "" }, v.kind);
  }
  for (const v of [{ kind: "same" }, { kind: "no-board" }, { kind: "no-answer" }, { kind: "no-manifest" }] as const) {
    assert.deepEqual(freeVerdictText(v), { ...verdictText(v), detail: "" }, v.kind);
    assert.ok(!freeVerdictText(v).head.includes("업데이트하면"), v.kind);
  }
  assert.equal(writeBlockText("edition"), "이 앱은 Smolino 펌웨어가 있는 보드에 쓰지 않아요. 처음 설치와 되돌리기만 해요.");
});
