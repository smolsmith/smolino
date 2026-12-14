// smolino shim, env amoled216-m3 (ESP-IDF; contract L stage B, named in stage C,
// docs/decisions/0008): stands in for the Arduino core header for the two upstream files
// that include it, unchanged: src/stats.h:2 and, through shim/M5StickCPlus.h,
// src/buddy.cpp. [env:amoled216-m3] puts this directory on the include path
// (-I src/smolino_apps/shim_idf); there is no Arduino core in any smolino env.
//
// What those files take from it (grep of src/buddy.cpp, src/stats.h, src/buddies/,
// 2026-11-30): fixed-width integers, memset/memcpy/strcmp and millis(). Nothing else.
// Written from the API names only; no Arduino core code is used.
#pragma once
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "hal_sys.h"

inline uint32_t millis() { return hal_sys::millis(); }
