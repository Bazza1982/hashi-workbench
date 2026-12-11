import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { INSTALL_ROOT, parseAgentCommand, ownerFromAgentArg, desktopAgents,
  isStaleAgent, selectStaleAgents, reapOrphanDesktopAgents,
  terminateOwnedAgent } from './standalone_desktop_orphans.js';
import os from 'node:os';
import { execFileSync, spawn } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const AGENT = 'C:\\ProgramData\\' + INSTALL_ROOT + '\\fb1213f1\\host.exe';
const configOf = pid => JSON.stringify({ supervisor_pid: pid, worker_pid: pid + 1 });
// The supervisor passes Base64(JSON) in `--agent`; that is the production shape.
const agentArg = pid => Buffer.from(configOf(pid), 'utf8').toString('base64');
const readConfig = map => file => {
  if (!(file in map)) throw new Error('ENOENT');
  return map[file];
};
const command = (arg, exe = AGENT) => '"' + exe + '" --agent "' + arg + '"';

test('an agent command yields the argument it was started with', () => {
  assert.deepEqual(parseAgentCommand(command('eyJhIjoxfQ==')), { arg: 'eyJhIjoxfQ==' });
  assert.deepEqual(parseAgentCommand('host.exe --agent C:\\b.json'), { arg: 'C:\\b.json' });
  assert.equal(parseAgentCommand('host.exe --supervise x'), null);
  assert.equal(parseAgentCommand(undefined), null);
});

test('the owner is read from the base64 argument the supervisor actually passes', () => {
  assert.deepEqual(ownerFromAgentArg(agentArg(41), readConfig({})), { supervisorPid: 41, workerPid: 42 });
});

test('a file path argument is still understood', () => {
  assert.deepEqual(ownerFromAgentArg('C:\\ok.json', readConfig({ 'C:\\ok.json': configOf(41) })),
    { supervisorPid: 41, workerPid: 42 });
});

test('an argument that decodes to nothing yields no owner at all', () => {
  assert.equal(ownerFromAgentArg('C:\\missing.json', readConfig({})), null);
  assert.equal(ownerFromAgentArg(Buffer.from('not json').toString('base64'), readConfig({})), null);
  assert.equal(ownerFromAgentArg(undefined, readConfig({})), null);
});

test('an agent whose supervisor still runs is never stale', () => {
  const rows = [{ pid: 900, path: AGENT, command: command(agentArg(41)), startedAt: 5000 }];
  const starts = new Map([[41, 4000]]);
  assert.deepEqual(selectStaleAgents(rows, { starts, readFile: readConfig({}) }), []);
});

test('a supervisor that is gone leaves its agent stale', () => {
  const rows = [{ pid: 900, path: AGENT, command: command(agentArg(41)), startedAt: 5000 }];
  assert.deepEqual(selectStaleAgents(rows, { starts: new Map(), readFile: readConfig({}) }).map(a => a.pid), [900]);
});

test('a recycled supervisor pid does not keep an orphan alive', () => {
  const rows = [{ pid: 900, path: AGENT, command: command(agentArg(41)), startedAt: 5000 }];
  const starts = new Map([[41, 9000]]);
  assert.deepEqual(selectStaleAgents(rows, { starts, readFile: readConfig({}) }).map(a => a.pid), [900]);
});

test('an unconfirmable owner is never reclaimed', () => {
  // 1. the argument decodes to nothing
  const unknown = [{ pid: 900, path: AGENT, command: command('C:\\missing.json'), startedAt: 5000 }];
  assert.deepEqual(selectStaleAgents(unknown, { starts: new Map(), readFile: readConfig({}) }), []);
  // 2. the agent's own start time was not readable
  const noStart = [{ pid: 900, path: AGENT, command: command(agentArg(41)) }];
  assert.deepEqual(selectStaleAgents(noStart, { starts: new Map(), readFile: readConfig({}) }), []);
  // 3. the supervisor pid is known to exist but its start time is not readable
  const rows = [{ pid: 900, path: AGENT, command: command(agentArg(41)), startedAt: 5000 }];
  assert.deepEqual(selectStaleAgents(rows, { starts: new Map([[41, null]]), readFile: readConfig({}) }), []);
  // 4. no start map at all
  assert.deepEqual(selectStaleAgents(rows, { starts: undefined, readFile: readConfig({}) }), []);
});

test('agents started outside the standalone root are ignored', () => {
  const rows = [
    { pid: 902, path: AGENT, command: '"C:\\other\\host.exe" --agent "eyJhIjoxfQ=="', startedAt: 5000 },
    { pid: 903, path: AGENT, command: '"C:\\ProgramData\\' + INSTALL_ROOT + '\\x\\host.exe" --supervise abc' },
    { pid: 0, path: AGENT, command: command(agentArg(41)), startedAt: 5000 },
  ];
  assert.deepEqual(desktopAgents(rows, readConfig({})), []);
});

