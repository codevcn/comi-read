cmake_minimum_required(VERSION 3.21)

project(comi_read_client VERSION 0.1.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

set(CMAKE_AUTOMOC ON)
set(CMAKE_AUTORCC ON)
set(CMAKE_AUTOUIC ON)

option(BUILD_GUI "Build Qt 6 Widgets desktop GUI shell (comiread-gui)" ON)
option(BUILD_TESTING "Build Qt Test unit tests" ON)

find_package(Qt6 REQUIRED COMPONENTS Core Network)
if(BUILD_GUI)
    find_package(Qt6 REQUIRED COMPONENTS Widgets)
endif()
if(BUILD_TESTING)
    find_package(Qt6 REQUIRED COMPONENTS Test)
endif()

# Vendored miniz (single-pair amalgamation)
add_library(miniz STATIC
    third_party/miniz/miniz.c
)
target_include_directories(miniz PUBLIC
    ${CMAKE_CURRENT_SOURCE_DIR}/third_party/miniz
)
if(CMAKE_C_COMPILER_ID MATCHES "GNU|Clang")
    target_compile_options(miniz PRIVATE -O2 -w)
endif()

# Shared core library (QtCore + QtNetwork + miniz; zero GUI dependency)
add_library(comi_ingest_core STATIC
    src/core/models.hpp
    src/core/models.cpp
    src/core/natural_sort.hpp
    src/core/natural_sort.cpp
    src/core/hash_utils.hpp
    src/core/hash_utils.cpp
    src/core/comic_info_builder.hpp
    src/core/comic_info_builder.cpp
    src/core/cbz_packer.hpp
    src/core/cbz_packer.cpp
    src/core/input_adapter.hpp
    src/core/input_adapter.cpp
    src/core/config_store.hpp
    src/core/config_store.cpp
    src/core/ingest_client.hpp
    src/core/ingest_client.cpp
    src/core/browser_auth.hpp
    src/core/browser_auth.cpp
)
target_include_directories(comi_ingest_core PUBLIC
    ${CMAKE_CURRENT_SOURCE_DIR}/src
)
target_link_libraries(comi_ingest_core PUBLIC
    Qt6::Core
    Qt6::Network
    miniz
)
if(WIN32)
    target_link_libraries(comi_ingest_core PUBLIC shell32 advapi32 bcrypt)
endif()
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
    target_compile_options(comi_ingest_core PRIVATE -Wall -Wextra -Wpedantic)
endif()

# CLI executable (for scripts and 3rd-party tools)
set(CLI_SOURCES src/cli/main.cpp)
if(WIN32)
    list(APPEND CLI_SOURCES src/cli/app.rc)
endif()
add_executable(comiread-cli
    ${CLI_SOURCES}
)
target_link_libraries(comiread-cli PRIVATE
    comi_ingest_core
)

# Qt 6 Widgets GUI executable (Phase 4)
if(BUILD_GUI AND EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/src/gui/main.cpp")
    set(GUI_SOURCES
        src/gui/main.cpp
        src/gui/main_window.hpp
        src/gui/main_window.cpp
        src/gui/settings_dialog.hpp
        src/gui/settings_dialog.cpp
        src/gui/tray_controller.hpp
        src/gui/tray_controller.cpp
        src/gui/resources.qrc
    )
    if(WIN32)
        list(APPEND GUI_SOURCES src/gui/app.rc)
    endif()
    add_executable(comiread-gui WIN32
        ${GUI_SOURCES}
    )
    target_link_libraries(comiread-gui PRIVATE
        comi_ingest_core
        Qt6::Widgets
    )
endif()

# Unit tests
if(BUILD_TESTING)
    enable_testing()
    add_executable(test_comi_core
        tests/test_core.cpp
    )
    target_link_libraries(test_comi_core PRIVATE
        comi_ingest_core
        Qt6::Test
    )
    add_test(NAME test_comi_core COMMAND test_comi_core)
endif()
