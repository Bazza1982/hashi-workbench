// Query the Windows listener table once for both self-update safety checks.
export function windowsNodeListenerQuery(...excludedPids) {
  return [
    '$ErrorActionPreference="SilentlyContinue";',
    `$excluded=@(${excludedPids.join(',')});`,
    '$owners=@(Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'" |',
    '  Where-Object {$_.ProcessId -notin $excluded} | ForEach-Object {[uint32]$_.ProcessId});',
    'if($owners.Count -eq 0){return};',
    'Get-NetTCPConnection -OwningProcess $owners -State Listen |',
    '  Where-Object {$_.LocalAddress -in @("127.0.0.1","0.0.0.0","::1","::")} |',
    '  Group-Object OwningProcess | ForEach-Object {',
    '    $listener=$_.Group[0];',
    '    ([PSCustomObject]@{pid=[int]$listener.OwningProcess;port=[int]$listener.LocalPort}) | ConvertTo-Json -Compress',
    '  }',
  ].join('');
}
