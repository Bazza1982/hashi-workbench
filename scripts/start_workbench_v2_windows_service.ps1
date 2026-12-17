<#
.SYNOPSIS
Runs the built HASHI Workbench server under a finite-delay restart loop.

.DESCRIPTION
This script is a process supervisor only. It validates an existing build,
starts the loopback Workbench server, and restarts that
child after exit. It does not register a Windows service or Scheduled Task,
publish the loopback listener to the LAN, configure a reverse proxy or
portproxy, or create Windows Firewall rules. Those deployment steps must be
performed separately and verified through the deployed browser URL.

Release gate: the self-update sidecar writes
<RepoRoot>\.wb-update-release\gate.json while it swaps source/dist/node_modules
during a cutover (or while it restores the previous release). While the gate is
"busy" this supervisor NEVER spawns a server, so no mixed source/dist/
node_modules combination can start, regardless of how slow the swaps are.
The source commit and branch identity are refreshed for every actual server
start, never only once per supervisor process.

A gate is released only after a coherent version has been verified: either
the sidecar verified the restored tree before marking the gate "ready", or
this supervisor's own verified self-heal restored the previous release. A
busy, unreadable, malformed or "recovery_required" gate NEVER permits a
server start; recovery failures preserve the release assets for manual
repair instead of starting an unverified tree.

Capability handshake: at startup this supervisor publishes
<RepoRoot>\.wb-update-release\supervisor-capability.json with its process
identity (pid, UTC start time), the release-gate protocol version it
implements and the exact script it loaded. The self-update sidecar verifies
that declaration against the live process before it may kill the server; a
legacy supervisor (or any generic service manager) publishes nothing and is
refused with a one-time restart instruction - the old server stays online.

Generation-aware self-heal: release assets parked in dist.pre-update /
node_modules.pre-update are restored ONLY when the sidecar's generation
marker (.wb-update-release\parked-assets.json) proves they are THIS update's
.PARAMETER SecretsFile
Path to an existing HASHI secrets.json. When omitted, the script resolves
HASHI_WORKBENCH_SECRETS_FILE from the process, user, then machine environment.

.PARAMETER NodeExe
Optional expected path to node.exe. It must match the runtime selected by the
release manifest; arbitrary executables and PATH lookup are rejected.

.PARAMETER RuntimeManifestPath
Path to the verified Windows Node runtime manifest. Defaults to
packaging\windows\node-runtime.json under the selected repository root.
#>
[CmdletBinding()]
param(
    [string]$RepoRoot = "",
    [string]$NodeExe = "",
    [string]$RuntimeManifestPath = "",
    [string]$SecretsFile = "",
    [string]$RuntimeRoot = "",
    [ValidateRange(1024, 65535)]
    [int]$Port = 5176,
    [ValidateRange(1, 300)]
    [int]$RestartDelaySeconds = 3,
    [ValidateRange(1, 3600)]
    [int]$GateGraceSeconds = 60
)

$ErrorActionPreference = "Stop"
$RepoRoot = if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
    Split-Path -Parent $PSScriptRoot
} else {
    $RepoRoot
}
$RepoRoot = [IO.Path]::GetFullPath($RepoRoot)
$RuntimeRoot = if ([string]::IsNullOrWhiteSpace($RuntimeRoot)) {
    $commonData = [Environment]::GetFolderPath([Environment+SpecialFolder]::CommonApplicationData)
    if ([string]::IsNullOrWhiteSpace($commonData)) {
        throw "Common application data directory is unavailable; pass -RuntimeRoot explicitly."
    }
    Join-Path $commonData "HASHIWorkbenchV2"
} else {
    $RuntimeRoot
}
$RuntimeRoot = [IO.Path]::GetFullPath($RuntimeRoot)
$logDir = Join-Path $RuntimeRoot "logs"
$bootstrapLog = Join-Path $logDir "workbench-$Port.bootstrap.log"

trap {
    try {
        New-Item -ItemType Directory -Force -Path $logDir | Out-Null
        $message = "[$([DateTimeOffset]::UtcNow.ToString('o'))] $($_.Exception.Message)`r`n$($_.ScriptStackTrace)`r`n"
        [IO.File]::AppendAllText($bootstrapLog, $message, (New-Object Text.UTF8Encoding($false)))
    } catch {
        # The scheduled task result remains the fallback diagnostic signal.
    }
    exit 1
}

