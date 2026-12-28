cmake_minimum_required(VERSION 3.20)
project(VocaStudioVST3 VERSION 2.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# Align MSVC runtime cleanly across both standalone tests and the VST3 plugin target
if(MSVC)
  set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
  add_compile_options(/utf-8 /EHsc)
endif()

option(VOCASTUDIO_BUILD_TESTS "Build standalone C++ state/preset unit tests" ON)

if(VOCASTUDIO_BUILD_TESTS)
  add_executable(test_vsp_state
    source/vsp_state.cpp
    tests/test_vsp_state.cpp
  )
  target_include_directories(test_vsp_state PRIVATE source)
endif()

option(VOCASTUDIO_BUILD_PLUGIN "Build VocaStudio.vst3 plugin using Steinberg VST3 SDK" ON)

if(VOCASTUDIO_BUILD_PLUGIN)
  # Steinberg VST3 SDK v3.7.12+ flags (avoid deprecated SMTG_ADD_VSTGUI)
  set(SMTG_ENABLE_VST3_PLUGIN_EXAMPLES OFF CACHE BOOL "" FORCE)
  set(SMTG_ENABLE_VST3_HOSTING_EXAMPLES OFF CACHE BOOL "" FORCE)
  set(SMTG_ENABLE_VSTGUI_SUPPORT OFF CACHE BOOL "" FORCE)
  set(SMTG_ADD_VSTGUI OFF CACHE BOOL "" FORCE)
  set(SMTG_ADD_VST3_PLUGINS_SAMPLES OFF CACHE BOOL "" FORCE)
  set(SMTG_ADD_VST3_HOSTING_SAMPLES OFF CACHE BOOL "" FORCE)
  set(SMTG_CREATE_PLUGIN_LINK OFF CACHE BOOL "" FORCE)
  set(SMTG_CREATE_MODULE_INFO OFF CACHE BOOL "" FORCE)
  set(SMTG_RUN_VST_VALIDATOR OFF CACHE BOOL "" FORCE)
  set(SMTG_ENABLE_TARGET_VARS_FILE_GENERATION OFF CACHE BOOL "" FORCE)
  set(SMTG_USE_STATIC_CRT ON CACHE BOOL "" FORCE)

  if(DEFINED VST3_SDK_ROOT AND EXISTS "${VST3_SDK_ROOT}/CMakeLists.txt")
    message(STATUS "Using provided Steinberg VST3 SDK at: ${VST3_SDK_ROOT}")
    add_subdirectory("${VST3_SDK_ROOT}" "${CMAKE_BINARY_DIR}/vst3sdk")
  else()
    include(FetchContent)
    FetchContent_Declare(
      vst3sdk
      GIT_REPOSITORY https://github.com/steinbergmedia/vst3sdk.git
      GIT_TAG v3.7.12_build_20
      GIT_SHALLOW FALSE
      GIT_SUBMODULES "base;cmake;pluginterfaces;public.sdk"
      GIT_SUBMODULES_RECURSE TRUE
    )
    FetchContent_MakeAvailable(vst3sdk)
  endif()

  if(COMMAND smtg_enable_vst3_sdk AND NOT TARGET sdk)
    smtg_enable_vst3_sdk()
  endif()

  smtg_add_vst3plugin(VocaStudio
    source/version.h
    source/plugin_ids.h
    source/vsp_state.h
    source/vsp_state.cpp
    source/processor.h
    source/processor.cpp
    source/controller.h
    source/controller.cpp
    source/entry.cpp
  )

  target_compile_definitions(VocaStudio PRIVATE VOCASTUDIO_WITH_VST3_SDK=1)
  target_include_directories(VocaStudio PRIVATE source "${CMAKE_CURRENT_BINARY_DIR}")
  target_link_libraries(VocaStudio PRIVATE sdk)

  # Ensure our synced moduleinfo.json is shipped inside the VST3 bundle
  add_custom_command(TARGET VocaStudio POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_BUNDLE_DIR:VocaStudio>/Contents/Resources"
    COMMAND ${CMAKE_COMMAND} -E copy_if_different
      "${CMAKE_CURRENT_SOURCE_DIR}/resource/moduleinfo.json"
      "$<TARGET_BUNDLE_DIR:VocaStudio>/Contents/Resources/moduleinfo.json"
    COMMENT "Copying moduleinfo.json into VocaStudio.vst3 bundle"
  )

  if(WIN32 OR SMTG_WIN)
    target_compile_definitions(VocaStudio PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN UNICODE _UNICODE)
    target_sources(VocaStudio PRIVATE
      resource/win32resource.rc
    )
  elseif(APPLE OR SMTG_MAC)
    smtg_target_set_bundle(VocaStudio
      BUNDLE_IDENTIFIER com.vocastudio.vst3
      COMPANY_NAME "VocaStudio"
    )
  endif()
endif()
