[CmdletBinding()]
param(
    [string]$RepoRoot = (Split-Path -Parent $PSScriptRoot),
    [string]$RemoteUrl = "",
    [string]$SecretsFile = "",
    [int]$UiPort = 5173,
    [int]$ApiPort = 3001,
    [string]$LaunchAttemptId = "",
    [string]$ExpectedSourceCommit = "",
    [switch]$RequireClean,
    [switch]$UseExistingService,
    [switch]$Detached,
    [switch]$Controller
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$RepoRoot = [System.IO.Path]::GetFullPath($RepoRoot)
$packageJson = Join-Path $RepoRoot "package.json"
$electronCommand = Join-Path $RepoRoot "node_modules\.bin\electron.cmd"
$runtimeRoot = Join-Path $env:LOCALAPPDATA "HASHI\Workbench"
$runtimeStateDir = Join-Path $runtimeRoot "state"
$profileDir = Join-Path $runtimeRoot "profile"
$startupStatePath = Join-Path $runtimeStateDir "startup.json"
$electronIdentityPath = Join-Path $runtimeStateDir "electron-identity.json"

if (-not (Test-Path -LiteralPath $packageJson -PathType Leaf)) {
    throw "HASHI Workbench package.json is missing: $packageJson"
}
if (-not (Test-Path -LiteralPath $electronCommand -PathType Leaf)) {
    throw "HASHI Workbench dependencies are missing. Run npm ci first."
}

$componentCheckCode = "const {inspectComponents} = require('./electron/desktop/component_source.cjs'); const res = inspectComponents({repositoryRoot: " + ($RepoRoot | ConvertTo-Json -Compress) + "}); process.stdout.write(JSON.stringify(res)); if (!res.ok) process.exit(1);"
function Get-DesktopComponentInspection {
    $componentCheckOutput = $null
    try {
        $componentCheckOutput = & node -e $componentCheckCode 2>$null
        if ($LASTEXITCODE -ne 0) {
            return [pscustomobject]@{ ok = $false; status = 'inspection_failed' }
        }
    } catch {
        return [pscustomobject]@{ ok = $false; status = 'inspection_failed' }
    }
    if ([string]::IsNullOrWhiteSpace(($componentCheckOutput -join ""))) {
        return [pscustomobject]@{ ok = $false; status = 'inspection_failed' }
    }
    try {
        return ($componentCheckOutput | ConvertFrom-Json -ErrorAction Stop)
    } catch {
        return [pscustomobject]@{ ok = $false; status = 'inspection_failed' }
    }
}

$inspection = Get-DesktopComponentInspection

if (-not $inspection.ok) {
    switch ($inspection.status) {
        'missing' {
            Write-Warning "HASHI-WORKBENCH-COMPONENTS-MISSING: Desktop features will remain disabled. Reinstall Workbench, then restart."
        }
        'incomplete' {
            Write-Warning "HASHI-WORKBENCH-COMPONENTS-INCOMPLETE: Only independently healthy desktop features will be available. Restore the missing component closure, then restart Workbench."
        }
        'invalid_manifest' {
            Write-Warning "HASHI-WORKBENCH-COMPONENTS-INVALID-MANIFEST: Desktop features will remain disabled. Rebuild the staged components or reinstall Workbench."
        }
        default {
            Write-Warning "HASHI-WORKBENCH-COMPONENTS-UNREADY: Desktop features will remain disabled until component validation succeeds."
        }
    }
}

New-Item -ItemType Directory -Force -Path $runtimeStateDir, $profileDir | Out-Null
$resolvedLaunchAttemptId = if (
    $LaunchAttemptId -match '^[A-Za-z0-9][A-Za-z0-9_-]{7,79}$'
) {
    $LaunchAttemptId
} else {
    [guid]::NewGuid().ToString()
}

if ($Detached -and -not $Controller) {
    $powershell = (Get-Command powershell.exe -ErrorAction Stop).Source
    $controllerArguments = @(
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle", "Hidden",
        "-ExecutionPolicy", "Bypass",
        "-File", ('"{0}"' -f $PSCommandPath),
        "-RepoRoot", ('"{0}"' -f $RepoRoot),
        "-UiPort", [string]$UiPort,
        "-ApiPort", [string]$ApiPort,
        "-LaunchAttemptId", $resolvedLaunchAttemptId,
        "-Controller"
    )
    if ($ExpectedSourceCommit.Trim()) {
        $controllerArguments += @(
            "-ExpectedSourceCommit",
            $ExpectedSourceCommit.Trim().ToLowerInvariant()
        )
    }
    if ($RequireClean) {
        $controllerArguments += "-RequireClean"
    }
    if ($UseExistingService) {
        $controllerArguments += "-UseExistingService"
    }
    if ($RemoteUrl.Trim()) {
        $controllerArguments += @("-RemoteUrl", ('"{0}"' -f $RemoteUrl.Trim()))
    }
    if ($SecretsFile.Trim()) {
        $controllerArguments += @(
            "-SecretsFile",
            ('"{0}"' -f ([System.IO.Path]::GetFullPath($SecretsFile)))
        )
    }
    $controllerProcess = Start-Process -FilePath $powershell `
        -ArgumentList $controllerArguments -WindowStyle Hidden -PassThru
    $deadline = [DateTimeOffset]::UtcNow.AddSeconds(120)
    $probeUrl = "http://127.0.0.1:$ApiPort/api/config?local_only=1"
    do {
        if ($controllerProcess.HasExited) {
            throw (
                "HASHI-WORKBENCH-CONTROLLER-EXITED: controller exited with " +
                "code $($controllerProcess.ExitCode) before readiness."
            )
        }
        try {
            $response = Invoke-WebRequest -Uri $probeUrl -UseBasicParsing -TimeoutSec 2
            $runtimeConfig = $response.Content | ConvertFrom-Json -ErrorAction Stop
            $runtimeFields = @($runtimeConfig.PSObject.Properties.Name)
            $runtimeShapeValid = (
                $runtimeFields -contains "runtimeRunId" -and
                $runtimeFields -contains "sourceCommit" -and
                $runtimeFields -contains "hashi" -and
                $runtimeFields -contains "agents" -and
                $runtimeConfig.agents -is [System.Array]
            )
            if ($response.StatusCode -ge 200 -and $response.StatusCode -lt 300 -and $runtimeShapeValid) {
                [ordered]@{
                    ok = $true
                    attempt_id = $resolvedLaunchAttemptId
                    controller_pid = [int]$controllerProcess.Id
                    workbench_url = "http://127.0.0.1:$UiPort/"
                } | ConvertTo-Json -Compress
                exit 0
            }
        } catch {
            # Readiness is bounded below; transient connection errors are expected.
        }
        Start-Sleep -Milliseconds 300
    } while ([DateTimeOffset]::UtcNow -lt $deadline)
    & "$env:SystemRoot\System32\taskkill.exe" /PID $controllerProcess.Id /T /F `
        2>$null | Out-Null
    throw "HASHI-WORKBENCH-STARTUP-TIMEOUT: local API did not become ready."
}

$sourceCommit = "unversioned"
$sourceBranch = "detached"
$gitSafeRoot = $RepoRoot.Replace('\', '/')
try {
    $candidateCommit = (
        & git -C $RepoRoot -c "safe.directory=$gitSafeRoot" rev-parse HEAD `
            2>$null
    ).Trim()
    if ($candidateCommit -match '^[0-9a-f]{40}$') { $sourceCommit = $candidateCommit }
    $candidateBranch = (
        & git -C $RepoRoot -c "safe.directory=$gitSafeRoot" branch `
            --show-current 2>$null
    ).Trim()
    if (-not [string]::IsNullOrWhiteSpace($candidateBranch)) { $sourceBranch = $candidateBranch }
} catch {
    # A source checkout without Git remains launchable; package builds still
    # require a clean, committed revision.
}
$expectedCommit = $ExpectedSourceCommit.Trim().ToLowerInvariant()
if ($expectedCommit) {
    if ($expectedCommit -notmatch '^[0-9a-f]{40}$') {
        throw "HASHI-WORKBENCH-EXPECTED-COMMIT-INVALID"
    }
    if ($sourceCommit -ne $expectedCommit) {
        throw (
            "HASHI-WORKBENCH-SOURCE-COMMIT-MISMATCH: expected " +
            "$expectedCommit, found $sourceCommit."
        )
    }
}
if ($RequireClean) {
    $sourceStatus = @(
        & git -C $RepoRoot -c "safe.directory=$gitSafeRoot" status `
            --porcelain=v1 --untracked-files=all
    )
    if ($LASTEXITCODE -ne 0 -or $sourceStatus.Count -ne 0) {
        throw "HASHI-WORKBENCH-SOURCE-DIRTY"
    }
}
$runId = $resolvedLaunchAttemptId

if ($RemoteUrl.Trim()) {
    $env:HASHI_REMOTE_URL = $RemoteUrl.Trim()
}
if ($SecretsFile.Trim()) {
    $env:HASHI_WORKBENCH_SECRETS_FILE = [System.IO.Path]::GetFullPath($SecretsFile)
}
$env:HASHI_WORKBENCH_URL = "http://127.0.0.1:$UiPort/"
$env:HASHI_WORKBENCH_API_URL = "http://127.0.0.1:$ApiPort/api/config"
$env:HASHI_WORKBENCH_PROFILE_DIR = $profileDir
$env:HASHI_WORKBENCH_STATE_DIR = $runtimeStateDir
$env:HASHI_WORKBENCH_DATA_DIR = Join-Path $runtimeRoot "data"
$env:HASHI_WORKBENCH_STARTUP_STATE = $startupStatePath
$env:HASHI_WORKBENCH_ELECTRON_IDENTITY = $electronIdentityPath
$env:HASHI_WORKBENCH_REPOSITORY_ROOT = $RepoRoot
$env:HASHI_WORKBENCH_SOURCE_COMMIT = $sourceCommit
$env:HASHI_WORKBENCH_SOURCE_BRANCH = $sourceBranch
$env:HASHI_WORKBENCH_RUN_ID = $runId
$env:HASHI_WORKBENCH_RUNTIME_CLASS = "developer_source"
$env:HASHI_WORKBENCH_USE_EXISTING_SERVICE = if ($UseExistingService) { "1" } else { "0" }
$env:PORT = [string]$ApiPort
$env:HASHI_CLIENT_PORT = [string]$UiPort
$env:HASHI_SERVER_PORT = [string]$ApiPort

$startupState = [ordered]@{
    schema_version = 1
    launch_id = $runId
    run_id = $runId
    updated_at = [DateTimeOffset]::UtcNow.ToString("o")
    stage = "services_starting"
    status = "starting"
    progress = 12
    ceiling = 32
    message = "Starting HASHI Workbench services..."
    launcher_pid = $PID
}
[IO.File]::WriteAllText(
    $startupStatePath,
    (($startupState | ConvertTo-Json -Compress) + [Environment]::NewLine),
    (New-Object Text.UTF8Encoding($false))
)

$arguments = @("/d", "/s", "/c", '"npm.cmd run dev"')
$developmentProcess = $null
if (-not $UseExistingService) {
    $developmentProcess = Start-Process `
        -FilePath "$env:SystemRoot\System32\cmd.exe" `
        -ArgumentList $arguments `
        -WorkingDirectory $RepoRoot `
        -WindowStyle Hidden `
        -PassThru
}

try {
    # Electron owns the visible readiness loop and can therefore show the
    # startup surface while Vite and the local API come online.
    & $electronCommand $RepoRoot
    if ($LASTEXITCODE -ne 0) {
        throw "HASHI Workbench Electron exited with code $LASTEXITCODE."
    }
} finally {
    if ($null -ne $developmentProcess -and -not $developmentProcess.HasExited) {
        & "$env:SystemRoot\System32\taskkill.exe" /PID $developmentProcess.Id /T /F 2>$null | Out-Null
    }
    Remove-Item -LiteralPath $startupStatePath -Force -ErrorAction SilentlyContinue
}
