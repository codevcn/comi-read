[CmdletBinding()]
param(
    [string]$OutDir = 'dist\comi-read-client',
    [string]$InstallerOutDir = 'dist\installer',
    [switch]$BuildInstaller,
    [switch]$SkipBuild,
    [string]$InnoCompiler = '',
    [string]$AppVersion = ''
)

$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$ClientDir = Join-Path $RepoRoot 'client-desktop'
$BuildDir = Join-Path $ClientDir 'build\ucrt64-release'
$TargetDir = if ([System.IO.Path]::IsPathRooted($OutDir)) { $OutDir } else { Join-Path $RepoRoot $OutDir }
$InstallerTargetDir = if ([System.IO.Path]::IsPathRooted($InstallerOutDir)) { $InstallerOutDir } else { Join-Path $RepoRoot $InstallerOutDir }
$CMakeListsPath = Join-Path $ClientDir 'CMakeLists.txt'
$IssPath = Join-Path $RepoRoot 'scripts\installer\comi-read.iss'
$IconPath = Join-Path $RepoRoot 'brand-kit\installer\app-icon.ico'
$MsysBin = 'D:\Programs-ver-Later\msys64\ucrt64\bin'

function Resolve-ClientVersion {
    param([string]$OverrideVersion, [string]$CMakePath)
    if ($OverrideVersion) {
        if ($OverrideVersion -notmatch '^\d+\.\d+\.\d+$') {
            throw "Invalid -AppVersion '$OverrideVersion' (expected SemVer X.Y.Z)."
        }
        return $OverrideVersion
    }
    if (-not (Test-Path $CMakePath)) {
        throw "Cannot read client version: missing $CMakePath"
    }
    $content = Get-Content -Raw -Path $CMakePath
    if ($content -match 'project\(\s*comi_read_client\s+VERSION\s+(\d+\.\d+\.\d+)') {
        return $Matches[1]
    }
    throw "Could not parse project(comi_read_client VERSION X.Y.Z) from $CMakePath"
}

function Resolve-InnoCompiler {
    param([string]$ExplicitPath)
    if ($ExplicitPath) {
        if (-not (Test-Path $ExplicitPath)) {
            throw "Specified Inno Setup compiler not found: $ExplicitPath"
        }
        return (Resolve-Path $ExplicitPath).Path
    }
    $cmd = Get-Command ISCC.exe -ErrorAction SilentlyContinue
    if ($cmd) {
        return $cmd.Source
    }
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe'),
        (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'),
        (Join-Path $env:ProgramFiles 'Inno Setup 6\ISCC.exe')
    )
    foreach ($cand in $candidates) {
        if ($cand -and (Test-Path $cand)) {
            return $cand
        }
    }
    throw 'Inno Setup 6 compiler (ISCC.exe) not found. Install Inno Setup 6 or pass -InnoCompiler <path>.'
}

function Assert-StagedBundle {
    param([string]$Dir)
    $required = @(
        'comiread-cli.exe',
        'comiread-gui.exe',
        'platforms\qwindows.dll',
        'tls\qschannelbackend.dll',
        'app-icon.ico',
        'README.md',
        'LICENSE-comi-read.txt',
        'LICENSE-miniz.txt'
    )
    foreach ($rel in $required) {
        $full = Join-Path $Dir $rel
        if (-not (Test-Path $full)) {
            throw "Staged bundle check failed — missing required file: $full"
        }
    }
    $forbidden = Join-Path $Dir 'tls\qopensslbackend.dll'
    if (Test-Path $forbidden) {
        throw "Staged bundle check failed — forbidden OpenSSL backend present: $forbidden"
    }
}

$ResolvedVersion = Resolve-ClientVersion -OverrideVersion $AppVersion -CMakePath $CMakeListsPath
Write-Host ("[pkg] Target Comi Read Client version: {0}" -f $ResolvedVersion) -ForegroundColor Cyan

if (-not $SkipBuild) {
    if (-not (Test-Path $MsysBin)) {
        throw "MSYS2 UCRT64 bin directory not found: $MsysBin"
    }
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

    # Preserve installer/shortcut icon, AI/CLI README, & licenses
    Copy-Item -Force (Join-Path $ClientDir 'src\gui\resources\app-icon.ico') (Join-Path $TargetDir 'app-icon.ico')
    Copy-Item -Force (Join-Path $ClientDir 'README.md') (Join-Path $TargetDir 'README.md')
    Copy-Item -Force (Join-Path $ClientDir 'third_party\miniz\LICENSE') (Join-Path $TargetDir 'LICENSE-miniz.txt')
    $rootLic = Join-Path $RepoRoot 'LICENSE'
    if (Test-Path $rootLic) { Copy-Item -Force $rootLic (Join-Path $TargetDir 'LICENSE-comi-read.txt') }

    Assert-StagedBundle -Dir $TargetDir
    $sizeMb = (Get-ChildItem -Recurse -File $TargetDir | Measure-Object -Property Length -Sum).Sum / 1MB
    Write-Host ("[pkg] Packaged successfully -> {0} ({1:N2} MB)" -f $TargetDir, $sizeMb) -ForegroundColor Green
} else {
    Write-Host ("[pkg] -SkipBuild set; validating existing staged bundle at {0}" -f $TargetDir) -ForegroundColor Yellow
    Assert-StagedBundle -Dir $TargetDir
}

if ($BuildInstaller) {
    if (-not (Test-Path $IssPath)) {
        throw "Inno Setup script not found: $IssPath"
    }
    if (-not (Test-Path $IconPath)) {
        throw "Installer icon not found: $IconPath"
    }
    $isccPath = Resolve-InnoCompiler -ExplicitPath $InnoCompiler
    New-Item -ItemType Directory -Force -Path $InstallerTargetDir | Out-Null

    Write-Host ("[pkg] Compiling Inno Setup installer using {0}..." -f $isccPath) -ForegroundColor Cyan
    & $isccPath `
        "/DAppVersion=$ResolvedVersion" `
        "/DStageDir=$TargetDir" `
        "/DOutputDir=$InstallerTargetDir" `
        "/DIconFile=$IconPath" `
        $IssPath
    if ($LASTEXITCODE -ne 0) { throw "ISCC failed ($LASTEXITCODE)" }

    $setupExe = Join-Path $InstallerTargetDir ("ComiRead-Setup-{0}.exe" -f $ResolvedVersion)
    if (-not (Test-Path $setupExe)) {
        throw "Expected installer not produced: $setupExe"
    }
    $setupSizeMb = (Get-Item $setupExe).Length / 1MB
    $setupHash = (Get-FileHash -Algorithm SHA256 -Path $setupExe).Hash.ToLower()
    Write-Host ("[pkg] Installer built -> {0} ({1:N2} MB)" -f $setupExe, $setupSizeMb) -ForegroundColor Green
    Write-Host ("[pkg] SHA-256: {0}" -f $setupHash) -ForegroundColor Green
}
