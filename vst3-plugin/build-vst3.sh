#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUILD_DIR="${SCRIPT_DIR}/build"
CONFIG="${1:-Release}"

CMAKE_ARGS=(
  -S "${SCRIPT_DIR}"
  -B "${BUILD_DIR}"
  -DCMAKE_BUILD_TYPE="${CONFIG}"
  -DVOCASTUDIO_BUILD_PLUGIN=ON
  -DVOCASTUDIO_BUILD_TESTS=ON
)

if [[ -n "${VST3_SDK_ROOT:-}" ]]; then
  CMAKE_ARGS+=(-DVST3_SDK_ROOT="${VST3_SDK_ROOT}")
fi

cmake "${CMAKE_ARGS[@]}"
cmake --build "${BUILD_DIR}" --config "${CONFIG}" --parallel
"${BUILD_DIR}/test_vsp_state"

echo "Built VocaStudio.vst3 inside ${BUILD_DIR}/VST3/${CONFIG}/"
