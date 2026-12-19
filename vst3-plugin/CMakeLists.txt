cmake_minimum_required(VERSION 3.20)
project(VocaStudioVST3 VERSION 1.7.3 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

option(VOCASTUDIO_BUILD_TESTS "Build standalone C++ state/preset unit tests" ON)

if(VOCASTUDIO_BUILD_TESTS)
  add_executable(test_vsp_state
    source/vsp_state.cpp
    tests/test_vsp_state.cpp
  )
  target_include_directories(test_vsp_state PRIVATE source)
endif()

option(VOCASTUDIO_BUILD_PLUGIN "Fetch Steinberg VST3 SDK and build VocaStudio.vst3" ON)

if(VOCASTUDIO_BUILD_PLUGIN)
  include(FetchContent)

  set(SMTG_ENABLE_VST3_PLUGIN_EXAMPLES OFF CACHE BOOL "" FORCE)
  set(SMTG_ENABLE_VST3_HOSTING_EXAMPLES OFF CACHE BOOL "" FORCE)
  set(SMTG_CREATE_PLUGIN_LINK OFF CACHE BOOL "" FORCE)
  set(SMTG_RUN_VST_VALIDATOR OFF CACHE BOOL "" FORCE)
  set(SMTG_ADD_VSTGUI OFF CACHE BOOL "" FORCE)

  if(DEFINED VST3_SDK_ROOT AND EXISTS "${VST3_SDK_ROOT}/CMakeLists.txt")
    add_subdirectory("${VST3_SDK_ROOT}" "${CMAKE_BINARY_DIR}/vst3sdk")
  else()
    FetchContent_Declare(
      vst3sdk
      GIT_REPOSITORY https://github.com/steinbergmedia/vst3sdk.git
      GIT_TAG v3.7.12_build_20
      GIT_SHALLOW TRUE
      GIT_SUBMODULES "base;pluginterfaces;public.sdk"
    )
    FetchContent_MakeAvailable(vst3sdk)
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
  target_include_directories(VocaStudio PRIVATE source)
  target_link_libraries(VocaStudio PRIVATE sdk)

  smtg_target_configure_version_file(VocaStudio)

  if(SMTG_WIN)
    smtg_target_set_bundle(VocaStudio
      BUNDLE_IDENTIFIER com.vocastudio.vst3
      COMPANY_NAME "VocaStudio"
    )
    target_sources(VocaStudio PRIVATE
      resource/win32resource.rc
    )
  elseif(SMTG_MAC)
    smtg_target_set_bundle(VocaStudio
      BUNDLE_IDENTIFIER com.vocastudio.vst3
      COMPANY_NAME "VocaStudio"
    )
  endif()
endif()