if ([string]::IsNullOrWhiteSpace($RuntimeManifestPath)) {
    $RuntimeManifestPath = Join-Path $RepoRoot "packaging\windows\node-runtime.json"
}
$RuntimeManifestPath = [IO.Path]::GetFullPath($RuntimeManifestPath)
if (-not (Test-Path -LiteralPath $RuntimeManifestPath -PathType Leaf)) {
    throw "Workbench Node runtime manifest is missing: $RuntimeManifestPath"
}
$runtimeManifest = Get-Content -Raw -LiteralPath $RuntimeManifestPath | ConvertFrom-Json
$expectedRuntimeDirectory = "node-v$($runtimeManifest.node_version)-win-x64"
if ($runtimeManifest.schema_version -ne 1 -or
    $runtimeManifest.node_version -notmatch "^\d+\.\d+\.\d+$" -or
    [string]$runtimeManifest.extracted_directory -ne $expectedRuntimeDirectory -or
    [string]$runtimeManifest.executable -ne "node.exe") {
    throw "Unsupported Workbench Node runtime manifest."
}
$managedRuntimeBase = [IO.Path]::GetFullPath((Join-Path $RuntimeRoot "runtime"))
$manifestNodeExe = [IO.Path]::GetFullPath(
    (Join-Path (Join-Path $managedRuntimeBase $expectedRuntimeDirectory) "node.exe")
)
if (-not [string]::IsNullOrWhiteSpace($NodeExe)) {
    $suppliedNodeExe = [IO.Path]::GetFullPath($NodeExe)
    if (-not [string]::Equals(
        $suppliedNodeExe,
        $manifestNodeExe,
        [StringComparison]::OrdinalIgnoreCase
    )) {
        $suppliedParent = Split-Path -Parent $suppliedNodeExe
        $suppliedGrandparent = if ($suppliedParent) { Split-Path -Parent $suppliedParent } else { "" }
        $suppliedDirName = if ($suppliedParent) { Split-Path -Leaf $suppliedParent } else { "" }
        $suppliedLeafName = Split-Path -Leaf $suppliedNodeExe
        $isStaleManagedRuntime = (
            [string]::Equals($suppliedGrandparent, $managedRuntimeBase, [StringComparison]::OrdinalIgnoreCase) -and
            $suppliedDirName -match "^node-v\d+\.\d+\.\d+-win-x64$" -and
            [string]::Equals($suppliedLeafName, "node.exe", [StringComparison]::OrdinalIgnoreCase)
        )
        if ($isStaleManagedRuntime) {
            try {
                New-Item -ItemType Directory -Force -Path $logDir | Out-Null
                $notice = "[$([DateTimeOffset]::UtcNow.ToString('o'))] Ignoring stale managed -NodeExe '$suppliedNodeExe'; using manifest runtime '$manifestNodeExe'`r`n"
                [IO.File]::AppendAllText($bootstrapLog, $notice, (New-Object Text.UTF8Encoding($false)))
            } catch {
            }
        } else {
            throw "NodeExe must match the Workbench runtime selected by the release manifest."
        }
    }
}
$NodeExe = $manifestNodeExe
$expectedNodeVersion = "v$($runtimeManifest.node_version)"
$SecretsFile = if ([string]::IsNullOrWhiteSpace($SecretsFile)) {
    $candidate = @(
        $env:HASHI_WORKBENCH_SECRETS_FILE
        [Environment]::GetEnvironmentVariable("HASHI_WORKBENCH_SECRETS_FILE", "User")
        [Environment]::GetEnvironmentVariable("HASHI_WORKBENCH_SECRETS_FILE", "Machine")
    ) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -First 1
    [string]$candidate
} else {
    $SecretsFile
}
$NodeExe = [IO.Path]::GetFullPath($NodeExe)
if (-not [string]::IsNullOrWhiteSpace($SecretsFile)) {
    $SecretsFile = [IO.Path]::GetFullPath($SecretsFile)
}
$serverEntry = Join-Path $RepoRoot "server\observed_index.js"
$uiDir = Join-Path $RepoRoot "dist"
$uiIndex = Join-Path $uiDir "index.html"
$stateDir = Join-Path $RuntimeRoot "state"
$dataDir = Join-Path $RuntimeRoot "data"
$connectionsFile = Join-Path $stateDir "connections.json"
$pidFile = Join-Path $RuntimeRoot "workbench-$Port.pid"
$stdoutLog = Join-Path $logDir "workbench-$Port.stdout.log"
$stderrLog = Join-Path $logDir "workbench-$Port.stderr.log"
$releaseGateFile = Join-Path $RepoRoot ".wb-update-release\gate.json"
$gateGraceSeconds = $GateGraceSeconds
$releaseGateDir = Split-Path -Parent $releaseGateFile
$supervisorCapabilityFile = Join-Path $releaseGateDir "supervisor-capability.json"
$parkedAssetsFile = Join-Path $releaseGateDir "parked-assets.json"
$supervisorProtocolVersion = 1

if (-not (Test-Path -LiteralPath $NodeExe -PathType Leaf)) {
    $runtimeInstaller = Join-Path $PSScriptRoot "install_workbench_windows_runtime.ps1"
    $hasDownloadMetadata = (
        -not [string]::IsNullOrWhiteSpace([string]$runtimeManifest.url) -and
        [string]$runtimeManifest.sha256 -match "^[a-fA-F0-9]{64}$"
    )
    if ($hasDownloadMetadata -and (Test-Path -LiteralPath $runtimeInstaller -PathType Leaf)) {
        try {
            New-Item -ItemType Directory -Force -Path $logDir | Out-Null
            $installNotice = "[$([DateTimeOffset]::UtcNow.ToString('o'))] Manifest runtime missing ($NodeExe); installing via $runtimeInstaller`r`n"
            [IO.File]::AppendAllText($bootstrapLog, $installNotice, (New-Object Text.UTF8Encoding($false)))
        } catch {
        }
        & $runtimeInstaller -ManifestPath $RuntimeManifestPath -RuntimeRoot $RuntimeRoot | Out-Null
        if ($LASTEXITCODE -ne 0) {
            throw "Automatic installation of Workbench Node runtime $expectedNodeVersion failed with exit code $LASTEXITCODE."
        }
    }
}

foreach ($requiredFile in @($NodeExe, $serverEntry, $uiIndex)) {
    if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) {
        throw "Required Workbench runtime file is missing: $requiredFile"
    }
}

$actualNodeVersion = [string](& $NodeExe --version)
if ($LASTEXITCODE -ne 0 -or $actualNodeVersion.Trim() -ne $expectedNodeVersion) {
    throw "Workbench Node runtime version is $($actualNodeVersion.Trim()); expected $expectedNodeVersion."
}
$nodeSignature = Get-AuthenticodeSignature -LiteralPath $NodeExe
if ($nodeSignature.Status -ne [Management.Automation.SignatureStatus]::Valid) {
    throw "Workbench Node runtime signature is not valid: $($nodeSignature.Status)"
}

