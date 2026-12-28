param(
  [string]$Config = "Release",
  [string]$SdkRoot = ""
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$BuildDir = Join-Path $ScriptDir "build-win64"

$cmakeArgs = @(
  "-S", $ScriptDir,
  "-B", $BuildDir,
  "-A", "x64",
  "-DVOCASTUDIO_BUILD_PLUGIN=ON",
  "-DVOCASTUDIO_BUILD_TESTS=ON",
  "-DSMTG_ENABLE_VST3_PLUGIN_EXAMPLES=OFF",
  "-DSMTG_ENABLE_VST3_HOSTING_EXAMPLES=OFF",
  "-DSMTG_ENABLE_VSTGUI_SUPPORT=OFF",
  "-DSMTG_ADD_VSTGUI=OFF",
  "-DSMTG_ADD_VST3_PLUGINS_SAMPLES=OFF",
  "-DSMTG_ADD_VST3_HOSTING_SAMPLES=OFF",
  "-DSMTG_CREATE_PLUGIN_LINK=OFF",
  "-DSMTG_CREATE_MODULE_INFO=OFF",
  "-DSMTG_RUN_VST_VALIDATOR=OFF",
  "-DSMTG_ENABLE_TARGET_VARS_FILE_GENERATION=OFF",
  "-DSMTG_USE_STATIC_CRT=ON"
)

if ($SdkRoot -ne "") {
  $cmakeArgs += "-DVST3_SDK_ROOT=$SdkRoot"
}

Write-Host "Configuring VocaStudio.vst3 (Windows x64)..."
cmake @cmakeArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "Building VocaStudio.vst3 ($Config)..."
cmake --build $BuildDir --config $Config --parallel
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "Running VSP1 state & .vstpreset unit tests..."
$TestExe = Get-ChildItem -Path $BuildDir -Recurse -Filter "test_vsp_state.exe" -File | Select-Object -First 1
if (-not $TestExe) {
  throw "test_vsp_state.exe was not found under $BuildDir"
}
& $TestExe.FullName
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$Bundle = Get-ChildItem -Path $BuildDir -Recurse -Filter "VocaStudio.vst3" | Where-Object { $_.PSIsContainer } | Select-Object -First 1
if (-not $Bundle) {
  $Bundle = Get-ChildItem -Path $BuildDir -Recurse -Filter "VocaStudio.vst3" -File | Select-Object -First 1
}
if ($Bundle) {
  if ($Bundle.PSIsContainer) {
    $resDir = Join-Path $Bundle.FullName "Contents\Resources"
    if (-not (Test-Path -LiteralPath $resDir)) {
      New-Item -ItemType Directory -Path $resDir -Force | Out-Null
    }
    $modInfo = Join-Path $resDir "moduleinfo.json"
    if (-not (Test-Path -LiteralPath $modInfo)) {
      Copy-Item -LiteralPath (Join-Path $ScriptDir "resource\moduleinfo.json") -Destination $modInfo -Force
    }
  }
  Write-Host "SUCCESS: Built $($Bundle.FullName)"
  Write-Host "Install by copying VocaStudio.vst3 to C:\Program Files\Common Files\VST3\"
} else {
  throw "Build completed but VocaStudio.vst3 bundle was not found under $BuildDir"
}
