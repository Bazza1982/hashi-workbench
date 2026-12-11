import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { discoverHashiRemotes } from './hashi_remote_discovery.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..');
const loginScript = path.join(repoRoot, 'scripts', 'start_workbench_v2_windows_login.ps1');
const windowsOnly = process.platform === 'win32' ? test : test.skip;

const candidate = {
  id: 'lab',
  display_name: 'LAB',
  remote_url: 'http://192.0.2.10:8766',
  expected_instance_id: 'lab',
};

function droppedSocket() {
  const error = new Error('other side closed');
  error.cause = { code: 'UND_ERR_SOCKET' };
  return error;
}

function tlsProtocolFailure() {
  const error = new Error('wrong version number');
  error.cause = { code: 'ERR_SSL_PROTOCOL' };
  return error;
}

function jsonResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function gatewayBody() {
  return { ok: true, gateway: 'workbench_v1', instance: { instance_id: 'LAB', display_name: 'LAB' } };
}

// A Remote published by an older HASHI build carries no tls/protocol hint, so a
// TLS listener answers the plain-text probe by dropping the socket. One https
// verification has to turn that into a working connection instead of the generic
// remote_connection_failed the card was opened for.
test('a hint-less Remote is verified over https once its plain-text socket is dropped', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.startsWith('http://')) throw droppedSocket();
    if (url.includes('/health')) return jsonResponse({ ok: true });
    return jsonResponse(gatewayBody());
  };

  const result = await discoverHashiRemotes({
    candidates: [candidate],
    sharedToken: 'test-shared-token',
    fetchImpl,
  });

  assert.equal(result.connections.length, 1);
  assert.equal(result.connections[0].remote_url, 'https://192.0.2.10:8766');
  assert.ok(calls.some((url) => url.startsWith('https://')), 'the https verification must run');
});

// The verification keeps normal certificate validation: a self-signed Remote is
// refused with its own reason code, not silently trusted and not reported as a
// generic connection failure.
test('the https verification reports an untrusted certificate, not a generic failure', async () => {
  const fetchImpl = async (url) => {
    if (url.startsWith('http://')) throw droppedSocket();
    const error = new Error('self signed certificate');
    error.cause = { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' };
    throw error;
  };

  const result = await discoverHashiRemotes({
    candidates: [candidate],
    sharedToken: 'test-shared-token',
    fetchImpl,
  });

  assert.equal(result.connections.length, 0);
  assert.equal(result.statuses[0].reason_code, 'remote_tls_untrusted');
});

// A plain-text listener answers a ClientHello by dropping it or replying with
// ERR_SSL_WRONG_VERSION_NUMBER. Neither proves the peer speaks TLS, so the
// original diagnosis stands instead of being relabelled a TLS mismatch. The probe
// also keeps the candidate's own port: 8766 stays 8766.
test('a plain-text peer that fails the https probe keeps its original diagnosis', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.startsWith('http://')) throw droppedSocket();
    throw tlsProtocolFailure();
  };

  const result = await discoverHashiRemotes({
    candidates: [candidate],
    sharedToken: 'test-shared-token',
    fetchImpl,
  });

  assert.equal(result.connections.length, 0);
  assert.equal(result.statuses[0].reason_code, 'remote_connection_failed');
  const httpsCalls = calls.filter((url) => url.startsWith('https://'));
  assert.ok(httpsCalls.length > 0, 'the plain-text drop must trigger one https verification');
  assert.deepEqual([...new Set(httpsCalls.map((url) => url.split('/')[2]))], ['192.0.2.10:8766']);
});

// Rewriting the scheme must not move the endpoint to another TCP port: a Remote
// published without a port listens on 80, so the verification goes to 80.
test('the https verification keeps the port a port-less candidate listens on', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    throw droppedSocket();
  };

  const result = await discoverHashiRemotes({
    candidates: [{ ...candidate, remote_url: 'http://192.0.2.10' }],
    sharedToken: 'test-shared-token',
    fetchImpl,
  });

  assert.equal(result.connections.length, 0);
  const httpsCalls = calls.filter((url) => url.startsWith('https://'));
  assert.ok(httpsCalls.length > 0, 'the plain-text drop must trigger one https verification');
  assert.deepEqual([...new Set(httpsCalls.map((url) => url.split('/')[2]))], ['192.0.2.10:80']);
});

test('a published plain-text hint is authoritative and starts no https probe', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    throw droppedSocket();
  };

  const result = await discoverHashiRemotes({
    candidates: [{ ...candidate, expected_tls: false }],
    sharedToken: 'test-shared-token',
    fetchImpl,
  });

  assert.equal(result.connections.length, 0);
  assert.equal(result.statuses[0].reason_code, 'remote_connection_failed');
  assert.deepEqual([...new Set(calls.map((url) => url.split(':')[0]))], ['http']);
});

// --- logon template -------------------------------------------------------