test('the reaper kills only agents whose owner is provably gone', async () => {
  const rows = [
    { pid: 900, path: AGENT, command: command(agentArg(41)), startedAt: 5000 },
    { pid: 901, path: AGENT, command: command(agentArg(77)), startedAt: 5000 },
    { pid: 902, path: AGENT, command: command('C:\\unknown.json'), startedAt: 5000 },
  ];
  const stopped = [];
  const receipt = await reapOrphanDesktopAgents({
    platform: 'win32',
    list: async () => rows,
    startsFor: async () => new Map([[41, 4000]]),
    readFile: readConfig({}),
    kill: agent => { stopped.push(agent.pid); if (agent.pid === 901) throw Object.assign(new Error('denied'), { code: 'EPERM' }); },
  });
  assert.deepEqual(stopped, [901]);
  assert.deepEqual(receipt.inspected, 3);
  assert.deepEqual(receipt.killed, []);
  assert.deepEqual(receipt.failed, [{ pid: 901, code: 'EPERM' }]);
});

test('the agent host releases held input before it exits with a vanished owner', () => {
  const source = fs.readFileSync(path.join(here, '..', 'standalone_desktop', 'host.cs'), 'utf8');
  const watchdog = source.indexOf('using(var watchdog=new Timer');
  assert.ok(watchdog > 0, 'the agent must keep a watchdog');
  const exit = source.indexOf('Environment.Exit(0)', watchdog);
  const release = source.indexOf('ReleaseInput(native, leaving)', watchdog);
  assert.ok(release > 0 && release < exit, 'held keys and buttons must be released before the host exits');
});

test('a fresh supervisor reaps before it spawns its own agent', () => {
  const source = fs.readFileSync(path.join(here, 'standalone_desktop_worker.js'), 'utf8');
  const reap = source.indexOf('await reapOrphanDesktopAgents()');
  const spawn = source.indexOf("['--supervise',");
  assert.ok(reap > 0 && spawn > 0 && reap < spawn, 'orphans must be reclaimed before the new supervisor starts');
});

test('only a host.exe under the install root is a candidate', () => {
  const rows = [
    { pid: 900, path: AGENT, command: command(agentArg(41)), startedAt: 5000 },
    { pid: 901, path: 'C:\\Tools\\host.exe', command: command(agentArg(41)), startedAt: 5000 },
    { pid: 902, path: 'C:\\ProgramData\\HASHIWorkbenchStandalone\\fb1213f1\\notepad.exe', command: command(agentArg(41)), startedAt: 5000 },
    { pid: 903, path: AGENT.toUpperCase(), command: command(agentArg(41)), startedAt: 5000 },
  ];
  assert.deepEqual(desktopAgents(rows, readConfig({})).map(a => a.pid), [900, 903]);
});

test('a recycled pid is never terminated', async () => {
  const rows = [{ pid: 900, path: AGENT, command: command(agentArg(77)), startedAt: 5000 }];
  const seen = [];
  const receipt = await reapOrphanDesktopAgents({
    platform: 'win32',
    list: async () => rows,
    startsFor: async () => new Map(),
    readFile: readConfig({}),
    kill: async agent => { seen.push(agent.pid); return 'reused'; },
  });
  assert.deepEqual(seen, [900], 'the stale agent is offered to the stop');
  assert.deepEqual(receipt.killed, [], 'a reused pid is not this host');
  assert.deepEqual(receipt.skipped, [{ pid: 900, reason: 'identity_changed' }]);
});

test('the default termination proves identity and stops the host on one handle', () => {
  const source = fs.readFileSync(path.join(here, 'standalone_desktop_orphans.js'), 'utf8');
  const body = source.slice(source.indexOf('export async function terminateOwnedAgent'));
  const open = body.indexOf('OpenProcess(');
  const times = body.indexOf('GetProcessTimes($h');
  const stop = body.indexOf('TerminateProcess($h');
  assert.ok(open > 0, 'the host is opened as a kernel handle');
  assert.ok(times > open, 'its creation time is read from that same handle');
  assert.ok(stop > times, 'termination goes through the handle that proved the identity');
  assert.ok(body.includes('CloseHandle($h)'), 'the handle is released on every path');
  assert.ok(!body.includes('Stop-Process'), 'no lookup by pid is used to stop the process');
  assert.ok(!body.includes('.Kill()'), 'no second handle is opened to kill the process');
  assert.equal(body.split('GetProcessById').length - 1, 1,
    'the pid is only looked up again when opening the handle itself fails');
  assert.ok(body.includes('* 10000n'), 'the recorded start is compared in kernel ticks');
});

