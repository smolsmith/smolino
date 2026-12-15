// Contract U4 S4: checks a packaged mac app (npm run dist:mac -> release/mac-arm64/Smolino - free.app).
// Usage: node tools/check-package.mjs [--pro] [path/to/the.app]
// Contract F1 (docs/decisions/0012, F1-H4): two editions. Without --pro the free edition
// (package.json "build"): no paid package (tools/edition-facts.mjs PRO_PACKAGES), no Bluetooth
// usage text, no sprout frames, the free preload script, and its firmware page offers no update
// (T8d, F1-H6). With --pro the paid edition (electron-builder.pro.mjs -> release-pro/mac-arm64/
// Smolino.app): the checks as before F1, with its own name, icon and preload script.
// Names and icons since 2026-12-07: the free app "Smolino - free" with the ribboned icon
// (resources/mac/icon-free.icns), the paid app "Smolino" with the plain one (icon.icns).
// Read only on the app. Runs the app's own executable a few times: as Node for the two
// Claude Code scripts (no daemon), and in its self-check mode (SMOLINO_APP_CHECK=1) with a
// temporary SMOLINO_HOME, socket, user-data folder and Claude Code home, and no board
// (SMOLINO_APP_PORT=none): the user's smolino home, socket, Claude Code settings and app
// user-data folder are not used, and no board is touched. Whether Electron itself writes
// anywhere else under ~/Library during such a run is not checked [미확인].
//   T5 contents: the files in app.asar are only the ones meant (no source maps, .ts sources,
//      tests, tools, .pio/.elf, sprout clips or work files), no home path in our files,
//      in any packaged file (app.asar with its dependencies, app.asar.unpacked, Resources),
//      app.asar.unpacked holds only serialport's and noble's native packages, Resources holds the two scripts, the sprout frames and the firmware files, each equal
//      to the source it was copied from; contract BL3: the packages macOS never loads for
//      Bluetooth (noble's HCI socket and usb, patch-package and what only they need) are left
//      out, nothing a shipped package needs is missing, and nothing is shipped that no shipped
//      package needs; Info.plist carries the Bluetooth usage text (contract I18N: in English, and
//      in four languages in Resources/<lang>.lproj/InfoPlist.strings, T5m/T5n)
//   T6 security: fuses as decided (FUSES_DECIDED below, fixed here), in the binary and in
//      package.json "build.electronFuses"; the settings window sandboxed, context-isolated,
//      without node integration, with webSecurity, and DevTools do not open when asked
//      (self-check output)
//   T7 the packaged hook, app executable as Node, no daemon: no output, exit 0; the status line
//      prints its text. The first run after a build is slow (macOS checks the new signature,
//      [추측]; measured 1.5 s, then 40-50 ms), so the time is printed, not judged
//   T8 self-check of the packaged app: daemon running, page loaded without node, the bundled
//      firmware read from Resources (firmware page shows its tag), writes blocked (check-mode)
//   T9 a packaged app outside /Applications refuses to install the Claude Code connection
// Contract F2 (0012 §4-5, the paid edition's license):
//   T5r free: no license code (no Polar address) in the main process files. Paid: the license
//      built in is production with an organization set; a sandbox build (npm run
//      dist:mac:pro:sandbox) passes only with --allow-sandbox (development and test packages: a
//      sandbox key is free to anyone, so a sandbox package must never be the one sold)
//   T8f paid: without a license file the self-check run is locked (no daemon, the license page);
//      the other paid self-check runs get a license file in their temporary home (the app trusts
//      the file, decision "honest user level"), built for the edition's environment and this
//      version, so they ask Polar nothing. Free: no gate in the state
// Contract RL1 (first free release, 0012 §4-7):
//   T10a free: Resources holds THIRD_PARTY_NOTICES.txt, equal to resources/THIRD_PARTY_NOTICES.txt
//      (with T5e, T5f); it names Electron and its two notice files
//   T10b free: every npm package shipped (app.asar and app.asar.unpacked, nested ones too) is
//      named in its component list (PART A and B, before "PART C.": the license texts would let a
//      common word such as "debug" or "ms" pass without an entry, 2026-12-14 review). The renderer bundle's React packages ship in node_modules as well (measured
//      2026-12-14), so they are counted here
//   T10c free: it names none of the paid packages (PRO_PACKAGES) and none of the Bluetooth, PHY or
//      coexistence blobs (the free firmware links none, K8 --no-bt)
//   The paid edition has no notices file yet (its release contract): T10 is not run for it.
// The self-check runs are in Korean (lang.json in their temporary home, contract I18N): T8 and
// T9 compare Korean page text.
// Prints one line per check and exits 1 when any fails.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { extractFile, listPackage } from "@electron/asar";
import { getCurrentFuseWire } from "@electron/fuses";
import { PRO_BLUETOOTH_TEXT, PRO_PACKAGES } from "./edition-facts.mjs";

