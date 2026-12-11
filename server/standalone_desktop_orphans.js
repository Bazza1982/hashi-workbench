import fs from 'node:fs';
import { execFile } from 'node:child_process';

// A `host.exe --agent` desktop host is owned by two processes: the supervisor that
// spawned it and the Workbench worker behind that supervisor. When either goes away
// without sending `shutdown`, the agent keeps blocking on its control pipe for as
// long as the console user stays signed in - a session-1 orphan left by an old build
// that a fresh Workbench start would otherwise never reclaim. Everything below only
// decides which agents are provably orphaned; an agent we cannot vouch for is left
// alone, because reclaiming a live desktop is far worse than leaving a zombie.
export const INSTALL_ROOT = 'HASHIWorkbenchStandalone';
// A process *named* host.exe that merely mentions the install root in its command line
// is not ours: the image on disk is what decides ownership.
export const INSTALL_PREFIX = 'c:\\programdata\\' + INSTALL_ROOT.toLowerCase() + '\\';

export function isOwnedImage(imagePath) {
  const image = String(imagePath || '').replace(/\//g, '\\').toLowerCase();
  return image.startsWith(INSTALL_PREFIX) && image.endsWith('\\host.exe');
}

export function parseAgentCommand(command) {
  if (typeof command !== 'string') return null;
  const match = command.match(/--agent\s+(?:"([^"]+)"|(\S+))/);
  if (!match) return null;
  return { arg: match[1] || match[2] };
}

// `Supervise()` hands the agent its owner as Base64(UTF-8 JSON) in the `--agent`
// argument, so that is the shape to read. A plain path is still accepted for older
// builds and for fixtures; anything that decodes to neither is "unknown", never
// "orphaned".
export function ownerFromAgentArg(arg, readFile = fs.readFileSync) {
  const text = configText(arg, readFile);
  if (!text) return null;
  try {
    const config = JSON.parse(text);
    return { supervisorPid: positive(config.supervisor_pid), workerPid: positive(config.worker_pid) };
  } catch { return null; }
}

function positive(value) {
  const pid = Number(value);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

function configText(arg, readFile) {
  if (!arg) return null;
  const decoded = fromBase64(arg);
  if (decoded) return decoded;
  try { return readFile(arg, 'utf8'); } catch { return null; }
}

function fromBase64(arg) {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(arg) || arg.length % 4 !== 0) return null;
  try {
    const text = Buffer.from(arg, 'base64').toString('utf8');
    return text.trim().startsWith('{') ? text : null;
  } catch { return null; }
}

export function desktopAgents(rows, readFile = fs.readFileSync) {
  const agents = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const command = typeof row?.command === 'string' ? row.command : '';
    const pid = Number(row?.pid);
    if (!command.includes(INSTALL_ROOT) || !command.includes('--agent')) continue;
    // The command line is data a process can write; the executable path is not.
    if (!isOwnedImage(row?.path ?? row?.executablePath)) continue;
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const parsed = parseAgentCommand(command);
    if (!parsed) continue;
    const owner = ownerFromAgentArg(parsed.arg, readFile);
    agents.push({ pid, startedAt: Number(row?.startedAt), supervisorPid: owner ? owner.supervisorPid : null,
      workerPid: owner ? owner.workerPid : null, ownerKnown: Boolean(owner) });
  }
  return agents;
}

// `starts` is keyed by supervisor pid and holds the start time of the process that
// currently owns that pid (null when it cannot be read). A pid missing from it means
// the supervisor is gone. A supervisor that started after the agent was recycled from
// a dead one, so such an agent is orphaned even though its recorded pid looks alive.
// Every branch that cannot prove the owner is gone answers "not stale".
export function isStaleAgent(agent, starts) {
  if (!agent || !agent.ownerKnown) return false;
  if (!Number.isFinite(agent.startedAt)) return false;
  const pid = agent.supervisorPid;
  if (!pid) return false;
  if (!starts || typeof starts.has !== 'function') return false;
  if (!starts.has(pid)) return true;
  const supervisorStartedAt = starts.get(pid);
  if (!Number.isFinite(supervisorStartedAt)) return false;
  return supervisorStartedAt > agent.startedAt;
}

export function selectStaleAgents(rows, { starts, readFile } = {}) {
  return desktopAgents(rows, readFile).filter(agent => isStaleAgent(agent, starts));
}

function powershell(script) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 20000 }, (error, stdout) => error ? reject(error) : resolve(stdout));
  });
}

export async function listDesktopAgents(run = powershell) {
  const output = String(await run([
    "$ErrorActionPreference='Stop'",
    "$rows=foreach($p in Get-CimInstance Win32_Process -Filter \"Name='host.exe'\"){",
    "  [pscustomobject]@{ pid=[int]$p.ProcessId; command=[string]$p.CommandLine;",
    "    path=[string]$p.ExecutablePath;",
    "    startedAt=[int64]([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() } }",
    "@($rows) | ConvertTo-Json -Compress -Depth 3",
  ].join('\n'))).trim();
  if (!output) return [];
  const parsed = JSON.parse(output);
  return Array.isArray(parsed) ? parsed : [parsed];
}

