[CmdletBinding()]
param(
    [string]$OutDir = 'dist\comi-read-client'
)

$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$ClientDir = Join-Path $RepoRoot 'client-desktop'
$BuildDir = Join-Path $ClientDir 'build\ucrt64-release'
$TargetDir = Join-Path $RepoRoot $OutDir
$MsysBin = 'D:\Programs-ver-Later\msys64\ucrt64\bin'

$env:PATH = "$MsysBin;$env:PATH"

Push-Location $ClientDir
try {
    Write-Host '[pkg] Configuring CMake preset ucrt64-release...' -ForegroundColor Cyan
    & "$MsysBin\cmake.exe" --preset ucrt64-release
    if ($LASTEXITCODE -ne 0) { throw "CMake configure failed ($LASTEXITCODE)" }

    Write-Host '[pkg] Building Release binaries...' -ForegroundColor Cyan
    & "$MsysBin\cmake.exe" --build --preset ucrt64-release
    if ($LASTEXITCODE -ne 0) { throw "CMake build failed ($LASTEXITCODE)" }

    Write-Host '[pkg] Running Qt Test suite...' -ForegroundColor Cyan
    & "$MsysBin\ctest.exe" --preset ucrt64-release --output-on-failure
    if ($LASTEXITCODE -ne 0) { throw "ctest failed ($LASTEXITCODE)" }
} finally {
    Pop-Location
}

if (Test-Path $TargetDir) { Remove-Item -Recurse -Force $TargetDir }
New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null

Copy-Item -Force (Join-Path $BuildDir 'comiread-cli.exe') $TargetDir
Copy-Item -Force (Join-Path $BuildDir 'comiread-gui.exe') $TargetDir

Write-Host '[pkg] Running windeployqt6...' -ForegroundColor Cyan
& "$MsysBin\windeployqt6.exe" --no-translations --no-opengl-sw --dir $TargetDir (Join-Path $TargetDir 'comiread-gui.exe')
if ($LASTEXITCODE -ne 0) { throw "windeployqt6 failed ($LASTEXITCODE)" }

# Remove OpenSSL TLS backend if copied (Windows uses native qschannelbackend)
$ossl = Join-Path $TargetDir 'tls\qopensslbackend.dll'
if (Test-Path $ossl) { Remove-Item -Force $ossl }

# Copy required MinGW runtime & Qt dependencies reported by ldd that windeployqt6 may omit
$mingwDlls = @(
    'libgcc_s_seh-1.dll', 'libstdc++-6.dll', 'libwinpthread-1.dll',
    'libb2-1.dll', 'libbrotlicommon.dll', 'libbrotlidec.dll', 'libbz2-1.dll',
    'libdouble-conversion.dll', 'libfreetype-6.dll', 'libglib-2.0-0.dll',
    'libgraphite2.dll', 'libharfbuzz-0.dll', 'libiconv-2.dll',
    'libicudt79.dll', 'libicuin79.dll', 'libicuuc79.dll', 'libintl-8.dll',
    'libmd4c.dll', 'libpcre2-8-0.dll', 'libpcre2-16-0.dll', 'libpng16-16.dll',
    'libz-1.dll', 'zlib1.dll', 'libzstd.dll'
)
foreach ($dll in $mingwDlls) {
    $src = Join-Path $MsysBin $dll
    if ((Test-Path $src) -and -not (Test-Path (Join-Path $TargetDir $dll))) {
        Copy-Item -Force $src $TargetDir
    }
}

# Preserve installer/shortcut icon & licenses
Copy-Item -Force (Join-Path $ClientDir 'src\gui\resources\app-icon.ico') (Join-Path $TargetDir 'app-icon.ico')
Copy-Item -Force (Join-Path $ClientDir 'third_party\miniz\LICENSE') (Join-Path $TargetDir 'LICENSE-miniz.txt')
$rootLic = Join-Path $RepoRoot 'LICENSE'
if (Test-Path $rootLic) { Copy-Item -Force $rootLic (Join-Path $TargetDir 'LICENSE-comi-read.txt') }

$sizeMb = (Get-ChildItem -Recurse -File $TargetDir | Measure-Object -Property Length -Sum).Sum / 1MB
Write-Host ("[pkg] Packaged successfully -> {0} ({1:N2} MB)" -f $TargetDir, $sizeMb) -ForegroundColor Green