test('the env template enables both discovery switches for a deployed copy', () => {
  const text = fs.readFileSync(path.join(repoRoot, '.env.example'), 'utf8');
  assert.match(text, /^HASHI_WORKBENCH_AUTO_DISCOVERY=1$/mu);
  assert.match(text, /^HASHI_WORKBENCH_MDNS_DISCOVERY=1$/mu);
  assert.doesNotMatch(text, /^#\s*HASHI_WORKBENCH_AUTO_DISCOVERY=1$/mu);
});

test('the logon template leaves an explicit discovery switch alone', () => {
  const text = fs.readFileSync(loginScript, 'utf8');
  // Setting the variable before the child starts would beat a deliberate 0 that
  // the operator put in the environment or the .env copy.
  assert.doesNotMatch(text, /\$env:HASHI_WORKBENCH_AUTO_DISCOVERY/u);
  // Cleanup has to re-check the port after stopping, not assume the kill landed.
  assert.match(text, /still held after stopping/u);
});

function inspectListeners(t, fixture, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-listeners-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const fixturePath = path.join(directory, 'fixture.json');
  fs.writeFileSync(fixturePath, JSON.stringify(fixture), 'utf8');
  const result = spawnSync('powershell.exe', [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    loginScript,
    '-InspectListenersJson',
    fixturePath,
  ], { encoding: 'utf8', cwd: options.cwd });
  assert.equal(result.status, 0, String(result.stderr || ''));
  return JSON.parse(String(result.stdout).trim());
}

const entry = 'C:\\Work\\checkout\\server\\observed_index.js';
const nodeExe = 'C:\\Program Files\\nodejs\\node.exe';

// Matching the repository root as a substring also matches a sibling checkout
// (...\checkout-archive), so the previous template killed an unrelated process.
windowsOnly('a listener from a sibling checkout is foreign, never stopped', (t) => {
  const plan = inspectListeners(t, {
    entry,
    records: [
      { ProcessId: 111, CommandLine: '"' + nodeExe + '" "C:\\Work\\checkout-archive\\server\\observed_index.js"' },
    ],
  });
  assert.deepEqual(plan.toStop, []);
  assert.deepEqual(plan.foreign, [111]);
});

// One process can own two listener records (IPv4 and IPv6). Stopping the first
// must not turn the second record into a "foreign" process that aborts startup.
windowsOnly('a process holding two listener records is stopped once, not refused', (t) => {
  const plan = inspectListeners(t, {
    entry,
    records: [
      { ProcessId: 222, CommandLine: '"' + nodeExe + '" "' + entry + '"' },
      { ProcessId: 222, CommandLine: '' },
    ],
  });
  assert.deepEqual(plan.toStop, [222]);
  assert.deepEqual(plan.foreign, []);
});

windowsOnly('a listener running this checkout\'s entry with both address families is stopped once', (t) => {
  const plan = inspectListeners(t, {
    entry,
    records: [
      { ProcessId: 333, CommandLine: '"' + nodeExe + '" "' + entry + '"' },
      { ProcessId: 333, CommandLine: '"' + nodeExe + '" "' + entry + '"' },
    ],
  });
  assert.deepEqual(plan.toStop, [333]);
  assert.deepEqual(plan.foreign, []);
});

// A launcher can pass this checkout's entry path as an ordinary argument while
// running a script of its own: the path is in the command line, the process is
// not ours. Ownership follows the script node actually runs.
windowsOnly('a process that only mentions our entry as an argument is foreign', (t) => {
  const plan = inspectListeners(t, {
    entry,
    records: [
      { ProcessId: 444, CommandLine: '"' + nodeExe + '" "C:\\apps\\other\\main.js" "' + entry + '"' },
    ],
  });
  assert.deepEqual(plan.toStop, []);
  assert.deepEqual(plan.foreign, [444]);
});

// The entry is the script node was given: a flag before it (and that flag's own
// value) is not the entry, and arguments after it do not matter.
windowsOnly('the entry is the script node runs, whatever surrounds it', (t) => {
  const plan = inspectListeners(t, {
    entry,
    records: [
      { ProcessId: 555, CommandLine: '"' + nodeExe + '" --env-file=.env "' + entry + '"' },
      { ProcessId: 556, CommandLine: '"' + nodeExe + '" --env-file .env "' + entry + '" --port 3001' },
    ],
  });
  assert.deepEqual(plan.toStop.slice().sort(), [555, 556]);
  assert.deepEqual(plan.foreign, []);
});

// The template lives in <checkout>\\scripts, so its default repo root is the
// checkout. Resolving only the script's own directory made the default run look
// for scripts\\server\\observed_index.js and exit before doing anything.
windowsOnly('the template resolves the checkout from its own location', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-logon-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, 'scripts');
  fs.mkdirSync(scripts);
  fs.copyFileSync(loginScript, path.join(scripts, 'start.ps1'));
  const result = spawnSync('powershell.exe', [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    path.join(scripts, 'start.ps1'),
    '-Port',
    '1',
  ], { encoding: 'utf8' });
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  assert.ok(output.includes(path.join(root, 'server', 'observed_index.js')), output);
  assert.ok(!output.includes(path.join(root, 'scripts', 'server')), output);
});