export async function supervisorStarts(pids, run = powershell) {
  const starts = new Map();
  const wanted = [...new Set((pids || []).filter(pid => Number.isInteger(pid) && pid > 0))];
  if (!wanted.length) return starts;
  const filter = wanted.map(pid => 'ProcessId=' + pid).join(' or ');
  const output = String(await run([
    "$ErrorActionPreference='Stop'",
    '$rows=foreach($p in Get-CimInstance Win32_Process -Filter "' + filter + '"){',
    "  [pscustomobject]@{ pid=[int]$p.ProcessId;",
    "    startedAt=[int64]([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() } }",
    "@($rows) | ConvertTo-Json -Compress -Depth 3",
  ].join('\n'))).trim();
  if (!output) return starts;
  const parsed = JSON.parse(output);
  for (const row of Array.isArray(parsed) ? parsed : [parsed]) starts.set(Number(row.pid), Number(row.startedAt));
  return starts;
}

// Cleanup must never keep the desktop from starting, so every failure is swallowed
// into the receipt instead of thrown.
// Killing by pid alone races a recycled pid: by the time the stop lands the original
// host may be gone and its number reused. The identity is therefore bound to an open
// process handle: the process object is opened once, its start time proves it is still
// the host the enumeration saw, and that very object is asked to kill itself. A recycled
// pid cannot be hit, because the handle refers to the process that was opened rather than
// to whatever the number points at a moment later.
export async function terminateOwnedAgent(agent, run = powershell) {
  const pid = Number(agent.pid);
  const started = Math.trunc(Number(agent.startedAt));
  if (!Number.isInteger(pid) || pid <= 0) return 'gone';
  // Identity and termination must share one held handle. The framework's kill call asks the
  // framework for a handle again, so a pid recycled between the check and the stop could
  // still be hit. The pid is opened once through kernel32 and that very handle is asked
  // for the creation time, compared with the recorded start, and used to terminate.
  // The comparison happens in the kernel's own 100ns ticks, so no division can round a
  // recycled pid onto the recorded one; the only slack is sub-millisecond truncation.
  const creation = (BigInt(started) + 11644473600000n) * 10000n;
  const interop = [
    '[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError=true)] public static extern System.IntPtr OpenProcess(int access, bool inherit, int pid);',
    '[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError=true)] public static extern bool GetProcessTimes(System.IntPtr handle, out long creation, out long exit, out long kernel, out long user);',
    '[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError=true)] public static extern bool TerminateProcess(System.IntPtr handle, uint code);',
    '[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError=true)] public static extern bool GetExitCodeProcess(System.IntPtr handle, out uint code);',
    '[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError=true)] public static extern bool CloseHandle(System.IntPtr handle);',
  ].join(' ');
  const script = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -Namespace HashiHost -Name Native -MemberDefinition '" + interop + "'",
    '$h=[HashiHost.Native]::OpenProcess(4097,$false,' + pid + ')',
    'if($h -eq [System.IntPtr]::Zero){',
    '  $exists=$true',
    '  try { $null=[System.Diagnostics.Process]::GetProcessById(' + pid + ') } catch { $exists=$false }',
    '  if($exists){ "failed" } else { "gone" }',
    '} else {',
    '  try {',
    '    $c=[int64]0; $e=[int64]0; $k=[int64]0; $u=[int64]0',
    '    if(-not [HashiHost.Native]::GetProcessTimes($h,[ref]$c,[ref]$e,[ref]$k,[ref]$u)){ "failed" }',
    '    else {',
    '      if([Math]::Abs($c - ' + creation.toString() + ') -ge 10000){ "reused" }',
    '      elseif([HashiHost.Native]::TerminateProcess($h,1)){ "killed" }',
    '      else {',
    '        $x=[uint32]0',
    '        if([HashiHost.Native]::GetExitCodeProcess($h,[ref]$x) -and $x -ne 259){ "gone" } else { "failed" }',
    '      }',
    '    }',
    '  } finally { [void][HashiHost.Native]::CloseHandle($h) }',
    '}',
  ].join('\n');
  const output = String(await run(script)).trim();
  return output.split(/\r?\n/).map(line => line.trim()).filter(Boolean).pop() || 'unknown';
}

export async function reapOrphanDesktopAgents({ list = listDesktopAgents, startsFor = supervisorStarts,
  readFile, kill, platform = process.platform } = {}) {
  if (platform !== 'win32') return { inspected: 0, killed: [], failed: [], skipped: [] };
  const rows = await list();
  const agents = desktopAgents(rows, readFile);
  const starts = await startsFor(agents.map(agent => agent.supervisorPid).filter(Boolean));
  const stale = agents.filter(agent => isStaleAgent(agent, starts));
  // The stop call is given the whole agent so the default implementation can re-check
  // the recorded start time at the moment it terminates.
  const stop = kill || terminateOwnedAgent;
  const killed = [];
  const failed = [];
  const skipped = [];
  for (const agent of stale) {
    try {
      const state = await stop(agent);
      // Only an explicit kill is a kill: a failed or unrecognised receipt is a failure,
      // never a success, so the receipt cannot claim the host was stopped.
      if (state === 'killed') killed.push(agent.pid);
      else if (state === 'reused') skipped.push({ pid: agent.pid, reason: 'identity_changed' });
      else if (state === 'gone') skipped.push({ pid: agent.pid, reason: 'already_gone' });
      else failed.push({ pid: agent.pid, code: state || 'unknown' });
    } catch (error) { failed.push({ pid: agent.pid, code: (error && error.code) || 'unknown' }); }
  }
  return { inspected: agents.length, killed, failed, skipped };
}
