<#
.SYNOPSIS
Logon-startup template for the built HASHI Workbench server (PowerShell 5.1+).

.DESCRIPTION
Starts the already-built server with plain node: no --watch, no Vite dev server,
no concurrently. Before starting it removes a listener that a previous run of
THIS checkout left on the port, and it only reports success once both the
loopback API and the built client answer.

Use this script for a user-level logon entry. Managed and service deployments
keep using scripts/start_workbench_v2_windows_service.ps1, which adds the
release gate and the finite-delay restart loop.

.PARAMETER RepoRoot
Repository checkout that owns the build. Defaults to this script's parent.

.PARAMETER Port
Loopback port for the built server (the server reads PORT). Default 3001.

.PARAMETER HealthTimeoutSeconds
How long to wait for the loopback API and the built client. Default 120.

.PARAMETER KeepStaleListener
Skip the stale-listener step. A foreign process on the port is never killed.

.EXAMPLE
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start_workbench_v2_windows_login.ps1

.NOTES
Windows PowerShell 5.1 turns a native program's stderr into a terminating error
when the caller merges streams (2>&1). This template never merges them: the
child's stdout and stderr are redirected to files under logs\.
#>
[CmdletBinding()]
param(
    [string]$RepoRoot = '',
    [int]$Port = 3001,
    [int]$HealthTimeoutSeconds = 120,
    [string]$InspectListenersJson = '',
    [switch]$KeepStaleListener
)

$ErrorActionPreference = 'Stop'

function Write-Step {
    param([string]$Message)
    Write-Host ("[workbench-login] " + $Message)
}

# $PSScriptRoot is empty while a parameter default is evaluated under
# `powershell -File`, so the checkout is resolved here, after the parameter
# block and before anything joins a path onto it.
if (-not $RepoRoot) {
    # This script lives in <checkout>\scripts, so the checkout is TWO levels up.
    # Resolving only the script's own directory pointed the default run at
    # scripts\server\observed_index.js and the template exited immediately.
    $RepoRoot = Split-Path -Parent (Split-Path -Parent $PSCommandPath)
}
$RepoRoot = (Resolve-Path -LiteralPath $RepoRoot).Path

# --- listener ownership -----------------------------------------------------
# A listener belongs to THIS checkout only when the script it actually runs is
# the server entry of this checkout. Two weaker readings are not enough:
#   * the repository root as a substring also matches a sibling checkout
#     (for example ...\checkout-archive);
#   * our entry path appearing anywhere in the argument list also matches another
#     program that merely passes it as an ordinary argument.
# So the entry is parsed out of the command line (the script node was given, not
# any later occurrence of the path) and compared as a full path. One process may
# hold several listener records (IPv4 and IPv6): it is stopped once, and a second
# record without a readable command line is not reclassified as a foreign
# process.
function Get-ListenerRecords {
    param([int]$ListenPort)
    $records = @()
    foreach ($listener in @(Get-NetTCPConnection -LocalPort $ListenPort -State Listen -ErrorAction SilentlyContinue)) {
        $ownerPid = 0
        if (-not [int]::TryParse([string]$listener.OwningProcess, [ref]$ownerPid)) { continue }
        if ($ownerPid -le 0) { continue }
        $owner = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $ownerPid) -ErrorAction SilentlyContinue
        $records += [pscustomobject]@{
            ProcessId   = $ownerPid
            CommandLine = if ($owner) { [string]$owner.CommandLine } else { '' }
        }
    }
    return $records
}

# Node flags that take a value, so the following token is that value and never
# the script the process runs.
$script:NodeValueFlags = @('-r', '--require', '--import', '--loader',
    '--experimental-loader', '--env-file', '--inspect-port', '--title')

function Split-CommandLine {
    param([string]$Line)
    $tokens = New-Object 'System.Collections.Generic.List[string]'
    $builder = New-Object System.Text.StringBuilder
    $quoted = $false
    $started = $false
    foreach ($character in $Line.ToCharArray()) {
        if ($character -eq '"') { $quoted = -not $quoted; $started = $true; continue }
        if (-not $quoted -and [char]::IsWhiteSpace($character)) {
            if ($started) {
                [void]$tokens.Add($builder.ToString())
                [void]$builder.Clear()
                $started = $false
            }
            continue
        }
        [void]$builder.Append($character)
        $started = $true
    }
    if ($started) { [void]$tokens.Add($builder.ToString()) }
    return $tokens.ToArray()
}

