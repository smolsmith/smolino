# smolino amoled216-m3 (ESP-IDF): project settings, included by firmware/CMakeLists.txt before
# project() (contract L stage B, docs/decisions/0008 §2 Q7). Kept here so the file
# outside the firmware edit zones stays a stub.
#
# smolino_deps: a component with no code whose manifest names the one registry
# component the firmware needs (joltwallet/littlefs, pinned). The lock file sits next
# to it instead of in the project root. Appended: the espidf builder passes the source
# directory in EXTRA_COMPONENT_DIRS itself (espidf.py:2147).
list(APPEND EXTRA_COMPONENT_DIRS "${CMAKE_CURRENT_LIST_DIR}/components")
idf_build_set_property(DEPENDENCIES_LOCK "${CMAKE_CURRENT_LIST_DIR}/dependencies.lock")