const APP_DIR = join(import.meta.dirname, "..");
const REPO = join(APP_DIR, "..");
const { values: opts, positionals } = parseArgs({
  options: { pro: { type: "boolean", default: false }, "allow-sandbox": { type: "boolean", default: false } }, allowPositionals: true,
});
const PRO = opts.pro;
// The paid package settings, only for --pro: the public tree (contract F3) has no such file.
const pro = PRO ? await import("../electron-builder.pro.mjs") : null;
const NAME = PRO ? pro.PRO_NAME : "Smolino - free";      // productName (2026-12-07)
const ICON = PRO ? "resources/mac/icon.icns" : "resources/mac/icon-free.icns";
const bundle = positionals[0] ?? join(APP_DIR, PRO ? "release-pro" : "release", "mac-arm64", `${NAME}.app`);
const RES = join(bundle, "Contents", "Resources");
const EXE = join(bundle, "Contents", "MacOS", NAME);
const PKG = JSON.parse(readFileSync(join(APP_DIR, "package.json"), "utf8"));
// The edition's electron-builder settings and the npm packages it ships.
const BUILD = PRO ? pro.default : PKG.build;
const DEPS = Object.keys(PKG.dependencies).filter((d) => PRO || !PRO_PACKAGES.includes(d));
console.log(`edition: ${PRO ? "paid" : "free"} (${bundle})`);

let failed = 0;
const check = (id, ok, what) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${id} ${what}`); };
const sha = (b) => createHash("sha256").update(b).digest("hex");
const HOME_TEXT = ["/" + "Users/", homedir()];
const hasHome = (b) => HOME_TEXT.some((h) => b.includes(Buffer.from(h)));
const walk = (d) => readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));

// ---- T5 ---------------------------------------------------------------------------------------
const asar = join(RES, "app.asar");
const entries = listPackage(asar, { isPack: false }).map((p) => p.replace(/^\//, ""));
const files = entries.filter((p) => { try { return extractFile(asar, p) !== undefined; } catch { return false; } });
const ours = files.filter((p) => !p.startsWith("node_modules/"));
// Contract F1: the paid edition's preload script and pet worker; the free edition's preload only.
const allowed = PRO
  ? /^(package\.json|dist\/main\/(index|pet-worker)\.mjs|dist\/main\/chunks\/[\w.-]+\.mjs|dist\/renderer\/.+|src\/preload\/pro\.cjs|assets\/trayTemplate(@2x)?\.png)$/
  : /^(package\.json|dist\/main\/index\.mjs|dist\/main\/chunks\/[\w.-]+\.mjs|dist\/renderer\/.+|src\/preload\/index\.cjs|assets\/trayTemplate(@2x)?\.png)$/;
check("T5a", ours.every((p) => allowed.test(p)), `app.asar holds only the meant files (${ours.length}): ${ours.filter((p) => !allowed.test(p)).join(", ") || "ok"}`);
const forbidden = /(\.map$|\.pio\/|\.elf$|(^|\/)clips\/|(^|\/)work\/|^src\/main\/|^test\/|^tools\/|smolino-(hook|statusline)\.mjs$)/;
check("T5b", !entries.some((p) => forbidden.test(p)), `no source map, .pio, .elf, clips, work, main sources, tests, tools or Claude Code scripts in app.asar: ${entries.filter((p) => forbidden.test(p)).slice(0, 5).join(", ") || "ok"}`);
// Every file of app.asar, dependencies included (2026-12-01 review warning: not only ours).
const homeIn = files.filter((p) => hasHome(extractFile(asar, p)));
check("T5c", homeIn.length === 0, `no home path in any of the ${files.length} files in app.asar: ${homeIn.slice(0, 5).join(", ") || "ok"}`);
const prodDeps = DEPS;
const nmTop = [...new Set(entries.filter((p) => p.startsWith("node_modules/")).map((p) => p.split("/").slice(1, p.split("/")[1].startsWith("@") ? 3 : 2).join("/")))];
check("T5d", prodDeps.every((d) => nmTop.includes(d)) && !nmTop.includes("electron") && !nmTop.includes("vite") && !nmTop.includes("electron-builder"),
  `node_modules: the dependencies, no build tools (${nmTop.length} packages)`);
// Contract F1 (F1-H4): the free edition ships none of the paid packages.
const proShipped = PRO ? [] : PRO_PACKAGES.filter((p) => entries.some((e) => e.includes(`node_modules/${p}/`)));
check("T5o", proShipped.length === 0, PRO ? "paid edition: the paid packages may be shipped" : `free edition: no paid package (${PRO_PACKAGES.join(", ")}): ${proShipped.join(", ") || "ok"}`);
// Contract F2: the license built into the main process files (vite.main.config.ts __SMOLINO_LICENSE__).
const mainText = files.filter((p) => /^dist\/main\/.+\.mjs$/.test(p)).map((p) => extractFile(asar, p).toString("utf8")).join("\n");
const licenseEnv = mainText.includes("https://sandbox-api.polar.sh/v1") ? "sandbox" : mainText.includes("https://api.polar.sh/v1") ? "production" : null;
const orgId = /"organizationId"\s*:\s*"([^"]*)"/.exec(mainText)?.[1] ?? "";
if (PRO) {
  const sandboxOk = opts["allow-sandbox"];
  check("T5r", licenseEnv === "production" ? orgId.length > 0 : licenseEnv === "sandbox" && sandboxOk && orgId.length > 0,
    `paid edition's license: ${licenseEnv ?? "none"}, organization ${orgId.length > 0 ? "set" : "NOT SET"}${licenseEnv === "sandbox" ? (sandboxOk ? " (sandbox allowed by --allow-sandbox: not for sale)" : " (a sandbox package: needs --allow-sandbox, never sold)") : ""}`);
} else {
  check("T5r", licenseEnv === null && !mainText.includes("polar.sh") && !mainText.includes("customer-portal"), "free edition: no license code in the main process files");
}

