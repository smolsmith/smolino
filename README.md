<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/logo-dark.png">
    <img alt="Smolino - a tiny desk buddy for Claude Code" src="assets/brand/logo-light.png" width="640">
  </picture>
</p>

**Smolino** is a small 480×480 AMOLED desk device that shows what Claude Code is doing.
A little character (sprout) sleeps, works, thinks and celebrates along with your sessions,
and a usage screen shows how much of your Claude limits you have used.

This repository is the source of **Smolino - free**: the board firmware, the menu-bar app and
the bridge between them. [한국어](README.ko.md)

> Smolino is an independent project. It is not made, endorsed or supported by Anthropic.
> "Claude" and "Claude Code" are Anthropic's names, used here only to say what Smolino works with.

> **Download**: the app (`Smolino-free-<version>-arm64.dmg`) and the board firmware are on
> this repository's [Releases](https://github.com/smolsmith/smolino/releases) page.

## What it does

- **Status at a glance**: the board's character follows Claude Code's state (idle, busy,
  thinking, waiting for you, done, error), with short sounds.
- **Usage screen**: your 5-hour and 7-day limits, read from Claude Code's status line
  (`rate_limits`). The board turns its screen with the desk (auto rotation).
- **Display only**: the board never approves or denies anything. If the app or the board is
  missing, Claude Code works exactly as before (the hooks exit quietly).
- **App** in English, Korean, Japanese and Simplified Chinese. It writes Smolino to a board as
  it came from the factory (first install), keeps a backup of the whole board and can restore it.

The paid app, **Smolino**, adds Bluetooth with the board's battery level, your own characters
(pet packs), your own sounds and volume, and firmware updates: [smolino.app](https://smolino.app).
Its code is not in this repository.

## What you need

- A **Waveshare ESP32-S3-Touch-AMOLED-2.16** board (ESP32-S3, 16 MB flash, 8 MB PSRAM)
- A Mac with Apple silicon, macOS 13 or later
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code)

## Getting started

1. Open the `.dmg` and drag **Smolino - free** to **Applications**. Open it from Applications;
   it lives in the menu bar (no window opens).
2. Connect the board with USB-C.
3. **Firmware → First Install…** writes Smolino to the board. A backup of the whole board is
   saved first by default, and **Restore…** can put it back later.
4. **Claude Code → Install…** adds Smolino's hooks and status line to your Claude Code
   settings. You see the change before anything is written, a backup of the settings file is
   kept, and other tools' hooks are left alone. **Remove…** takes them out again.
5. Start a Claude Code session and watch the board.

### Opening the app the first time

The app is not signed with an Apple Developer ID or notarized, so the first time macOS refuses
to open it. To open it anyway:

1. Open **Smolino - free** once. macOS says it cannot check the app; click **Done**
   (not **Move to Trash**).
2. Open **System Settings → Privacy & Security**, scroll down to **Security**, and click
   **Open Anyway** next to "Smolino - free" was blocked. Confirm with your password.
3. Open the app again and click **Open Anyway**. From then on it opens normally.

The `SHA256SUMS.txt` on the release page lets you check that your download is the one published:
`shasum -a 256 Smolino-free-*.dmg`.

To update, download the new `.dmg` and drag the app to Applications again (replace it).
The app does not update itself.

## How it works

```
Claude Code ── hooks, status line ──▶ Smolino app (menu bar) ── USB ──▶ board
```

- The hooks and the status line pass Claude Code's events to the app over a local socket.
  Nothing goes to the internet.
- Smolino does not read or store your Claude login or tokens. Usage comes only from the
  `rate_limits` that Claude Code gives to the status line.
- The free firmware has no Wi-Fi and no Bluetooth: the board never joins a network.

## Building from source

You need [PlatformIO Core](https://platformio.org/install/cli) (it fetches ESP-IDF 5.5.5 and
the toolchain, pinned in `firmware/platformio.ini`) and Node.js 26 or later.

```sh
# board firmware and its host tests
cd firmware
pio run -e amoled216-m3
pio test -e native-test

# the bridge (TypeScript) and its tests
cd ../daemon
npm ci
npm test

# the app (macOS, Apple silicon): tests, then a package with the firmware you just built
cd ../app
npm ci
npm test
npm run fw-manifest
npm run dist:mac
```

The package is written to `app/release/`. Its **First Install…** writes the firmware built above.

## Repository

| Folder | What |
|---|---|
| `app/` | Menu-bar app (Electron) |
| `daemon/` | Bridge between Claude Code and the board (TypeScript), bundled into the app |
| `firmware/` | Board firmware (ESP-IDF 5.5.5 via PlatformIO), a port of [claude-desktop-buddy](https://github.com/anthropics/claude-desktop-buddy) |
| `assets/brand/` | README logo |

### Not in this repository

- **The paid edition's code.** The npm scripts and PlatformIO environments with `pro` in their
  name build the paid app and fail here.
- The app's translation files also hold the paid app's texts.
- Comments that cite `docs/…` point to design notes that are not published.
- The release firmware's built-in sounds (see [NOTICE.md](NOTICE.md)).

## License

- Code: MIT, [LICENSE](LICENSE).
- The firmware is based on [claude-desktop-buddy](https://github.com/anthropics/claude-desktop-buddy)
  by Anthropic, under the MIT license ([firmware/LICENSE](firmware/LICENSE)), except the "bufo"
  GIFs in `firmware/characters/bufo/` (third-party artwork, see that license).
- **The sprout character and the pictures made from it are not under the MIT license.**
- Third-party code and other notices: [NOTICE.md](NOTICE.md). The notices for the released app
  and firmware (all the software inside them) are in
  [app/resources/THIRD_PARTY_NOTICES.txt](app/resources/THIRD_PARTY_NOTICES.txt), also inside the
  app (`Smolino - free.app/Contents/Resources/`), next to it in the `.dmg` and in the firmware zip.