New-Item -ItemType Directory -Force -Path $stateDir, $dataDir, $logDir | Out-Null

$gitCommand = Get-Command git.exe -CommandType Application -ErrorAction SilentlyContinue |
    Select-Object -First 1
$gitExe = if ($gitCommand) { $gitCommand.Source } else { $null }

$env:NODE_ENV = "production"
$env:PORT = [string]$Port
$env:HASHI_SERVER_PORT = [string]$Port
$env:HASHI_CLIENT_PORT = [string]$Port
$env:HASHI_WORKBENCH_UI_DIR = $uiDir
$env:HASHI_WORKBENCH_CONNECTIONS_FILE = $connectionsFile
$env:HASHI_WORKBENCH_AUTO_DISCOVERY = "1"
$env:HASHI_WORKBENCH_LIVE_VOICE = if ($env:HASHI_WORKBENCH_LIVE_VOICE) { $env:HASHI_WORKBENCH_LIVE_VOICE } else { "1" }
$env:HASHI_WORKBENCH_SECRETS_FILE = $SecretsFile
$env:HASHI_WORKBENCH_CLIENT_ID = "WORKBENCH"
$env:HASHI_WORKBENCH_STATE_DIR = $stateDir
$env:HASHI_WORKBENCH_DATA_DIR = $dataDir
$env:HASHI_WORKBENCH_REPOSITORY_ROOT = $RepoRoot
$env:HASHI_WORKBENCH_RUNTIME_CLASS = "windows_service"
$env:HASHI_WORKBENCH_CONNECTIONS_JSON = $null
$env:HASHI_REMOTE_URL = $null
$env:BRIDGE_U_API = $null
$env:BRIDGE_U_ADMIN_TOKEN = $null
$envFile = Join-Path $RepoRoot ".env"
if (Test-Path -LiteralPath $envFile -PathType Leaf) {
    Get-Content -LiteralPath $envFile | ForEach-Object {
        $line = $_.Trim()
        if ($line -and -not $line.StartsWith("#") -and $line -match "^(HASHI_WORKBENCH_(?:LIVE_VOICE|DESKTOP(?:_EXTERNAL)?|CALL(?:_CONNECTIONS)?|FFMPEG_PATH|OBSERVABILITY_DIR))=(.*)$") {
            $k = $matches[1].Trim()
            $v = $matches[2].Trim()
            if ($k -eq "HASHI_WORKBENCH_FFMPEG_PATH" -and $v.Length -ge 2) {
                $featureQuote = [int][char]$v[0]
                if (($featureQuote -eq 34 -or $featureQuote -eq 39) -and [int][char]$v[$v.Length - 1] -eq $featureQuote) {
                    $v = $v.Substring(1, $v.Length - 2)
                }
            }
            [Environment]::SetEnvironmentVariable($k, $v, "Process")
        }
    }
}
$env:HASHI_WORKBENCH_DESKTOP = if ($null -ne $env:HASHI_WORKBENCH_DESKTOP -and $env:HASHI_WORKBENCH_DESKTOP -ne "") { $env:HASHI_WORKBENCH_DESKTOP } else { "1" }
$env:HASHI_WORKBENCH_DESKTOP_EXTERNAL = if ($null -ne $env:HASHI_WORKBENCH_DESKTOP_EXTERNAL -and $env:HASHI_WORKBENCH_DESKTOP_EXTERNAL -ne "") { $env:HASHI_WORKBENCH_DESKTOP_EXTERNAL } else { "1" }
$env:HASHI_WORKBENCH_CALL = if ($env:HASHI_WORKBENCH_CALL) { $env:HASHI_WORKBENCH_CALL } else { "1" }

function Append-BootstrapLog([string]$Message) {
    [IO.File]::AppendAllText(
        $bootstrapLog,
        "[$([DateTimeOffset]::UtcNow.ToString('o'))] $Message`r`n",
        (New-Object Text.UTF8Encoding($false))
    )
}

function Test-ProcessAlive([int]$ProcessId) {
    if ($ProcessId -le 0) { return $false }
    return [bool](Get-Process -Id $ProcessId -ErrorAction SilentlyContinue)
}

function Read-ReleaseGate {
    # Distinguishes every observable gate condition so the API, sidecar and
    # supervisor agree on the gate's meaning: absent (valid for a fresh
    # installation), ready, busy, recovery_required, unreadable (file exists
    # but cannot be parsed), malformed (parses but is not a valid gate
    # record), unsupported_schema. Only a well-formed ready gate is ever
    # treated as released; unreadable / malformed / unsupported gates can
    # never be treated as "no gate" and never authorise a start.
    if (-not (Test-Path -LiteralPath $releaseGateFile -PathType Leaf)) { return $null }
    try {
        $gate = Get-Content -Raw -LiteralPath $releaseGateFile | ConvertFrom-Json
        if ($null -eq $gate) { return [pscustomobject]@{ state = "malformed" } }
        if ($gate.schema_version -ne 1) {
            if ($null -eq $gate.schema_version) { return [pscustomobject]@{ state = "malformed" } }
            return [pscustomobject]@{ state = "unsupported_schema" }
        }
        if ([string]$gate.state -notin @("busy", "ready", "recovery_required")) {
            return [pscustomobject]@{ state = "malformed" }
        }
        $sidecarPid = 0
        try { $sidecarPid = [int]$gate.sidecar_pid } catch { $sidecarPid = 0 }
        return [pscustomobject]@{
            state              = [string]$gate.state
            from               = [string]$gate.from
            to                 = [string]$gate.to
            branch             = [string]$gate.branch
            generation         = [string]$gate.generation
            rollback           = [bool]$gate.rollback
            recovery_required  = [bool]$gate.recovery_required
            sidecar_pid        = $sidecarPid
            updated_at         = [string]$gate.updated_at
            note               = [string]$gate.note
        }
    } catch {
        # An unreadable gate must never be treated as "no gate".
        return [pscustomobject]@{ state = "unreadable" }
    }
}