// Electron's own .lproj folders are left out; our InfoPlist.strings in them are counted (contract I18N).
const resFiles = walk(RES).map((f) => relative(RES, f))
  .filter((f) => (!/\.lproj\//.test(f) || f.endsWith(".lproj/InfoPlist.strings")) && f !== "app.asar" && !f.startsWith("app.asar.unpacked/"));
// Unpacked next to app.asar: only the serialport package that holds the native binaries.
// electron-builder unpacks that whole package by itself (its JS, C++ sources, LICENSE too,
// measured 2026-12-01), not just the .node files.
const unpacked = walk(join(RES, "app.asar.unpacked")).map((f) => relative(RES, f));
// Contract BL3: noble's optional HCI socket wants @serialport/bindings-cpp 12, so electron-builder
// may nest serialport's own 13 under node_modules/serialport/ (seen 2026-12-04); the copies it
// hoists for the HCI socket are left out in package.json "build.files" and T5k checks that.
// Contract F1: noble (and its binary) in the paid edition only.
const unpackedOk = PRO
  ? /^app\.asar\.unpacked\/node_modules\/(serialport\/node_modules\/)?(@serialport\/bindings-cpp|@stoprocent\/noble)\//
  : /^app\.asar\.unpacked\/node_modules\/(serialport\/node_modules\/)?@serialport\/bindings-cpp\//;
const macNode = (pkg) => unpacked.some((f) => new RegExp(`^app\\.asar\\.unpacked/node_modules/(serialport/node_modules/)?${pkg}/prebuilds/darwin-x64\\+arm64/[^/]+\\.node$`).test(f));
check("T5h", unpacked.length > 0 && unpacked.every((f) => unpackedOk.test(f)) && macNode("@serialport/bindings-cpp") && (!PRO || macNode("@stoprocent/noble")),
  `app.asar.unpacked holds only @serialport/bindings-cpp${PRO ? " and @stoprocent/noble" : ""}, their macOS binaries included (${unpacked.length}): ${unpacked.filter((f) => !unpackedOk.test(f)).join(", ") || "ok"}`);

// Contract BL3: the shipped node_modules are exactly what the dependencies need on macOS.
// A package is "needed" when a dependency of the app, or of a needed package, names it
// (dependencies, and optionalDependencies that are shipped). noble's optional HCI socket is
// for Linux and old Windows (lib/resolve-bindings.js:29-50) and patch-package is a build tool.
const NOT_ON_MAC = ["patch-package", "@stoprocent/bluetooth-hci-socket", "usb"];
const pkgJson = (dir) => { try { return JSON.parse(extractFile(asar, `${dir}/package.json`).toString("utf8")); } catch { return null; } };
const shipped = new Map();   // package dir in the asar (top level or nested) -> its package.json
for (const p of entries) {
  const m = /^((?:node_modules\/(?:@[^/]+\/)?[^/]+\/)*node_modules\/(?:@[^/]+\/)?[^/]+)\/package\.json$/.exec(p);
  if (m !== null && !shipped.has(m[1])) { const j = pkgJson(m[1]); if (j !== null && typeof j.name === "string") shipped.set(m[1], j); }
}
// Node's lookup: the package's own node_modules, then each parent's, then the top level.
const resolveFrom = (dir, name) => {
  for (let d = dir; ; d = d.slice(0, d.lastIndexOf("/node_modules/"))) {
    if (shipped.has(`${d}/node_modules/${name}`)) return `${d}/node_modules/${name}`;
    if (!d.includes("/node_modules/")) break;
  }
  return shipped.has(`node_modules/${name}`) ? `node_modules/${name}` : null;
};
const missing = [];
const needed = new Set();
const queue = DEPS.map((n) => ({ from: "", name: n, optional: false }));
while (queue.length > 0) {
  const { from, name, optional } = queue.shift();
  const at = from === "" ? (shipped.has(`node_modules/${name}`) ? `node_modules/${name}` : null) : resolveFrom(from, name);
  if (at === null) { if (!optional && !NOT_ON_MAC.includes(name)) missing.push(`${name} (for ${from || "the app"})`); continue; }
  if (needed.has(at)) continue;
  needed.add(at);
  const j = shipped.get(at);
  for (const n of Object.keys(j.dependencies ?? {})) queue.push({ from: at, name: n, optional: false });
  for (const n of Object.keys(j.optionalDependencies ?? {})) queue.push({ from: at, name: n, optional: true });
}
const notOnMac = [...shipped.keys()].filter((d) => NOT_ON_MAC.some((n) => d === `node_modules/${n}` || d.endsWith(`/node_modules/${n}`)));
check("T5i", notOnMac.length === 0, `not shipped: ${NOT_ON_MAC.join(", ")}: ${notOnMac.join(", ") || "ok"}`);
check("T5j", missing.length === 0, `every package a shipped package needs is shipped (${needed.size}): ${missing.slice(0, 8).join(", ") || "ok"}`);
const orphans = [...shipped.keys()].filter((d) => !needed.has(d));
check("T5k", orphans.length === 0, `nothing shipped that no shipped package needs (${shipped.size} packages): ${orphans.slice(0, 8).join(", ") || "ok"}`);
const plist = readFileSync(join(bundle, "Contents", "Info.plist"), "utf8");
const LANGS_MAC = ["en", "ko", "ja", "zh_CN"];
// Contract F1: each edition's own bundle id and name (both apps can be installed side by side).
const plistKey = (k) => new RegExp(`<key>${k}</key>\\s*<string>([^<]*)</string>`).exec(plist)?.[1] ?? "";
check("T5p", plistKey("CFBundleIdentifier") === BUILD.appId && plistKey("CFBundleName") === NAME && BUILD.appId === (PRO ? "dev.smolino.pro" : "app.smolino.free")
  && BUILD.mac.icon === ICON,
  `bundle id ${plistKey("CFBundleIdentifier")}, name ${plistKey("CFBundleName")}, icon ${BUILD.mac.icon}`);
if (PRO) {
  check("T5l", /<key>NSBluetoothAlwaysUsageDescription<\/key>\s*<string>[^<]+<\/string>/.test(plist),
    "Info.plist has NSBluetoothAlwaysUsageDescription (macOS ends an app that uses Bluetooth without it [확인 필요])");
  // Contract I18N (docs/decisions/0010): the base text is English (the fallback language); each of
  // the four languages has its own in <lang>.lproj/InfoPlist.strings; only Korean's has Hangul.
  const baseText = /<key>NSBluetoothAlwaysUsageDescription<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1] ?? "";
  check("T5m", baseText === PRO_BLUETOOTH_TEXT && !/[가-힣]/.test(baseText), `Info.plist's Bluetooth text is English: "${baseText}"`);
  const lproj = LANGS_MAC.map((l) => {
    const f = join(bundle, "Contents", "Resources", `${l}.lproj`, "InfoPlist.strings");
    const text = existsSync(f) ? readFileSync(f, "utf8") : "";
    const ok = /^"NSBluetoothAlwaysUsageDescription" = "[^"]+";$/m.test(text) && /[가-힣]/.test(text) === (l === "ko");
    return { l, ok };
  });
  check("T5n", lproj.every((x) => x.ok), `InfoPlist.strings in four languages: ${lproj.map((x) => `${x.l} ${x.ok ? "ok" : "MISSING OR WRONG"}`).join(", ")}`);
} else {
  // Contract F1 (F1-H4): the free edition does not use Bluetooth (no noble, T5o), so it has none
  // of our Bluetooth text. Electron's own Info.plist template brings two generic keys
  // ("This app needs access to Bluetooth", seen 2026-12-07 in the free package); they stay, and
  // nothing else may stand there.
  const anyLproj = LANGS_MAC.filter((l) => existsSync(join(bundle, "Contents", "Resources", `${l}.lproj`, "InfoPlist.strings")));
  const btTexts = [...plist.matchAll(/<key>(NSBluetooth\w+)<\/key>\s*<string>([^<]*)<\/string>/g)].map((m) => `${m[1]}=${m[2]}`);
  const onlyElectrons = btTexts.every((x) => x.endsWith("=This app needs access to Bluetooth"));
  check("T5l", onlyElectrons && !plist.includes(PRO_BLUETOOTH_TEXT) && anyLproj.length === 0,
    `free edition: none of our Bluetooth text (Electron's defaults only: ${btTexts.length}), no InfoPlist.strings: ${anyLproj.join(", ") || "ok"}`);
}
// Contract F1: the sprout frames are the paid edition's (pets: daemon/src/pro/character/sprout.ts).
const sproutSrc = join(REPO, "assets", "character", "sprout");
const frames = PRO ? readdirSync(join(sproutSrc, "frames")).filter((f) => f.endsWith(".png")).sort() : [];
const FW = ["boot_app0.bin", "bootloader.bin", "firmware.bin", "manifest.json", "partitions.bin"];
const wantRes = [
  "smolino-hook.mjs", "smolino-statusline.mjs", ...(PRO ? ["assets/character/sprout/manifest.json"] : []),
  ...frames.map((f) => `assets/character/sprout/frames/${f}`), ...FW.map((f) => `firmware/${f}`),
  // The app icon (assets/brand/make_icons.py -> resources/mac/icon.icns, package.json mac.icon);
  // electron-builder puts it here as icon.icns in place of Electron's own electron.icns.
  "icon.icns", "LICENSE.electron.txt", "LICENSES.chromium.html",
  // Contract RL1: the free edition's third-party notices (T10).
  ...(PRO ? [] : ["THIRD_PARTY_NOTICES.txt"]),
  // Contract I18N: the Bluetooth permission text per language (T5n), paid edition only.
  ...(PRO ? LANGS_MAC.map((l) => `${l}.lproj/InfoPlist.strings`) : []),
].sort();
check("T5e", JSON.stringify(resFiles.sort()) === JSON.stringify(wantRes), `Resources holds exactly the scripts, ${frames.length} sprout frames + manifest, ${FW.length} firmware files: ${resFiles.filter((f) => !wantRes.includes(f)).concat(wantRes.filter((f) => !resFiles.includes(f)).map((f) => `missing ${f}`)).join(", ") || "ok"}`);
const pairs = [
  ["smolino-hook.mjs", join(APP_DIR, "dist", "main", "smolino-hook.mjs")],
  ["smolino-statusline.mjs", join(APP_DIR, "dist", "main", "smolino-statusline.mjs")],
  ...(PRO ? [["assets/character/sprout/manifest.json", join(sproutSrc, "manifest.json")]] : []),
  ...frames.map((f) => [`assets/character/sprout/frames/${f}`, join(sproutSrc, "frames", f)]),
  ...FW.map((f) => [`firmware/${f}`, join(APP_DIR, "dist", PRO ? "firmware-pro" : "firmware", f)]),
  ...(PRO ? LANGS_MAC.map((l) => [`${l}.lproj/InfoPlist.strings`, join(APP_DIR, "resources", "mac-pro", `${l}.lproj`, "InfoPlist.strings")]) : []),
  ["icon.icns", join(APP_DIR, BUILD.mac.icon)],
  ...(PRO ? [] : [["THIRD_PARTY_NOTICES.txt", join(APP_DIR, "resources", "THIRD_PARTY_NOTICES.txt")]]),
];
// Contract F1: the edition's own firmware build in Resources.
const bundledEnv = (() => { try { return JSON.parse(readFileSync(join(RES, "firmware", "manifest.json"), "utf8")).env; } catch { return null; } })();
check("T5q", bundledEnv === (PRO ? "amoled216-m3-pro" : "amoled216-m3"), `the bundled firmware is the ${PRO ? "paid" : "free"} build: env ${bundledEnv}`);
const differ = pairs.filter(([r, s]) => { try { return sha(readFileSync(join(RES, r))) !== sha(readFileSync(s)); } catch { return true; } }).map(([r]) => r);
check("T5f", differ.length === 0, `each copied file equals its source: ${differ.join(", ") || "ok"}`);
// ---- T10 notices (contract RL1) ------------------------------------------------------------------
if (!PRO) {
  const notices = (() => { try { return readFileSync(join(RES, "THIRD_PARTY_NOTICES.txt"), "utf8"); } catch { return ""; } })();
  check("T10a", notices.length > 0 && /^Electron \d/m.test(notices) && notices.includes("LICENSE.electron.txt") && notices.includes("LICENSES.chromium.html"),
    `free edition: THIRD_PARTY_NOTICES.txt in Resources (${notices.length} bytes), Electron and its two notice files named`);
  const unpackedNames = unpacked.filter((f) => f.endsWith("/package.json")).map((f) => {
    try { return JSON.parse(readFileSync(join(RES, f), "utf8")).name; } catch { return null; }
  }).filter((n) => typeof n === "string" && /^(@[\w.-]+\/)?[\w.-]+$/.test(n));
  const names = [...new Set([...[...shipped.values()].map((j) => j.name), ...unpackedNames])].sort();
  const listed = notices.split(/^PART C\./m)[0];
  const unnamed = names.filter((n) => !new RegExp(`(^|[\\s(,])${n.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}(?=[\\s),]|$)`, "m").test(listed));
  check("T10b", names.length > 0 && listed.length < notices.length && unnamed.length === 0, `every shipped npm package (${names.length}) is named in the notices' component list: ${unnamed.join(", ") || "ok"}`);
  const PAID_ONLY = [...PRO_PACKAGES, "libbt", "libbtdm_app", "libbtbb", "libphy", "libcoexist", "NimBLE", "noble"];
  const paidNamed = PAID_ONLY.filter((n) => notices.includes(n));
  check("T10c", paidNamed.length === 0, `the free notices name no paid package and no Bluetooth/PHY/coexistence blob: ${paidNamed.join(", ") || "ok"}`);
}
// Every file outside app.asar too: the scripts, sprout, the firmware images, the unpacked binaries.
const outside = [...resFiles, ...unpacked];
const scriptHome = outside.filter((f) => hasHome(readFileSync(join(RES, f))));
check("T5g", scriptHome.length === 0, `no home path in any of the ${outside.length} files outside app.asar (firmware .bin and .node included): ${scriptHome.join(", ") || "ok"}`);