// A Windows drive-relative entry (`D:server\observed_index.js`) passes
// Path.IsPathRooted, and the template then resolves it against its OWN per-drive
// working directory while the listener resolved it against its own. Run the
// template from a directory where that form lands exactly on our entry: claiming
// it would mean stopping whatever the listener actually started.
windowsOnly('a drive-relative entry is not treated as this checkout', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-drive-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const ownEntry = path.join(directory, 'server', 'observed_index.js');
  const driveRelative = path.parse(ownEntry).root.slice(0, 2) + 'server\\observed_index.js';
  const plan = inspectListeners(t, {
    entry: ownEntry,
    records: [
      { ProcessId: 551, CommandLine: '"' + nodeExe + '" ' + driveRelative },
      { ProcessId: 552, CommandLine: '"' + nodeExe + '" --env-file=.env "' + ownEntry + '"' },
    ],
  }, { cwd: directory });
  assert.deepEqual(plan.toStop, [552]);
  assert.deepEqual(plan.foreign, [551]);
});

// A relative entry cannot be resolved without the process working directory, and
// guessing it is exactly how a sibling checkout would get killed.
windowsOnly('a relative entry is not treated as this checkout', (t) => {
  const plan = inspectListeners(t, {
    entry,
    records: [{ ProcessId: 666, CommandLine: '"' + nodeExe + '" server\\observed_index.js' }],
  });
  assert.deepEqual(plan.toStop, []);
  assert.deepEqual(plan.foreign, [666]);
});
// `-e`/`--eval`/`-p`/`--print` run code given on the command line: every later
// token is program data, so an inline program that merely received this
// checkout's entry path as an argument must never be claimed as its listener.
windowsOnly('an inline node program is never claimed from its arguments', (t) => {
  const inline = [
    '"' + nodeExe + '" --eval "console.log(1)" "' + entry + '"',
    '"' + nodeExe + '" -e "console.log(1)" "' + entry + '"',
    '"' + nodeExe + '" --eval="console.log(1)" "' + entry + '"',
  ];
  inline.forEach((commandLine, index) => {
    const plan = inspectListeners(t, {
      entry,
      records: [{ ProcessId: 700 + index, CommandLine: commandLine }],
    });
    assert.deepEqual(plan.toStop, [], 'inline program ' + index + ' must not be stopped');
    assert.deepEqual(plan.foreign, [700 + index]);
  });
});

// A bare `-` makes Node read the program from standard input, so every later
// token is that program's data: a stdin program that merely received this
// checkout's entry path as an argument must never be claimed as its listener.
windowsOnly('a node program read from standard input is never claimed from its arguments', (t) => {
  const stdinForms = [
    '"' + nodeExe + '" - "' + entry + '"',
    '"' + nodeExe + '" -- "' + entry + '"',
  ];
  stdinForms.forEach((commandLine, index) => {
    const plan = inspectListeners(t, {
      entry,
      records: [{ ProcessId: 900 + index, CommandLine: commandLine }],
    });
    assert.deepEqual(plan.toStop, [], 'stdin program ' + index + ' must not be stopped');
    assert.deepEqual(plan.foreign, [900 + index]);
  });
});

// `node --run <script>` executes a package script: the Workbench path in the
// remaining tokens is data for that script, not the file this process runs.
// Guessing an entry from it would stop a process serving something else.
windowsOnly('a node package-script run is never claimed from its arguments', (t) => {
  const scripts = [
    '"' + nodeExe + '" --run start "' + entry + '"',
    '"' + nodeExe + '" --run=start "' + entry + '"',
  ];
  scripts.forEach((commandLine, index) => {
    const plan = inspectListeners(t, {
      entry,
      records: [{ ProcessId: 800 + index, CommandLine: commandLine }],
    });
    assert.deepEqual(plan.toStop, [], 'package script ' + index + ' must not be stopped');
    assert.deepEqual(plan.foreign, [800 + index]);
  });
});

// A gateway that answers over TLS with its own rejection (401) proves the peer
// speaks TLS. That diagnosis has to survive the hint-less fallback; before this
// the status code vanished and the member saw a generic connection failure.
test('a TLS gateway rejection survives a hint-less fallback', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.startsWith('http://')) throw droppedSocket();
    return new Response(JSON.stringify({}), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const result = await discoverHashiRemotes({
    candidates: [candidate],
    sharedToken: 'test-shared-token',
    fetchImpl,
  });

  assert.equal(result.connections.length, 0);
  assert.equal(result.statuses[0].reason_code, 'gateway_authentication_rejected');
  assert.equal(result.statuses[0].http_status, 401);
  const httpsCalls = calls.filter((url) => url.startsWith('https://'));
  assert.deepEqual([...new Set(httpsCalls.map((url) => url.split('/')[2]))], ['192.0.2.10:8766']);
});