function Write-ReleaseGate([string]$State, [string]$FromCommit, [string]$ToCommit, [string]$BranchName, [bool]$Rollback, [bool]$RecoveryRequired = $false, [string]$Note = "") {
    try {
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $releaseGateFile) | Out-Null
        $payload = [ordered]@{
            schema_version     = 1
            state              = $State
            from               = [string]$FromCommit
            to                 = [string]$ToCommit
            branch             = [string]$BranchName
            rollback           = $Rollback
            recovery_required  = $RecoveryRequired
            note               = [string]$Note
            sidecar_pid        = 0
            updated_at         = [DateTimeOffset]::UtcNow.ToString('o')
        } | ConvertTo-Json -Compress
        $tmp = "$releaseGateFile.supervisor.tmp"
        [IO.File]::WriteAllText($tmp, $payload, (New-Object Text.UTF8Encoding($false)))
        Move-Item -LiteralPath $tmp -Destination $releaseGateFile -Force
    } catch {
        Append-BootstrapLog "could not write release gate: $($_.Exception.Message)"
    }
}

function Write-SupervisorCapability {
    # Explicit capability handshake for the self-update sidecar. This file is
    # the RUNNING supervisor's own declaration: its process identity, the
    # release-gate protocol version it implements and the exact script it
    # loaded at startup. The sidecar must verify all of these against the
    # live process before it is ever allowed to kill the server; a legacy
    # supervisor (or any generic NSSM/PM2/PowerShell ancestor) writes no such
    # file and is refused with a one-time restart instruction.
    try {
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $supervisorCapabilityFile) | Out-Null
        $startedAtUtc = ""
        try {
            $selfProcess = Get-Process -Id $PID -ErrorAction SilentlyContinue
            if ($selfProcess) { $startedAtUtc = $selfProcess.StartTime.ToUniversalTime().ToString("o") }
        } catch { $startedAtUtc = "" }
        $scriptPath = [IO.Path]::GetFullPath($PSCommandPath)
        $scriptHash = ""
        try {
            $scriptHash = (Get-FileHash -LiteralPath $scriptPath -Algorithm SHA256).Hash.ToLowerInvariant()
        } catch { $scriptHash = "" }
        $payload = [ordered]@{
            schema_version   = 1
            protocol_version = $supervisorProtocolVersion
            pid              = [int]$PID
            started_at_utc   = $startedAtUtc
            port             = [int]$Port
            script_path      = $scriptPath
            script_sha256    = $scriptHash
            written_at_utc   = [DateTimeOffset]::UtcNow.ToString('o')
        } | ConvertTo-Json -Compress
        $tmp = "$supervisorCapabilityFile.supervisor.tmp"
        [IO.File]::WriteAllText($tmp, $payload, (New-Object Text.UTF8Encoding($false)))
        Move-Item -LiteralPath $tmp -Destination $supervisorCapabilityFile -Force
        Append-BootstrapLog "supervisor capability registered (protocol $supervisorProtocolVersion, pid $PID)"
    } catch {
        # Fail closed: without the capability file every self-update is
        # refused at the handshake, but the supervisor itself keeps running.
        Append-BootstrapLog "could not write supervisor capability: $($_.Exception.Message)"
    }
}

function Read-ParkedAssetsState {
    # Generation journal (schema v2) for the release assets parked in
    # dist.pre-update / node_modules.pre-update. Schema v2 distinguishes
    # INTENDED movements ('intended': written before any file movement) from
    # COMPLETED movements ('parked': written only after the move finished and
    # was verified), so a crash between a marker write and its file movement
    # can never be mistaken for proof that the movement completed. Legacy v1
    # records are never used for recovery decisions (fail closed).
    try {
        if (Test-Path -LiteralPath $parkedAssetsFile -PathType Leaf) {
            $state = Get-Content -Raw -LiteralPath $parkedAssetsFile | ConvertFrom-Json
            if ($state -and $state.schema_version -eq 2) { return $state }
        }
    } catch { }
    return $null
}

function Read-ParkedDistManifestCommit {
    # The parked dist carries its own build identity; this is the only
    # self-contained proof of what generation a dist.pre-update belongs to.
    $manifestPath = Join-Path $RepoRoot "dist.pre-update\workbench-build.json"
    try {
        if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
            $manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
            $commit = [string]$manifest.source_commit
            if ($commit -match "^[0-9a-f]{40}$") { return $commit.ToLowerInvariant() }
        }
    } catch { }
    return ""
}

function Read-AssetManifest([string]$DirPath) {
    # In-directory proof of origin, written by the sidecar BEFORE the move:
    # a parked directory can never exist without its own manifest, and the
    # manifest travels with the directory through renames. A journal entry
    # alone is never treated as proof of a completed movement.
    $manifestPath = Join-Path $DirPath ".wb-asset.json"
    try {
        if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
            $m = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
            if ($null -ne $m -and $m.schema_version -eq 1 -and [string]$m.state -eq "parked") { return $m }
        }
    } catch { }
    return $null
}

