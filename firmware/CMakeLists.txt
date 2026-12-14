# smolino: ESP-IDF project file for [env:amoled216-m3] (contract L stage B, named in
# stage C; docs/decisions/0008 §2 Q7, §7; upstream-touch-allowlist.txt). The upstream
# env m5stickc-plus does not read it. PlatformIO's espidf builder needs this file and src/CMakeLists.txt
# (platforms/espressif32/builder/frameworks/espidf.py:163-170); the settings are in
# tools/smolino/idf/project.cmake. project() has to be called here, in this file.
cmake_minimum_required(VERSION 3.16.0)
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
include(${CMAKE_CURRENT_LIST_DIR}/tools/smolino/idf/project.cmake)
project(smolino)
