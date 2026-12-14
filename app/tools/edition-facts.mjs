// What the free package check (tools/check-package.mjs) must know of the paid edition, without
// loading the paid package settings: the public tree (contract F3, docs/decisions/0012 §4-6) has
// no paid settings file. The paid settings take the same values from here, so the two agree.

// The npm packages only the paid edition ships (and what only they need, measured 2026-12-07);
// package.json "build.files" leaves each out of the free edition (check: T5o).
export const PRO_PACKAGES = ["@stoprocent/noble", "@jsquash/webp", "pngjs", "wasm-feature-detect"];
// The paid app's Bluetooth usage text (Info.plist and the four InfoPlist.strings); the free app
// has none of it (check: T5l).
export const PRO_BLUETOOTH_TEXT = "Smolino sends status to your Smolino board over Bluetooth when USB is not connected.";