function Resolve-ParkedAsset([string]$AssetName, [string]$TargetCommit) {
    # Decides what the verified self-heal may do with one parked asset:
    #   restore     - a directory whose in-dir manifest proves THIS update
    #                 generation parked exactly the recovery target there;
    #   keep-live   - the movement never completed (the journal shows only
    #                 'intended' or nothing), so the live copy is the target
    #                 and the final coherence check judges it;
    #   fail-closed - nothing proves the asset and the live copy cannot be
    #                 the target; the journal alone is never proof.
    $target = [string]$TargetCommit
    if ($target -notmatch "^[0-9a-f]{40}$") { return @{ Action = "fail-closed"; Reason = "no verifiable recovery commit" } }
    $target = $target.ToLowerInvariant()
    $journal = Read-ParkedAssetsState
    $gen = ""
    if ($null -ne $journal) { $gen = [string]$journal.generation }
    if (-not $gen) {
        $gate = Read-ReleaseGate
        if ($null -ne $gate) { $gen = [string]$gate.generation }
    }
    $canonical = Join-Path $RepoRoot "$AssetName.pre-update"
    if (Test-Path -LiteralPath $canonical) {
        $m = Read-AssetManifest $canonical
        if ($null -ne $m -and [string]$m.generation -eq $gen -and [string]$m.commit -eq $target) {
            return @{ Action = "restore"; Dir = $canonical }
        }
    }
    $entry = $null
    if ($null -ne $journal) { $entry = $journal.$AssetName }
    if ($null -ne $entry -and [string]$entry.state -eq "parked") {
        # The journal records a completed park but no directory proves it. A
        # journal is never proof of a file movement: keep the live tree and
        # let the final coherence check arbitrate.
        return @{ Action = "keep-live"; Reason = "journal claims a completed park but no directory proves it" }
    }
    return @{ Action = "keep-live" }
}

function Test-SidecarAlive([int]$ProcessId, $Gate) {
    # Liveness of the sidecar that owns a busy gate. The genuine sidecar
    # writes the gate itself, so it started BEFORE the gate's last write. A
    # process whose start time is AFTER that write can only be an unrelated
    # process that reused the pid after the sidecar died.
    if ($ProcessId -le 0 -or $null -eq $Gate) { return $false }
    $process = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
    if (-not $process) { return $false }
    try { if ($process.HasExited) { return $false } } catch { return $false }
    # Normalise the gate write time to UTC; an unreadable timestamp can
    # never prove identity, so it fails closed.
    $gateTime = $null
    try {
        $gateTime = [DateTimeOffset]::Parse(
            [string]$Gate.updated_at,
            [Globalization.CultureInfo]::InvariantCulture,
            [Globalization.DateTimeStyles]::AssumeUniversal
        ).UtcDateTime
    } catch { return $false }
    $startTime = $null
    try { $startTime = $process.StartTime.ToUniversalTime() } catch { return $false }
    return ($startTime -le $gateTime)
}

function Test-ReleaseCoherence([string]$Commit) {
    # A gate may only be released for a version that is verifiably coherent:
    # git HEAD, the served build manifest and node_modules must all agree.
    if ($gitExe -and $Commit -match "^[0-9a-f]{40}$") {
        $LASTEXITCODE = 0
        $head = ""
        try {
            $head = [string](& $gitExe -c "safe.directory=$RepoRoot" -C $RepoRoot rev-parse HEAD 2>$null)
        } catch { $head = "" }
        $head = if ($head) { $head.Trim() } else { "" }
        if ($LASTEXITCODE -ne 0 -or $head.ToLowerInvariant() -ne $Commit.ToLowerInvariant()) {
            Append-BootstrapLog "release verification failed: HEAD does not match $($Commit.Substring(0, 12))"
            return $false
        }
    } elseif ($Commit -match "^[0-9a-f]{40}$") {
        Append-BootstrapLog "release verification failed: git is unavailable, the source cannot be verified"
        return $false
    }
    $manifestPath = Join-Path $uiDir "workbench-build.json"
    try {
        $manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
        $manifestCommit = [string]$manifest.source_commit
        if ($manifestCommit -notmatch "^[0-9a-f]{40}$" -or $manifestCommit.ToLowerInvariant() -ne $Commit.ToLowerInvariant()) {
            Append-BootstrapLog "release verification failed: served build identity does not match $($Commit.Substring(0, 12))"
            return $false
        }
    } catch {
        Append-BootstrapLog "release verification failed: dist build manifest is missing or unreadable"
        return $false
    }
    if (-not (Test-Path -LiteralPath (Join-Path $RepoRoot "node_modules") -PathType Container)) {
        Append-BootstrapLog "release verification failed: node_modules is not restored"
        return $false
    }
    # Parked-asset rule (generation-aware, manifest-proven): parked release
    # assets are only a coherence violation when their OWN asset manifest
    # proves they hold THIS release and were never consumed (an interrupted
    # restore). Assets retained by an older, completed update carry an older
    # manifest and are ignored. A legacy parked dist falls back to its build
    # identity; a parked node_modules without a manifest fails closed.
    $distPreviousPath = Join-Path $RepoRoot "dist.pre-update"
    if (Test-Path -LiteralPath $distPreviousPath) {
        $distManifest = Read-AssetManifest $distPreviousPath
        if ($null -ne $distManifest) {
            if ([string]$distManifest.commit -eq $Commit.ToLowerInvariant()) {
                Append-BootstrapLog "release verification failed: the previous dist is still parked (restore incomplete)"
                return $false
            }
        } else {
            $legacyDist = Read-ParkedDistManifestCommit
            if ($legacyDist -eq $Commit.ToLowerInvariant()) {
                Append-BootstrapLog "release verification failed: the previous dist is still parked (restore incomplete)"
                return $false
            }
        }
    }
    $modulesPreviousPath = Join-Path $RepoRoot "node_modules.pre-update"
    if (Test-Path -LiteralPath $modulesPreviousPath) {
        $modulesManifest = Read-AssetManifest $modulesPreviousPath
        if ($null -eq $modulesManifest) {
            Append-BootstrapLog "release verification failed: parked node_modules have no asset manifest; their origin cannot be verified"
            return $false
        }
        if ([string]$modulesManifest.commit -eq $Commit.ToLowerInvariant()) {
            Append-BootstrapLog "release verification failed: the previous node_modules are still parked (restore incomplete)"
            return $false
        }
    }
    return $true
}