// ---- T6 fuses -----------------------------------------------------------------------------------
const wire = await getCurrentFuseWire(EXE);
const FUSE_INDEX = { runAsNode: 0, enableCookieEncryption: 1, enableNodeOptionsEnvironmentVariable: 2, enableNodeCliInspectArguments: 3,
  enableEmbeddedAsarIntegrityValidation: 4, onlyLoadAppFromAsar: 5, loadBrowserProcessSpecificV8Snapshot: 6, grantFileProtocolExtraPrivileges: 7 };
const ENABLE = 49, DISABLE = 48;
// The decided values (0007 U4 decision 1, S4 "퓨즈"), fixed here and not read from
// package.json, so a weakened build setting fails this check (2026-12-01 dist-reviewer note E3).
// Changing one is a decision: this table, package.json and 0007 together.
const FUSES_DECIDED = {
  runAsNode: true,                             // U4 decision 1: hooks run the app as Node
  enableNodeOptionsEnvironmentVariable: false,
  enableNodeCliInspectArguments: false,
  onlyLoadAppFromAsar: true,
  enableEmbeddedAsarIntegrityValidation: true,
  grantFileProtocolExtraPrivileges: true,      // kept on (S4): with it off the settings page did not load from file://
};
const fuseBad = Object.entries(FUSES_DECIDED).filter(([k, v]) => wire[FUSE_INDEX[k]] !== (v ? ENABLE : DISABLE)).map(([k]) => k);
const cfgDiff = Object.entries(FUSES_DECIDED).filter(([k, v]) => BUILD.electronFuses?.[k] !== v).map(([k]) => k);
check("T6a", fuseBad.length === 0 && cfgDiff.length === 0,
  `fuses as decided, in the binary and in package.json: ${[...fuseBad.map((k) => `binary ${k}`), ...cfgDiff.map((k) => `package.json ${k}`)].join(", ") || "ok"}`);