const winOnly = { skip: process.platform !== 'win32' ? 'windows only' : false };
const psStart = (pid) => Number(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive',
  '-Command', '$p=[System.Diagnostics.Process]::GetProcessById(' + pid + ');' +
    ' [int64]([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds()'], { encoding: 'utf8' }).trim());
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleeper = () => new Promise((resolve) => {
  const child = spawn('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', 'Start-Sleep -Seconds 40'], { windowsHide: true });
  setTimeout(() => resolve(child), 500);
});

test('a verified host is stopped through the handle that proved it', winOnly, async () => {
  const child = await sleeper();
  try {
    const startedAt = psStart(child.pid);
    const state = await terminateOwnedAgent({ pid: child.pid, startedAt });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(state, 'killed');
    assert.equal(alive(child.pid), false, 'the verified host is gone');
  } finally { try { child.kill(); } catch { /* already gone */ } }
});

test('a process that is not the recorded host is left running', winOnly, async () => {
  const child = await sleeper();
  try {
    const startedAt = psStart(child.pid);
    const state = await terminateOwnedAgent({ pid: child.pid, startedAt: startedAt + 600000 });
    assert.equal(state, 'reused');
    assert.equal(alive(child.pid), true, 'the later process keeps its life');
  } finally { try { child.kill(); } catch { /* already gone */ } }
});

test('a host that already exited is reported gone, never killed', winOnly, async () => {
  const child = spawn('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', 'Start-Sleep -Milliseconds 700; exit 0'],
    { windowsHide: true });
  await new Promise((resolve) => setTimeout(resolve, 350));
  const startedAt = psStart(child.pid);
  await new Promise((resolve) => child.on('exit', resolve));
  const state = await terminateOwnedAgent({ pid: child.pid, startedAt });
  assert.ok(state === 'gone' || state === 'reused',
    'an exited host is gone, or its number now belongs to someone else: ' + state);
});

test('the shipping release rule honours the exit override', () => {
  const csc = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  if (!fs.existsSync(csc)) return;
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-release-'));
  const dll = path.join(out, 'host.dll');
  execFileSync(csc, ['/nologo', '/target:library', '/out:' + dll, '/r:System.Windows.Forms.dll',
    path.join(here, '..', 'standalone_desktop', 'host.cs')], { stdio: 'pipe' });
  const ps = [
    "$a=[Reflection.Assembly]::LoadFrom('" + dll.replace(/'/g, "''") + "')",
    "$m=$null",
    "foreach($t in $a.GetTypes()){ $f=$t.GetMethod('ShouldReleaseKeys',[Reflection.BindingFlags]'Public,NonPublic,Static'); if($f){ $m=$f; break } }",
    "if(-not $m){ 'MISSING'; exit 0 }",
    "-join @(",
    "  $m.Invoke($null,@($true,0.5,$false)),",
    "  $m.Invoke($null,@($true,0.5,$true)),",
    "  $m.Invoke($null,@($true,3.5,$false)),",
    "  $m.Invoke($null,@($false,10,$true))",
    ")",
  ].join('\n');
  const result = String(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
    { encoding: 'utf8' })).trim();
  assert.equal(result, 'FalseTrueTrueFalse', 'idle gate holds, exit override releases');
});

test('a creation time off by half a second is not the recorded host', winOnly, async () => {
  const child = await sleeper();
  try {
    const startedAt = psStart(child.pid);
    for (const skew of [500, 1000, -500, -1000]) {
      const state = await terminateOwnedAgent({ pid: child.pid, startedAt: startedAt + skew });
      assert.equal(state, 'reused', 'a ' + skew + 'ms difference must not be accepted');
      assert.equal(alive(child.pid), true, 'the host is left running');
    }
  } finally { try { child.kill(); } catch { /* already gone */ } }
});

test('a stop that fails is never counted as a kill', async () => {
  const rows = [{ pid: 900, path: AGENT, command: command(agentArg(41)), startedAt: 5000 }];
  const receipt = await reapOrphanDesktopAgents({
    platform: 'win32',
    list: async () => rows,
    startsFor: async () => new Map(),
    readFile: readConfig({}),
    kill: async () => 'failed',
  });
  assert.deepEqual(receipt.killed, [], 'a failed stop is not a kill');
  assert.deepEqual(receipt.failed, [{ pid: 900, code: 'failed' }], 'it stays a failure');
  const other = await reapOrphanDesktopAgents({
    platform: 'win32',
    list: async () => rows,
    startsFor: async () => new Map(),
    readFile: readConfig({}),
    kill: async () => undefined,
  });
  assert.deepEqual(other.killed, [], 'an unknown receipt is not a kill either');
  assert.deepEqual(other.failed, [{ pid: 900, code: 'unknown' }], 'an unknown receipt is a failure');
});
