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

// Match the IPv4 endpoint the sidecar actually connects to. A remote endpoint,
// substring, different adapter or conflicting wildcard owner cannot prove it.
export function windowsListenerVerdict(output, port, pid) {
  const owners = new Set();
  let readable = false;
  for (const line of output.split(/\r?\n/u)) {
    const [protocol, local, remote, state, owner, extra] = line.trim().split(/\s+/u);
    if (protocol !== 'TCP' || extra || !/^\d+$/u.test(owner)) continue;
    readable = true;
    if (local !== '127.0.0.1:' + port && local !== '0.0.0.0:' + port) continue;
    if (remote !== '0.0.0.0:0') continue;
    if (state !== 'LISTENING') return { ok: false, reason: 'unrecognized listener state on port ' + port };
    owners.add(Number(owner));
  }
  if (!readable) return { ok: false, reason: 'unreadable netstat TCP table' };
  if (!owners.size) return { ok: false, reason: 'no IPv4 loopback listener on port ' + port };
  if (owners.size !== 1 || !owners.has(pid)) {
    return { ok: false, reason: 'listener owner mismatch on port ' + port + ', expected pid ' + pid };
  }
  return { ok: true };
}