// ---- T7 ---------------------------------------------------------------------------------------
const tmp = mkdtempSync(join(tmpdir(), "smolino-pkg-"));     // short: a socket path must stay under 104 bytes
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));     // also when a step throws
function run(args, env, stdin = "") {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const p = spawn(EXE, args, { env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    p.stdout.on("data", (b) => (out += b));
    p.stderr.on("data", (b) => (err += b));
    p.stdin.on("error", () => {});
    const kill = setTimeout(() => p.kill("SIGKILL"), 60_000);
    p.on("close", (code) => { clearTimeout(kill); resolve({ code, out, err, ms: performance.now() - t0 }); });
    p.stdin.end(stdin);
  });
}
const off = join(tmp, "off.sock");
const hookIn = JSON.stringify({ hook_event_name: "PreToolUse", session_id: "pkg-check", tool_name: "Read" });
const h = await run([join(RES, "smolino-hook.mjs"), "PreToolUse"], { ELECTRON_RUN_AS_NODE: "1", SMOLINO_SOCKET: off }, hookIn);
check("T7a", h.code === 0 && h.out === "" && h.err === "", `packaged hook, app as Node, no daemon: exit ${h.code}, ${h.out.length + h.err.length} bytes out (${h.ms.toFixed(0)} ms)`);
const now = Math.floor(Date.now() / 1000);
const slIn = JSON.stringify({ rate_limits: { five_hour: { used_percentage: 23.5, resets_at: now + 3600 }, seven_day: { used_percentage: 41.2, resets_at: now + 86400 } } });
const s = await run([join(RES, "smolino-statusline.mjs")], { ELECTRON_RUN_AS_NODE: "1", SMOLINO_SOCKET: off }, slIn);
check("T7b", s.code === 0 && s.out === "5h 24% · 7d 41%" && s.err === "", `packaged status line: exit ${s.code}, "${s.out}" (${s.ms.toFixed(0)} ms)`);

