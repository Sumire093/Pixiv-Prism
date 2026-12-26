cmake_minimum_required(VERSION 3.21...3.31)
project(RefBoardHost LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

if(MSVC)
    set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
endif()

add_executable(RefBoardHost
    src/main.cpp
)

if(PRISM_ARCH STREQUAL "ia32")
    if(NOT CMAKE_SIZEOF_VOID_P EQUAL 4)
        message(FATAL_ERROR "RefBoardHost x86 needs a 32-bit compiler")
    endif()
elseif(NOT CMAKE_SIZEOF_VOID_P EQUAL 8)
    message(FATAL_ERROR "RefBoardHost needs a 64-bit compiler")
endif()
set_target_properties(RefBoardHost PROPERTIES
    RUNTIME_OUTPUT_DIRECTORY_RELEASE "${CMAKE_BINARY_DIR}/Release"
)
if(MSVC)
    target_compile_options(RefBoardHost PRIVATE /utf-8)
    target_link_options(RefBoardHost PRIVATE
        "/MANIFEST:EMBED"
        "/MANIFESTINPUT:${CMAKE_SOURCE_DIR}/refboard.manifest"
        "/MANIFESTUAC:NO"
    )
elseif(MINGW)
    # Keep the preprocessor input relative. windres can split absolute paths at spaces.
    add_custom_command(OUTPUT refboard-res.o
        COMMAND windres -O coff -i refboard.rc -o "${CMAKE_CURRENT_BINARY_DIR}/refboard-res.o"
        WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}"
        DEPENDS refboard.rc refboard.manifest
        VERBATIM
    )
    target_sources(RefBoardHost PRIVATE "${CMAKE_CURRENT_BINARY_DIR}/refboard-res.o")
endif()

target_link_libraries(RefBoardHost
    d2d1
    d3d11
    dxgi
    dwrite
    windowscodecs
    winmm
    comctl32
)

target_compile_definitions(RefBoardHost PRIVATE UNICODE _UNICODE)

if(MINGW)
    target_link_options(RefBoardHost PRIVATE -static -static-libgcc -static-libstdc++ -Wl,--subsystem,windows)
endif()

set_target_properties(RefBoardHost PROPERTIES
    OUTPUT_NAME "RefBoardHost"
    SUFFIX ".exe"
)

install(TARGETS RefBoardHost RUNTIME DESTINATION "${CMAKE_SOURCE_DIR}/../dist/refboard")

# Post-build: copy to dist/refboard/ for electron-builder packaging
add_custom_command(TARGET RefBoardHost POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E make_directory "${CMAKE_SOURCE_DIR}/../dist/refboard"
    COMMAND ${CMAKE_COMMAND} -E copy_if_different
    "$<TARGET_FILE:RefBoardHost>"
    "${CMAKE_SOURCE_DIR}/../dist/refboard/RefBoardHost.exe"
    COMMENT "Copying RefBoardHost.exe to dist/refboard/ for packaging"
)