function Read-RollbackManifestFrom {
    # When the gate itself is unreadable, the sidecar's rollback manifest is
    # the only trustworthy record of the pre-update commit.
    $manifestPath = Join-Path $stateDir "self-update\rollback.json"
    try {
        if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
            $manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
            $from = [string]$manifest.from
            if ($from -match "^[0-9a-f]{40}$") { return $from.ToLowerInvariant() }
        }
    } catch { }
    return ""
}

function Restore-ReleaseAssets([string]$FromCommit, [string]$BranchName = "") {
    # Verified self-heal for an abandoned busy gate. The previous release is
    # restored AND verified; a best-effort attempt is never enough to release
    # the gate. Run with SilentlyContinue so informational native stderr can
    # never escalate into a terminating error that kills the supervisor.
    $previousErrorActionPreference = $ErrorActionPreference
    $ErrorActionPreference = "SilentlyContinue"
    try {
        if ($gitExe -and $FromCommit -match "^[0-9a-f]{40}$") {
            $LASTEXITCODE = 0
            & $gitExe -c "safe.directory=$RepoRoot" -C $RepoRoot checkout --detach $FromCommit *> $null
            if ($LASTEXITCODE -ne 0) {
                Append-BootstrapLog "self-heal failed: could not check out $($FromCommit.Substring(0, 12))"
                return $false
            }
            Append-BootstrapLog "self-heal: source checked out to $($FromCommit.Substring(0, 12))"
            # Branch identity after recovery. Re-attach when the branch tip
            # already equals the recovered commit (a pure ref move with no
            # file changes), OR when the branch tip moved past the recovered
            # commit during the interrupted cutover but is fully published
            # (reachable from a remote tracking ref) - then resetting it back
            # loses nothing. Unpublished commits are NEVER reset: the
            # supervisor leaves a detached HEAD instead (never losing work,
            # never mixing files).
            if ($BranchName -and $gitExe) {
                $branchTip = ""
                $LASTEXITCODE = 0
                $branchTip = [string](& $gitExe -c "safe.directory=$RepoRoot" -C $RepoRoot rev-parse --verify "$BranchName" 2>$null)
                if ($branchTip) { $branchTip = $branchTip.Trim() }
                $canResetBranch = $false
                if ($LASTEXITCODE -eq 0 -and $branchTip -and $branchTip.ToLowerInvariant() -eq $FromCommit.ToLowerInvariant()) {
                    $canResetBranch = $true
                } elseif ($LASTEXITCODE -eq 0 -and $branchTip) {
                    $remotes = @()
                    try { $remotes = @(& $gitExe -c "safe.directory=$RepoRoot" -C $RepoRoot remote 2>$null) } catch { $remotes = @() }
                    foreach ($remoteName in $remotes) {
                        if (-not $remoteName) { continue }
                        $LASTEXITCODE = 0
                        & $gitExe -c "safe.directory=$RepoRoot" -C $RepoRoot merge-base --is-ancestor $BranchName "refs/remotes/$remoteName/$BranchName" *> $null
                        if ($LASTEXITCODE -eq 0) { $canResetBranch = $true; break }
                    }
                }
                if ($canResetBranch) {
                    $LASTEXITCODE = 0
                    & $gitExe -c "safe.directory=$RepoRoot" -C $RepoRoot checkout -B "$BranchName" $FromCommit *> $null
                    if ($LASTEXITCODE -eq 0) {
                        Append-BootstrapLog "self-heal: HEAD re-attached to branch $BranchName at the recovered commit"
                    }
                } else {
                    Append-BootstrapLog "self-heal: branch $BranchName carries unpublished commits; leaving HEAD detached at the recovered commit"
                }
            }
        } elseif ($FromCommit -match "^[0-9a-f]{40}$") {
            Append-BootstrapLog "self-heal failed: git is unavailable, the source cannot be restored"
            return $false
        }
        $distPrevious = Join-Path $RepoRoot "dist.pre-update"
        $distResolution = Resolve-ParkedAsset "dist" $FromCommit
        if ($distResolution.Action -eq "restore") {
            # Restore the verified park only when the live dist does not
            # already carry the target identity (a crash right after a
            # completed restore rename must not re-swap anything).
            $liveManifestCommit = ""
            try {
                $liveManifest = Get-Content -Raw -LiteralPath (Join-Path $uiDir "workbench-build.json") | ConvertFrom-Json
                $liveManifestCommit = [string]$liveManifest.source_commit
            } catch { $liveManifestCommit = "" }
            if (-not ($liveManifestCommit -and $liveManifestCommit.ToLowerInvariant() -eq $FromCommit.ToLowerInvariant())) {
                $failedDistName = "dist.failed-heal-$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())"
                if (Test-Path -LiteralPath $uiDir) {
                    Rename-Item -LiteralPath $uiDir -NewName $failedDistName -Force -ErrorAction SilentlyContinue
                    if (Test-Path -LiteralPath $uiDir) {
                        Append-BootstrapLog "self-heal failed: could not move the current dist aside"
                        return $false
                    }
                }
                Rename-Item -LiteralPath $distResolution.Dir -NewName "dist" -Force -ErrorAction SilentlyContinue
                if (-not (Test-Path -LiteralPath $uiDir) -or (Test-Path -LiteralPath $distResolution.Dir)) {
                    Append-BootstrapLog "self-heal failed: could not restore the previous dist"
                    return $false
                }
                $assetManifestInLive = Join-Path $uiDir ".wb-asset.json"
                if (Test-Path -LiteralPath $assetManifestInLive) {
                    Remove-Item -LiteralPath $assetManifestInLive -Force -ErrorAction SilentlyContinue
                }
                Append-BootstrapLog "self-heal: previous dist restored from a verified parked copy"
            } else {
                Append-BootstrapLog "self-heal: the live dist already carries the recovery target; keeping it"
            }
        } elseif ($distResolution.Action -eq "fail-closed") {
            Append-BootstrapLog "self-heal failed: $($distResolution.Reason)"
            return $false
        } else {
            # The movement never completed for this asset: the live dist must
            # simply still be the target; the coherence check judges it.
            if (-not (Test-Path -LiteralPath $uiDir)) {
                Append-BootstrapLog "self-heal failed: the live dist is missing and no verified parked copy exists"
                return $false
            }
            Append-BootstrapLog "self-heal: no verified parked dist for the recovery target; keeping the live dist"
        }
        $modulesPrevious = Join-Path $RepoRoot "node_modules.pre-update"
        $modulesResolution = Resolve-ParkedAsset "node_modules" $FromCommit
        if ($modulesResolution.Action -eq "restore") {
            # node_modules carry no build identity of their own: the in-dir
            # asset manifest (generation + commit + recorded package-lock
            # hash) is the only accepted proof. Without it the self-heal
            # fails closed and keeps every asset for manual repair.
            $failedModulesName = "node_modules.failed-heal-$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())"
            $modulesLive = Join-Path $RepoRoot "node_modules"
            if (Test-Path -LiteralPath $modulesLive) {
                Rename-Item -LiteralPath $modulesLive -NewName $failedModulesName -Force -ErrorAction SilentlyContinue
                if (Test-Path -LiteralPath $modulesLive) {
                    Append-BootstrapLog "self-heal failed: could not move the current node_modules aside"
                    return $false
                }
            }
            Rename-Item -LiteralPath $modulesResolution.Dir -NewName "node_modules" -Force -ErrorAction SilentlyContinue
            if (-not (Test-Path -LiteralPath $modulesLive) -or (Test-Path -LiteralPath $modulesResolution.Dir)) {
                Append-BootstrapLog "self-heal failed: could not restore the previous node_modules"
                return $false
            }
            $assetManifestInLive = Join-Path $modulesLive ".wb-asset.json"
            if (Test-Path -LiteralPath $assetManifestInLive) {
                Remove-Item -LiteralPath $assetManifestInLive -Force -ErrorAction SilentlyContinue
            }
            Append-BootstrapLog "self-heal: previous node_modules restored from a verified parked copy"
        } elseif ($modulesResolution.Action -eq "fail-closed") {
            Append-BootstrapLog "self-heal failed: $($modulesResolution.Reason)"
            return $false
        } else {
            # The movement never completed for this asset: the live modules
            # must simply still be the target; the coherence check judges it.
            $modulesLive = Join-Path $RepoRoot "node_modules"
            if (-not (Test-Path -LiteralPath $modulesLive)) {
                Append-BootstrapLog "self-heal failed: the live node_modules are missing and no verified parked copy exists"
                return $false
            }
            Append-BootstrapLog "self-heal: no verified parked node_modules for the recovery target; keeping the live node_modules"
        }
        if (-not (Test-ReleaseCoherence $FromCommit)) {
            Append-BootstrapLog "self-heal FAILED verification; assets preserved for manual repair"
            return $false
        }
        Append-BootstrapLog "self-heal verified: the previous release is coherent"
        return $true
    } finally {
        $ErrorActionPreference = $previousErrorActionPreference
    }
}

