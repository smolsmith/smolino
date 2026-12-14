# smolino amoled216-m3 (ESP-IDF): the project's source component, included by
# firmware/src/CMakeLists.txt (contract L stage B, docs/decisions/0008 §2 Q7).
#
# The espidf builder compiles what this list names, not build_src_filter. The sources
# are the files of the Arduino amoled216-m3's build_src_filter (platformio.ini before
# stage C, §7) plus idf_main.cpp, which stands in for the Arduino core's setup()/loop() caller. The
# upstream files (buddy.cpp, buddies/) are compiled unchanged. lib/smolino_hal and
# lib/smolino_pmu_core are PlatformIO libraries, built by PlatformIO itself.
#
# Names below are relative to firmware/src. CMAKE_CURRENT_SOURCE_DIR is firmware/src
# here (include() does not change it); idf_component_register would otherwise resolve
# relative paths against this file's directory.
set(_smolino_src_names
  buddy.cpp
  buddies/axolotl.cpp buddies/blob.cpp buddies/cactus.cpp buddies/capybara.cpp
  buddies/cat.cpp buddies/chonk.cpp buddies/dragon.cpp buddies/duck.cpp
  buddies/ghost.cpp buddies/goose.cpp buddies/mushroom.cpp buddies/octopus.cpp
  buddies/owl.cpp buddies/penguin.cpp buddies/rabbit.cpp buddies/robot.cpp
  buddies/snail.cpp buddies/turtle.cpp
  smolino_apps/idf_main.cpp
  smolino_apps/status_app.cpp
  smolino_apps/pet_view.cpp
  smolino_apps/heartbeat.cpp
  smolino_apps/persona.cpp
  smolino_apps/status_view.cpp
  smolino_apps/pet_pack.cpp
  smolino_apps/tone.cpp
  smolino_apps/sfx_player.cpp
  smolino_apps/usage_screen.cpp
  smolino_apps/usage_draw.cpp
  smolino_apps/orient.cpp
  smolino_apps/rotation.cpp
  smolino_apps/demo.cpp
  smolino_apps/char_draw.cpp
  smolino_apps/status_state.cpp
  smolino_apps/status_cmds.cpp
  smolino_apps/status_input.cpp
  smolino_apps/status_render.cpp
)
set(_smolino_requires "")
# Contract F1 (docs/decisions/0012): the extras (smolino_apps/extras.h) are one file per
# build. SMOLINO_EDITION comes from board_build.cmake_extra_args (platformio.ini); "pro"
# takes the paid part's own list, anything else (amoled216-m3) the build without extras.
# The paid list adds `bt` to _smolino_requires only under CONFIG_BT_NIMBLE_ENABLED, as before
# F1: the requirement then follows the sdkconfig alone, also in ESP-IDF's early expansion.
if(SMOLINO_EDITION STREQUAL "pro")
  include("${CMAKE_CURRENT_SOURCE_DIR}/smolino_apps/pro/sources.cmake")
else()
  list(APPEND _smolino_src_names smolino_apps/extras_none.cpp)
endif()
set(_smolino_srcs "")
foreach(_name IN LISTS _smolino_src_names)
  list(APPEND _smolino_srcs "${CMAKE_CURRENT_SOURCE_DIR}/${_name}")
endforeach()

# Contract BS (2026-12-05): smolino's own character sprout, shown when the board has no stored
# pet (smolino_apps/pet_view.cpp). Linked into flash rodata as _binary_sprout_spk_start/_end
# (framework-espidf tools/cmake/component.cmake EMBED_FILES, scripts/data_file_embed_asm.cmake).
# The file is made by assets/character/sprout/tools/export_firmware_pack.ts in the smolino root.
idf_component_register(
  SRCS ${_smolino_srcs}
  EMBED_FILES "${CMAKE_CURRENT_SOURCE_DIR}/smolino_apps/builtin/sprout.spk"
  INCLUDE_DIRS "${CMAKE_CURRENT_SOURCE_DIR}" "${CMAKE_CURRENT_SOURCE_DIR}/smolino_apps"
  PRIV_REQUIRES
    app_update esp_app_format esp_driver_gpio esp_driver_i2c esp_driver_i2s esp_driver_spi
    esp_driver_usb_serial_jtag esp_psram esp_system esp_timer heap nvs_flash spi_flash vfs
    joltwallet__littlefs smolino_deps ${_smolino_requires}
)

# IDF builds components with -Wall -Werror (build.cmake:131-135); with
# CONFIG_COMPILER_DISABLE_DEFAULT_ERRORS=y (sdkconfig.defaults, as the Arduino build) that
# becomes -Wall -Werror=all (framework-espidf CMakeLists.txt:202-206), which still makes the
# -Wall warnings errors. The Arduino envs build with neither (esp32s3-libs flags/cpp_flags).
# Upstream src/stats.h:169 (two ifs on one line, not ours to edit) trips
# -Wmisleading-indentation; it stays a warning instead of an error, for this component only.
target_compile_options(${COMPONENT_LIB} PRIVATE -Wno-error=misleading-indentation)