// ---- T8 / T9: self-check runs --------------------------------------------------------------------
async function selfCheck(name, extra, licensed = true) {
  const d = join(tmp, name);
  mkdirSync(join(d, "claude", ".claude"), { recursive: true });
  // Contract I18N: the checks below read Korean page text, so the run's language is fixed to it.
  mkdirSync(join(d, "home"), { recursive: true, mode: 0o700 });
  writeFileSync(join(d, "home", "lang.json"), JSON.stringify({ lang: "ko" }) + "\n", { mode: 0o600 });
  // Contract F2: an activation kept as the app keeps one (src/main/pro/license.ts LicenseFile),
  // for this build's environment and version (so no recheck goes out). Paid edition only.
  if (PRO && licensed && licenseEnv !== null) {
    writeFileSync(join(d, "home", "license.json"), JSON.stringify({
      v: 1, env: licenseEnv, key: "CHECK-0000-0000", activationId: "check-run", installId: "00000000-check",
      activatedAt: 0, checkedVersion: PKG.version,
    }) + "\n", { mode: 0o600 });
  }
  const r = await run([`--user-data-dir=${join(d, "ud")}`], {
    SMOLINO_APP_CHECK: "1", SMOLINO_APP_PORT: "none", SMOLINO_HOME: join(d, "home"), SMOLINO_SOCKET: join(tmp, `${name}.sock`),
    SMOLINO_APP_CLAUDE_HOME: join(d, "claude"), ...extra,
  });
  const line = r.out.split("\n").find((l) => l.startsWith("{"));
  return { r, j: line === undefined ? null : JSON.parse(line) };
}
const fw = await selfCheck("fw", { SMOLINO_APP_PAGE: "펌웨어" });
const j = fw.j;
check("T8a", j !== null && j.packaged === true && j.state.daemon === "running" && j.tray === true && j.loaded === true && j.page?.node === false,
  `packaged self-check: ${j === null ? `no answer (exit ${fw.r.code}) ${fw.r.err.slice(0, 300)}` : `packaged ${j.packaged}, daemon ${j.state.daemon}, tray ${j.tray}, loaded ${j.loaded}, node in page ${j.page?.node}`}`);