function Wait-ReleaseGate {
    $gate = Read-ReleaseGate
    if (-not $gate) { return }
    if ($gate.state -eq "ready") { return }
    # busy, recovery_required, unreadable, malformed or unsupported_schema:
    # the supervisor NEVER starts a server while an unreleased gate is
    # present. Only a gate explicitly released for a verified coherent
    # version allows a start.
    if ($gate.state -in @("unreadable", "malformed", "unsupported_schema")) {
        Append-BootstrapLog "release gate '$($gate.state)': no server start; the gate can never be treated as released. Inspect $releaseGateFile and the rollback manifest; automatic verified self-heal will attempt the recorded recovery target."
    }
    Append-BootstrapLog "release gate '$($gate.state)' present; no server will start until the gate is released with a verified version"
    $abandonedSince = $null
    $lastHealAttempt = $null
    $recoveryHintShown = $false
    while ($true) {
        Start-Sleep -Seconds 1
        $gate = Read-ReleaseGate
        if (-not $gate) {
            Append-BootstrapLog "release gate removed; proceeding with server start"
            return
        }
        if ($gate.state -eq "ready") {
            Append-BootstrapLog "release gate released; proceeding with server start"
            return
        }
        $sidecarPid = 0
        try { $sidecarPid = [int]$gate.sidecar_pid } catch { $sidecarPid = 0 }
        # A live sidecar is never force-recovered, no matter how long the
        # cutover takes. Only a genuinely dead (or never recorded) sidecar
        # starts the abandoned-gate grace period.
        if ($sidecarPid -gt 0 -and (Test-SidecarAlive $sidecarPid $gate)) {
            $abandonedSince = $null
            continue
        }
        if ($null -eq $abandonedSince) {
            $abandonedSince = [DateTimeOffset]::UtcNow
            Append-BootstrapLog "release gate '$($gate.state)' has no verified live sidecar; starting abandoned-gate grace period"
        }
        $graceElapsed = ([DateTimeOffset]::UtcNow - $abandonedSince).TotalSeconds -ge $gateGraceSeconds
        $healCooldown = ($null -eq $lastHealAttempt) -or (([DateTimeOffset]::UtcNow - $lastHealAttempt).TotalSeconds -ge $gateGraceSeconds)
        if (-not ($graceElapsed -and $healCooldown)) { continue }
        $lastHealAttempt = [DateTimeOffset]::UtcNow
        $targetCommit = ""
        if ([string]$gate.from -match "^[0-9a-f]{40}$") { $targetCommit = ([string]$gate.from).ToLowerInvariant() }
        if (-not $targetCommit) { $targetCommit = Read-RollbackManifestFrom }
        if (-not $targetCommit) {
            Append-BootstrapLog "release gate unreleased and no coherent version is known; manual recovery required - the server will not start"
            continue
        }
        Append-BootstrapLog "attempting verified self-heal to $($targetCommit.Substring(0, 12))"
        if (Restore-ReleaseAssets $targetCommit ([string]$gate.branch)) {
            Write-ReleaseGate "ready" $targetCommit $targetCommit ([string]$gate.branch) $true $false "supervisor self-heal verified"
            Append-BootstrapLog "self-heal verified; release gate released for $($targetCommit.Substring(0, 12))"
            return
        }
        Write-ReleaseGate "recovery_required" $targetCommit $targetCommit ([string]$gate.branch) $true $true "supervisor self-heal verification failed; assets preserved for manual repair"
        if (!$recoveryHintShown) {
            Append-BootstrapLog "Local recovery preview: run node scripts/recover_workbench_windows.mjs from the Workbench checkout."
            $recoveryHintShown = $true
        }
        Append-BootstrapLog "self-heal verification FAILED; release gate locked as recovery_required"
    }
}

