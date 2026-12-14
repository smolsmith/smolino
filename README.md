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

> **Status: pre-release.** There is no download yet. Releases (the app and the firmware) will
> be published on this repository's Releases page. The app is not signed with an Apple
> Developer ID, so macOS will not open it at first; how to open it will be written here with
> the first release.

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
- A Mac with Apple silicon
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code)

## Getting started

1. Put **Smolino - free.app** in your **Applications** folder and open it. It lives in the menu bar.
2. Connect the board with USB-C.
3. **Firmware → First Install…** writes Smolino to the board. A backup of the whole board is
   saved first by default, and **Restore…** can put it back later.
4. **Claude Code → Install…** adds Smolino's hooks and status line to your Claude Code
   settings. You see the change before anything is written, a backup of the settings file is
   kept, and other tools' hooks are left alone. **Remove…** takes them out again.
5. Start a Claude Code session and watch the board.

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
- Third-party code and other notices: [NOTICE.md](NOTICE.md).
