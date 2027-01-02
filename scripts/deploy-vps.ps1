[CmdletBinding()]
param(
    [string]$VpsHost,
    [string]$VpsUser,
    [string]$KeyPath,
    [string]$RemoteBase = '/srv/comi-read',
    [int]$KeepReleases = 3,
    [switch]$SkipBuild,
    [switch]$Rollback,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path

function Read-DotEnvFile {
    param([string]$Path)
    $map = @{}
    if (-not (Test-Path -LiteralPath $Path)) {
        return $map
    }
    foreach ($rawLine in [System.IO.File]::ReadAllLines($Path)) {
        $line = $rawLine.Trim()
        if ([string]::IsNullOrWhiteSpace($line) -or $line.StartsWith('#')) {
            continue
        }
        if ($line.StartsWith('export ')) {
            $line = $line.Substring(7).Trim()
        }
        $eqIdx = $line.IndexOf('=')
        if ($eqIdx -lt 1) {
            continue
        }
        $key = $line.Substring(0, $eqIdx).Trim()
        $value = $line.Substring($eqIdx + 1).Trim()
        if ($value.Length -ge 2 -and (
            ($value.StartsWith('"') -and $value.EndsWith('"')) -or
            ($value.StartsWith("'") -and $value.EndsWith("'"))
        )) {
            $value = $value.Substring(1, $value.Length - 2)
        }
        $map[$key] = $value
    }
    return $map
}

function Resolve-DeploySetting {
    param(
        [string]$ExplicitValue,
        [string]$EnvName,
        [hashtable]$DotEnv,
        [string]$DefaultValue = ''
    )
    if (-not [string]::IsNullOrWhiteSpace($ExplicitValue)) {
        return $ExplicitValue.Trim()
    }
    $envVal = [System.Environment]::GetEnvironmentVariable($EnvName)
    if (-not [string]::IsNullOrWhiteSpace($envVal)) {
        return $envVal.Trim()
    }
    if ($DotEnv.ContainsKey($EnvName) -and -not [string]::IsNullOrWhiteSpace($DotEnv[$EnvName])) {
        return $DotEnv[$EnvName].Trim()
    }
    return $DefaultValue
}

function Expand-UserPath {
    param([string]$PathValue)
    if ([string]::IsNullOrWhiteSpace($PathValue)) {
        return $PathValue
    }
    if ($PathValue -eq '~') {
        return $env:USERPROFILE
    }
    if ($PathValue.StartsWith('~/') -or $PathValue.StartsWith('~\')) {
        return Join-Path $env:USERPROFILE ($PathValue.Substring(2))
    }
    return $PathValue
}

$DotEnv = Read-DotEnvFile -Path (Join-Path $RepoRoot '.env')
$VpsHost = Resolve-DeploySetting -ExplicitValue $VpsHost -EnvName 'COMI_VPS_HOST' -DotEnv $DotEnv
$VpsUser = Resolve-DeploySetting -ExplicitValue $VpsUser -EnvName 'COMI_VPS_USER' -DotEnv $DotEnv -DefaultValue 'ubuntu'
$KeyPath = Expand-UserPath (Resolve-DeploySetting -ExplicitValue $KeyPath -EnvName 'COMI_VPS_KEY_PATH' -DotEnv $DotEnv)
$ServerAliveIntervalRaw = Resolve-DeploySetting -ExplicitValue '' -EnvName 'COMI_VPS_SERVER_ALIVE_INTERVAL' -DotEnv $DotEnv -DefaultValue '30'
$ServerAliveCountMaxRaw = Resolve-DeploySetting -ExplicitValue '' -EnvName 'COMI_VPS_SERVER_ALIVE_COUNT_MAX' -DotEnv $DotEnv -DefaultValue '3'

$ServerAliveInterval = 0
if (-not [int]::TryParse($ServerAliveIntervalRaw, [ref]$ServerAliveInterval) -or $ServerAliveInterval -lt 0) {
    throw "Invalid COMI_VPS_SERVER_ALIVE_INTERVAL: '$ServerAliveIntervalRaw'"
}
$ServerAliveCountMax = 0
if (-not [int]::TryParse($ServerAliveCountMaxRaw, [ref]$ServerAliveCountMax) -or $ServerAliveCountMax -lt 1) {
    throw "Invalid COMI_VPS_SERVER_ALIVE_COUNT_MAX: '$ServerAliveCountMaxRaw'"
}

if ([string]::IsNullOrWhiteSpace($VpsHost)) {
    throw 'Missing VPS host: pass -VpsHost <host>, set $env:COMI_VPS_HOST, or define COMI_VPS_HOST in root .env.'
}
if ([string]::IsNullOrWhiteSpace($KeyPath)) {
    throw 'Missing SSH key path: pass -KeyPath <path>, set $env:COMI_VPS_KEY_PATH, or define COMI_VPS_KEY_PATH in root .env.'
}
$SshTarget = "$VpsUser@$VpsHost"
$SshOpts = @(
    '-o', 'BatchMode=yes',
    '-o', 'IdentitiesOnly=yes',
    '-o', 'ConnectTimeout=10',
    '-o', "ServerAliveInterval=$ServerAliveInterval",
    '-o', "ServerAliveCountMax=$ServerAliveCountMax",
    '-i', $KeyPath
)

function Invoke-Checked {
    param([string]$File, [string[]]$ArgsList, [string]$Label)
    Write-Host "[deploy] $Label" -ForegroundColor Cyan
    & $File @ArgsList
    if ($LASTEXITCODE -ne 0) {
        throw "Failed ($LASTEXITCODE): $Label"
    }
}

if (-not (Test-Path $KeyPath)) {
    throw "SSH key not found: $KeyPath"
}

if ($Rollback) {
    $rollbackScript = @'
set -euo pipefail
BASE="__BASE__"
CURRENT_REAL="$(readlink -f "${BASE}/current" 2>/dev/null || true)"
PREV="$(ls -1dt "${BASE}/releases/"*/ 2>/dev/null | sed 's:/$::' | grep -v "^${CURRENT_REAL}$" | head -n 1 || true)"
if [[ -z "$PREV" ]]; then
  echo "[rollback] No previous release found!" >&2
  exit 1
fi
echo "[rollback] Switching current -> ${PREV}"
ln -sfn "${PREV}" "${BASE}/current"
pm2 startOrReload "${BASE}/current/deploy/vps/ecosystem.config.cjs" --update-env
pm2 save
sleep 2
curl -sf http://127.0.0.1:5000/api/Health
echo ""
echo "[rollback] Done -> ${PREV}"
'@
    $rollbackScript = $rollbackScript.Replace('__BASE__', $RemoteBase).Replace("`r`n", "`n").TrimEnd() + "`n"
    Write-Host "[deploy] Rolling back on $SshTarget..." -ForegroundColor Cyan
    $rollbackScript | & ssh @SshOpts $SshTarget "tr -d '\r' | bash -s"
    if ($LASTEXITCODE -ne 0) { throw "Rollback failed ($LASTEXITCODE)" }
    exit 0
}

if (-not $SkipBuild) {
    Push-Location (Join-Path $RepoRoot 'UI\Web')
    try {
        Invoke-Checked -File 'npm.cmd' -ArgsList @('run', 'cache-locale') -Label 'UI/Web: cache-locale'
        Invoke-Checked -File 'npx.cmd' -ArgsList @('ng', 'build', '--configuration', 'production') -Label 'UI/Web: ng build (production)'
    } finally {
        Pop-Location
    }

    Push-Location (Join-Path $RepoRoot 'server-nest')
    try {
        Invoke-Checked -File 'npm.cmd' -ArgsList @('run', 'typecheck') -Label 'server-nest: typecheck'
        Invoke-Checked -File 'npm.cmd' -ArgsList @('run', 'build') -Label 'server-nest: build'
    } finally {
        Pop-Location
    }
}

$Timestamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$StageDir = Join-Path $env:TEMP "comi-read-release-$Timestamp"
$TarPath = Join-Path $env:TEMP "comi-read-release-$Timestamp.tar.gz"

try {
    New-Item -ItemType Directory -Force -Path `
        (Join-Path $StageDir 'server-nest'), `
        (Join-Path $StageDir 'UI\Web\dist'), `
        (Join-Path $StageDir 'deploy\vps') | Out-Null

    Write-Host "[deploy] Staging artifacts -> $StageDir" -ForegroundColor Cyan
    Copy-Item -Recurse -Force (Join-Path $RepoRoot 'server-nest\dist') (Join-Path $StageDir 'server-nest\dist')
    Copy-Item -Force (Join-Path $RepoRoot 'server-nest\package.json') (Join-Path $StageDir 'server-nest\package.json')
    Copy-Item -Force (Join-Path $RepoRoot 'server-nest\package-lock.json') (Join-Path $StageDir 'server-nest\package-lock.json')
    Copy-Item -Recurse -Force (Join-Path $RepoRoot 'UI\Web\dist\browser') (Join-Path $StageDir 'UI\Web\dist\browser')
    Copy-Item -Force (Join-Path $RepoRoot 'deploy\vps\ecosystem.config.cjs') (Join-Path $StageDir 'deploy\vps\ecosystem.config.cjs')
    Copy-Item -Force (Join-Path $RepoRoot 'deploy\vps\nginx-comi-read.conf.template') (Join-Path $StageDir 'deploy\vps\nginx-comi-read.conf.template')

    if ($DryRun) {
        $totalBytes = (Get-ChildItem -Recurse -File $StageDir | Measure-Object -Property Length -Sum).Sum
        Write-Host ("[deploy] DryRun OK: staged {0:N2} MB at {1}" -f ($totalBytes / 1MB), $StageDir) -ForegroundColor Green
        exit 0
    }

    Invoke-Checked -File 'tar.exe' -ArgsList @('-czf', $TarPath, '-C', $StageDir, '.') -Label "Packing tarball $TarPath"
    $sizeMb = (Get-Item $TarPath).Length / 1MB
    Write-Host ("[deploy] Tarball size: {0:N2} MB" -f $sizeMb) -ForegroundColor Green

    $RemoteTar = "$RemoteBase/releases/$Timestamp.tar.gz"
    Invoke-Checked -File 'scp' -ArgsList ($SshOpts + @($TarPath, "${SshTarget}:$RemoteTar")) -Label "Uploading tarball to $SshTarget"

    $remoteScript = @'
set -euo pipefail
BASE="__BASE__"
TS="__TS__"
KEEP="__KEEP__"
REL="${BASE}/releases/${TS}"
TAR="${BASE}/releases/${TS}.tar.gz"
PREV_REAL="$(readlink -f "${BASE}/current" 2>/dev/null || true)"

mkdir -p "${REL}"
tar -xzf "${TAR}" -C "${REL}"
rm -f "${TAR}"

echo "[remote] Installing production dependencies with Node 22..."
cd "${REL}/server-nest"
PATH="/opt/node22/bin:${PATH}" npm ci --omit=dev --no-audit --no-fund

echo "[remote] Switching current symlink -> ${REL}"
ln -sfn "${REL}" "${BASE}/current"

pm2 startOrReload "${BASE}/current/deploy/vps/ecosystem.config.cjs" --update-env

echo "[remote] Waiting for health check..."
OK=0
for i in $(seq 1 20); do
  if curl -sf http://127.0.0.1:5000/api/Health | grep -q "^Ok$"; then
    OK=1
    break
  fi
  sleep 1
done

if [[ "$OK" != "1" ]]; then
  echo "[remote] Health check FAILED! Recent error logs:" >&2
  tail -n 40 "${BASE}/config/logs/pm2-error.log" 2>/dev/null || true
  if [[ -n "$PREV_REAL" && -d "$PREV_REAL" ]]; then
    echo "[remote] Rolling back to ${PREV_REAL}..." >&2
    ln -sfn "${PREV_REAL}" "${BASE}/current"
    pm2 startOrReload "${BASE}/current/deploy/vps/ecosystem.config.cjs" --update-env
  fi
  exit 1
fi

pm2 save
echo "[remote] Health OK!"

echo "[remote] Pruning old releases (keeping ${KEEP})..."
ls -1dt "${BASE}/releases/"*/ 2>/dev/null | sed 's:/$::' | tail -n +$((KEEP + 1)) | while read -r old; do
  if [[ -n "$old" && "$old" != "$(readlink -f "${BASE}/current")" ]]; then
    rm -rf "$old"
    echo "[remote] Removed old release: $old"
  fi
done
'@
    $remoteScript = $remoteScript.Replace('__BASE__', $RemoteBase).Replace('__TS__', $Timestamp).Replace('__KEEP__', "$KeepReleases").Replace("`r`n", "`n").TrimEnd() + "`n"
    Write-Host "[deploy] Activating release $Timestamp on $SshTarget..." -ForegroundColor Cyan
    $remoteScript | & ssh @SshOpts $SshTarget "tr -d '\r' | bash -s"
    if ($LASTEXITCODE -ne 0) {
        throw "Remote activation failed ($LASTEXITCODE)"
    }

    Write-Host "[deploy] SUCCESS -> release $Timestamp is live on $SshTarget (127.0.0.1:5000)" -ForegroundColor Green
} finally {
    if (Test-Path $StageDir) { Remove-Item -Recurse -Force $StageDir -ErrorAction SilentlyContinue }
    if (Test-Path $TarPath) { Remove-Item -Force $TarPath -ErrorAction SilentlyContinue }
}