function Get-SourceIdentity {
    $commit = "unversioned"
    $branch = "detached"
    if ($gitCommand) {
        $candidateCommit = [string](& $gitExe -c "safe.directory=$RepoRoot" -C $RepoRoot rev-parse HEAD 2>$null)
        $candidateCommit = if ($candidateCommit) { $candidateCommit.Trim() } else { "" }
        if ($LASTEXITCODE -eq 0 -and $candidateCommit -match "^[0-9a-f]{40}$") {
            $commit = $candidateCommit
        }
        $candidateBranch = [string](& $gitExe -c "safe.directory=$RepoRoot" -C $RepoRoot branch --show-current 2>$null)
        $candidateBranch = if ($candidateBranch) { $candidateBranch.Trim() } else { "" }
        if ($LASTEXITCODE -eq 0 -and $candidateBranch) {
            $branch = $candidateBranch
        }
    }
    if ($commit -eq "unversioned") {
        $gate = Read-ReleaseGate
        if ($gate -and $gate.state -eq "ready" -and [string]$gate.to -match "^[0-9a-f]{40}$") {
            $commit = [string]$gate.to
            $branch = if ([string]$gate.branch) { [string]$gate.branch } else { "detached" }
        }
    }
    return @{ Commit = $commit; Branch = $branch }
}

# Publish this supervisor's release-gate capability once at startup. The
# self-update sidecar refuses to kill the server unless it can verify this
# declaration against the live process; a legacy supervisor (no declaration)
# leaves the old server online and asks for a one-time service restart.
Write-SupervisorCapability

# Direct -File launches need the pinned runtime on PATH for npm child scripts.
# Keep the change local to this supervisor and its children.
$env:PATH = (Split-Path -Parent $NodeExe) + [IO.Path]::PathSeparator + $env:PATH

while ($true) {
    # Never start a server while the sidecar is swapping the release in place.
    Wait-ReleaseGate

    # Refresh the source identity for every actual server start, so the
    # runtime identity always reflects the release being started (a new
    # commit may have been checked out by the cutover just released above).
    $identity = Get-SourceIdentity
    $env:HASHI_WORKBENCH_SOURCE_COMMIT = $identity.Commit
    $env:HASHI_WORKBENCH_SOURCE_BRANCH = $identity.Branch

    $runId = (
        "windows-service-$([DateTimeOffset]::UtcNow.ToString('yyyyMMddTHHmmssZ'))-" +
        "$PID-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
    )
    $env:HASHI_WORKBENCH_RUN_ID = $runId
    Append-BootstrapLog "starting $runId (source commit $($identity.Commit.Substring(0, [Math]::Min(12, $identity.Commit.Length))))"

    $process = Start-Process -FilePath $NodeExe `
        -ArgumentList @($serverEntry) `
        -WorkingDirectory $RepoRoot `
        -RedirectStandardOutput $stdoutLog `
        -RedirectStandardError $stderrLog `
        -WindowStyle Hidden `
        -PassThru

    [IO.File]::WriteAllText(
        $pidFile,
        "$($process.Id)`r`n",
        (New-Object Text.UTF8Encoding($false))
    )

    try {
        $process.WaitForExit()
        $exitCode = $process.ExitCode
    } finally {
        Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
    }

    Append-BootstrapLog "server exited with code $exitCode; restarting in $RestartDelaySeconds seconds"
    Start-Sleep -Seconds $RestartDelaySeconds
}