check("T8b", j !== null && typeof j.page?.text === "string" && j.page.text.includes(`앱에 든 펌웨어: ${JSON.parse(readFileSync(join(RES, "firmware", "manifest.json"), "utf8")).tag}`),
  "firmware page shows the bundled firmware's tag (read from Resources/firmware)");
// The contract's T8: a self-check run never writes. The updater blocks every write first
// with "check-mode" (updater.ts commonBlock and start()); the page shows that block's text and
// the write button stays disabled. The refusal inside start() is updater.test.ts's.
check("T8c", j !== null && typeof j.page?.text === "string" && j.page.text.includes("점검 실행에서는 펌웨어를 쓰지 않아요."),
  "firmware page of the packaged self-check: writes blocked (check-mode text)");
// Contract F1 (F1-H6): the free edition's firmware page offers no update (its comparison card
// instead); the paid edition's has the update card. And the page's window.smolino is exactly
// the edition's preload script's functions (F1-H4: no paid request in the free edition).
const text = j?.page?.text ?? "";
check("T8d", PRO ? text.includes("펌웨어 업데이트…") : !text.includes("펌웨어 업데이트") && text.includes("보드 펌웨어"),
  PRO ? "paid edition: the firmware page has the update button" : "free edition: the firmware page has no update, only the comparison card");