function Get-ProcessEntry {
    param([string]$CommandLine)
    $tokens = @(Split-CommandLine -Line $CommandLine)
    for ($index = 0; $index -lt $tokens.Count; $index++) {
        $token = ([string]$tokens[$index]).Trim()
        if ($token -eq '') { continue }
        if ($index -eq 0) {
            # The executable itself: only a node host means the entry is an argument.
            if ($token -match '(?i)(^|[\\/])node(\.exe)?$') { continue }
            return $token
        }
        # Positive proof only: this launcher starts the direct form, where the
        # program is the first token that is not a switch carrying its value
        # (`--env-file=.env`, or `--env-file .env`). Any other switch means the
        # program is not named on this command line - `-e`/`-p`/`--eval`/
        # `--print` take code, `--run` takes a package script, the bare `-` reads
        # the program from standard input - so the process cannot be proven to be
        # this checkout's. Enumerating those modes one at a time kept missing the
        # next one: a stdin program that merely received our path as data was
        # claimed and stopped.
        if ($token.StartsWith('-')) {
            if ($script:NodeValueFlags -contains $token) { $index++; continue }
            # Only a switch that carries a value may be spelled `--flag=value`;
            # `--run=start` is a mode, not a value, so it stays unprovable.
            if ($token.Contains('=') -and
                $script:NodeValueFlags -contains $token.Split('=')[0]) { continue }
            return ''
        }
        return $token
    }
    return ''
}

