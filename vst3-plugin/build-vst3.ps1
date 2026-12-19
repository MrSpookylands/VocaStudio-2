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
  "-DVOCASTUDIO_BUILD_TESTS=ON"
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
& (Join-Path $BuildDir "$Config\test_vsp_state.exe")
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$BundlePath = Join-Path $BuildDir "VST3\$Config\VocaStudio.vst3"
if (Test-Path -LiteralPath $BundlePath) {
  Write-Host "SUCCESS: Built $BundlePath"
  Write-Host "Install by copying VocaStudio.vst3 to C:\Program Files\Common Files\VST3\"
} else {
  throw "Build completed but VocaStudio.vst3 bundle was not found at $BundlePath"
}
