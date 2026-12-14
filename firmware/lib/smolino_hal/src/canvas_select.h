// smolino: which TFT_eSprite the code draws into (contract L, docs/decisions/0008).
// Always smolino's own canvas (canvas.h), built with -DSMOLINO_CANVAS_SHIM; there is no
// TFT_eSPI library in the build. The real TFT_eSPI 2.5.43 sprite was used by the Arduino
// envs that stage C retired (§7).
#pragma once
#include "canvas.h"
