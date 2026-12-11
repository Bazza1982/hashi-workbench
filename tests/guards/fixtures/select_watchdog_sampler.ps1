<#
  Test-only helper. Selects the memory watchdog sampler that belongs to ONE test
  run, so a guard probe can kill it without touching anything else.

  The sampler is a long-lived PowerShell process spawned by
  scripts/run_node_tests.mjs with the watched root pid embedded as
  `$root = <pid>;`. Two things have to hold before a process counts as "that
  sampler", and the earlier probe got both wrong:

    * the pid assignment must match exactly - `$root = 2400;` must not be taken
      for `$root = 240;`, so the needle carries the trailing `;`;
    * the parent must be this run's launcher - a sampler started by a different
      run (or by the probe itself, whose command line also carries the needle)
      is not ours to kill.

  Output: one pid per line, in record order. Zero or several lines both mean
  "no unique sampler": the caller must fail safely instead of guessing.

  -ProcessesJson takes synthetic records ({ProcessId, ParentProcessId, Name,
  CommandLine}) instead of querying the live process table, so the selection
  rule itself can be tested against pid prefixes and foreign parents.
#>
param(
  [Parameter(Mandatory = $true)][int]$ParentPid,
  [Parameter(Mandatory = $true)][string]$Needle,
  [string]$ProcessesJson
)

$ErrorActionPreference = 'SilentlyContinue'

$procs = if ($ProcessesJson) {
  @($ProcessesJson | ConvertFrom-Json)
} else {
  @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine)
}

$hits = @($procs | Where-Object {
  $_.Name -eq 'powershell.exe' -and
  $_.ParentProcessId -eq $ParentPid -and
  $_.ProcessId -ne $PID -and
  $_.CommandLine -and
  (([string]$_.CommandLine).Contains($Needle))
})

$hits | ForEach-Object { [int]$_.ProcessId }
