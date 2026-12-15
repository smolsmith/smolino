# Notices

## Smolino

Copyright (c) 2026 smolsmith. The code in this repository is under the MIT license
([LICENSE](LICENSE)), except for the parts listed below.

Smolino is an independent project. It is not made, endorsed or supported by Anthropic.
"Claude" and "Claude Code" are Anthropic's names, used here only to say what Smolino works with.

## Firmware base: claude-desktop-buddy

`firmware/` is a port of [claude-desktop-buddy](https://github.com/anthropics/claude-desktop-buddy),
Copyright 2026 Anthropic, PBC, under the MIT license ([firmware/LICENSE](firmware/LICENSE)).
Its files are kept in `firmware/`, also the ones Smolino's build does not use.
As `firmware/LICENSE` says, the GIFs in `firmware/characters/bufo/` are third-party artwork
from the community "bufo" emoji set (https://bufo.zone), not covered by the MIT license; all
rights remain with their original creators (`firmware/characters/bufo/README.md`).

## Third-party code in `firmware/`

| Files | From | License |
|---|---|---|
| `firmware/lib/smolino_hal/src/es8311/` | Espressif's es8311 codec driver ([esp-bsp](https://github.com/espressif/esp-bsp), changes listed in `es8311.c`) | Apache-2.0, [LICENSE](firmware/lib/smolino_hal/src/es8311/LICENSE) in that folder |
| `firmware/lib/smolino_hal/src/fonts/glcd_font.*` | TFT_eSPI 2.5.43 `Fonts/glcdfont.c` (the Adafruit_GFX 5×7 font) | BSD, Adafruit Industries (text in `glcd_font.cpp`) |
| `firmware/lib/smolino_hal/src/fonts/font4_rle.*` | TFT_eSPI 2.5.43 `Fonts/Font32rle.c` by Bodmer | TFT_eSPI `license.txt`: the Adafruit_GFX parts under BSD (text in `font4_rle.cpp`), Bodmer's code under FreeBSD (text below) |

TFT_eSPI's FreeBSD license, as in its `license.txt` (version 2.5.43):

```
Software License Agreement (FreeBSD License)

Copyright (c) 2023 Bodmer (https://github.com/Bodmer)

All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND
ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

The views and conclusions contained in the software and documentation are those
of the authors and should not be interpreted as representing official policies,
either expressed or implied, of the FreeBSD Project.
```

The build also fetches packages that are not in this repository (npm packages in
`app/package-lock.json` and `daemon/package-lock.json`, ESP-IDF and the toolchain through
PlatformIO); each comes with its own license. The notices for the released app and firmware,
with everything they contain from these packages, are in
[app/resources/THIRD_PARTY_NOTICES.txt](app/resources/THIRD_PARTY_NOTICES.txt).

## Artwork (not under the MIT license)

The Smolino character ("sprout") and the pictures made from it are Copyright (c) 2026
smolsmith, all rights reserved:

- `firmware/src/smolino_apps/builtin/sprout.spk`: the character's frames for the board
- `app/resources/mac/icon-free.icns`: the app icon
- `app/assets/trayTemplate.png`, `app/assets/trayTemplate@2x.png`: the menu-bar icon
- `assets/brand/logo-dark.png`, `assets/brand/logo-light.png`: the README logo

They are here so that the project builds and its README shows. The MIT license does not cover
them: please do not use them in other products or as your own branding. For any other use,
open an issue and ask.

## Built-in sounds

The release firmware plays licensed sound files that may not be shared on their own, so they
are not in this repository. Here `firmware/src/smolino_apps/builtin/sounds_pcm.h` holds simple
computed tones instead: a board built from this source sounds different from the release.