const preloadText = readFileSync(join(APP_DIR, "src", "preload", PRO ? "pro.cjs" : "index.cjs"), "utf8");
const exposed = [...preloadText.matchAll(/^  (\w+): /gm)].map((m) => m[1]).sort();
check("T8e", j !== null && JSON.stringify(j.page?.api ?? []) === JSON.stringify(exposed),
  `window.smolino is the ${PRO ? "paid" : "free"} preload script's ${exposed.length} functions: ${(j?.page?.api ?? []).length} in the page`);
const pr = j?.prefs ?? {};
check("T6b", pr.sandbox === true && pr.contextIsolation === true && pr.nodeIntegration === false && pr.webSecurity === true && pr.devToolsOpened === false,
  `settings window: sandbox ${pr.sandbox}, contextIsolation ${pr.contextIsolation}, nodeIntegration ${pr.nodeIntegration}, webSecurity ${pr.webSecurity}, DevTools opened when asked ${pr.devToolsOpened}`);
// Contract F2 (T8f).
if (PRO) {
  const lk = await selfCheck("locked", {}, false);
  const g = lk.j?.state?.gate;
  check("T8f", lk.j !== null && g?.locked === true && lk.j.state.daemon !== "running" && (lk.j.page?.text ?? "").includes("라이선스 키를 활성화해 주세요")
    && j?.state?.gate?.locked === false,
    `paid edition: locked without a license (gate ${JSON.stringify(g ?? null)}, daemon ${lk.j?.state?.daemon}), open with one (gate ${JSON.stringify(j?.state?.gate ?? null)})`);
} else {
  check("T8f", j !== null && j.state.gate === null, "free edition: no gate");
}
const loc = await selfCheck("loc", { SMOLINO_APP_PAGE: "Claude Code", SMOLINO_APP_PRESS: "설치…" });
check("T9", loc.j !== null && loc.j.page?.text?.includes("응용 프로그램(/Applications) 폴더로 옮긴 뒤에 연결할 수 있어요"),
  `outside /Applications (${bundle.startsWith("/Applications/") ? "THIS RUN IS INSIDE /Applications" : "this run"}): install refused with the move-to-Applications text`);

console.log(failed === 0 ? "all package checks passed" : `${failed} package check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