function Test-OwnedEntry {
    param([string]$Entry, [string]$Expected)
    if (-not $Entry) { return $false }
    # Only a fully qualified entry resolves without the listener's own working
    # directory. Path.IsPathRooted also accepts Windows drive-relative forms
    # (`D:checkout\server\observed_index.js`), which Node resolves against its
    # own per-drive directory - so a sibling checkout reached that way would be
    # claimed and stopped.
    if ($Entry -notmatch '^(?:[A-Za-z]:[\\/]|\\\\|/)') { return $false }
    try { $actual = [System.IO.Path]::GetFullPath($Entry) } catch { return $false }
    return [string]::Equals($actual.Replace('/', '\'), $Expected, [System.StringComparison]::OrdinalIgnoreCase)
}

function Select-OwnedListeners {
    param([object[]]$Records, [string]$EntryPath)
    $expected = ([System.IO.Path]::GetFullPath($EntryPath)).Replace('/', '\')
    $owned = New-Object 'System.Collections.Generic.HashSet[int]'
    $foreign = @()
    $foreignSeen = New-Object 'System.Collections.Generic.HashSet[int]'
    foreach ($record in @($Records)) {
        if ($null -eq $record) { continue }
        $ownerPid = [int]$record.ProcessId
        $line = ([string]$record.CommandLine).Replace('/', '\')
        $entry = if ($line -ne '') { Get-ProcessEntry -CommandLine $line } else { '' }
        if (Test-OwnedEntry -Entry $entry -Expected $expected) {
            [void]$owned.Add($ownerPid)
        } elseif ($foreignSeen.Add($ownerPid)) {
            $foreign += [pscustomobject]@{
                ProcessId   = $ownerPid
                CommandLine = if ($line -ne '') { $line } else { '<command line unavailable>' }
            }
        }
    }
    $foreign = @($foreign | Where-Object { -not $owned.Contains([int]$_.ProcessId) })
    return [pscustomobject]@{ ToStop = @($owned); Foreign = $foreign }
}

# Self-check entry for the fixture test: decide against fixture records instead
# of the live port. Exits before any checkout path is resolved.
if ($InspectListenersJson) {
    $fixture = Get-Content -LiteralPath $InspectListenersJson -Raw | ConvertFrom-Json
    $plan = Select-OwnedListeners -Records @($fixture.records) -EntryPath ([string]$fixture.entry)
    $report = [pscustomobject]@{
        toStop  = @($plan.ToStop)
        foreign = @($plan.Foreign | ForEach-Object { $_.ProcessId })
    }
    Write-Output ($report | ConvertTo-Json -Compress -Depth 4)
    exit 0
}

$serverEntry = Join-Path $RepoRoot 'server\observed_index.js'
$distIndex = Join-Path $RepoRoot 'dist\index.html'
$logDir = Join-Path $RepoRoot 'logs'

if (-not (Test-Path -LiteralPath $serverEntry -PathType Leaf)) {
    throw ("Server entry not found: " + $serverEntry)
}
if (-not (Test-Path -LiteralPath $distIndex -PathType Leaf)) {
    throw ("Build missing: " + $distIndex + ". Run: npm run build")
}

# --- 1) remove a listener THIS checkout left on the port -------------------
if (-not $KeepStaleListener) {
    $plan = Select-OwnedListeners -Records @(Get-ListenerRecords -ListenPort $Port) -EntryPath $serverEntry
    if (@($plan.Foreign).Count -gt 0) {
        $detail = (@($plan.Foreign) | ForEach-Object { 'PID ' + $_.ProcessId + ' (' + $_.CommandLine + ')' }) -join '; '
        throw ('Port ' + $Port + ' is held by ' + $detail + ', which does not run ' + $serverEntry + '. Stop it yourself or pass -KeepStaleListener with a different -Port.')
    }
    foreach ($ownerPid in @($plan.ToStop)) {
        # Re-verify against a fresh scan immediately before the kill: a PID can
        # exit and be reused between the first scan and this loop, and killing an
        # unverified number is the mistake this step must not repeat.
        $confirm = Select-OwnedListeners -Records @(Get-ListenerRecords -ListenPort $Port) -EntryPath $serverEntry
        if (@($confirm.ToStop) -notcontains $ownerPid) {
            Write-Step ('pid ' + $ownerPid + ' no longer runs this checkout; leaving it alone')
            continue
        }
        Write-Step ('stopping a previous run of this checkout: pid ' + $ownerPid)
        Stop-Process -Id $ownerPid -Force -ErrorAction SilentlyContinue
    }
    if (@($plan.ToStop).Count -gt 0) {
        # Re-check ownership instead of assuming the kill landed: a listener that
        # survives would otherwise surface only as a confusing health timeout.
        $deadline = (Get-Date).AddSeconds(20)
        while ((Get-Date) -lt $deadline -and @(Get-ListenerRecords -ListenPort $Port).Count -gt 0) {
            Start-Sleep -Milliseconds 200
        }
        $remaining = @(Get-ListenerRecords -ListenPort $Port)
        if ($remaining.Count -gt 0) {
            $detail = ($remaining | ForEach-Object { 'PID ' + $_.ProcessId + ' (' + $_.CommandLine + ')' }) -join '; '
            throw ('Port ' + $Port + ' is still held after stopping this checkout''s listener: ' + $detail)
        }
    }
}

# --- 2) start the built server (no --watch) ------------------------------
$nodeExe = (Get-Command node -ErrorAction Stop).Source
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$stdoutLog = Join-Path $logDir ('workbench-login-' + $stamp + '.out.log')
$stderrLog = Join-Path $logDir ('workbench-login-' + $stamp + '.err.log')

$nodeArgs = @()
if (Test-Path -LiteralPath (Join-Path $RepoRoot '.env') -PathType Leaf) {
    $nodeArgs += '--env-file=.env'
}
$nodeArgs += $serverEntry
$argLine = ($nodeArgs | ForEach-Object {
    if ($_ -match '\s') { '"' + $_ + '"' } else { $_ }
}) -join ' '

$env:PORT = [string]$Port

Write-Step ("starting node " + $argLine + " in " + $RepoRoot)
$child = Start-Process -FilePath $nodeExe -ArgumentList $argLine -WorkingDirectory $RepoRoot `
    -RedirectStandardOutput $stdoutLog -RedirectStandardError $stderrLog `
    -WindowStyle Hidden -PassThru

# --- 3) wait until API and client are both healthy -----------------------
$apiUri = 'http://127.0.0.1:' + $Port + '/api/hashi/connections'
$clientUri = 'http://127.0.0.1:' + $Port + '/'
$deadline = (Get-Date).AddSeconds($HealthTimeoutSeconds)
$apiReady = $false
$clientReady = $false

while ((Get-Date) -lt $deadline) {
    if ($child.HasExited) {
        Write-Step ("server exited early with code " + $child.ExitCode)
        if (Test-Path -LiteralPath $stderrLog) {
            Get-Content -LiteralPath $stderrLog -Tail 40 | ForEach-Object { Write-Host ("[stderr] " + $_) }
        }
        throw ("Server exited before becoming healthy. Logs: " + $stdoutLog + " / " + $stderrLog)
    }
    if (-not $apiReady) {
        try {
            $response = Invoke-WebRequest -UseBasicParsing -Uri $apiUri -TimeoutSec 5
            if ([int]$response.StatusCode -gt 0 -and [int]$response.StatusCode -lt 500) { $apiReady = $true }
        } catch { }
    }
    if ($apiReady -and -not $clientReady) {
        try {
            $page = Invoke-WebRequest -UseBasicParsing -Uri $clientUri -TimeoutSec 5
            if ([int]$page.StatusCode -eq 200 -and ([string]$page.Content).Contains('id="root"')) { $clientReady = $true }
        } catch { }
    }
    if ($apiReady -and $clientReady) { break }
    Start-Sleep -Milliseconds 750
}

if (-not ($apiReady -and $clientReady)) {
    throw ("Timed out after " + $HealthTimeoutSeconds + "s (api=" + $apiReady + ", client=" + $clientReady + "). The server is still running as PID " + $child.Id + "; logs: " + $stdoutLog + " / " + $stderrLog)
}

Write-Step ("healthy: pid " + $child.Id + " api http://127.0.0.1:" + $Port + "/api/hashi/connections client http://127.0.0.1:" + $Port + "/")
Write-Step ("logs: " + $stdoutLog + " / " + $stderrLog)