import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import {
  DEFAULT_TTL_SECONDS,
  MAX_TTL_SECONDS,
  MIN_TTL_SECONDS,
  classifyClientAddress,
  computeStartOffset,
  createDiagLogsGate,
  createDiagLogsRouter,
  defaultLogRoots,
  diagAccessInfo,
  listLogFiles,
  readLogChunks,
  readLogSlice,
  requestAdmission,
  resolveLogRequest,
} from './diag_logs.js';
import { isHostPageRequest } from './local_workbench_request.js';
import { OperatorSessions } from './operator_session.js';
import { resolveWorkbenchLanHttps } from './workbench_listener.js';

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function seedFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-diag-logs-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const stateDir = path.join(root, 'state');
  const observability = path.join(stateDir, 'logs');
  const processLogs = path.join(root, 'logs');
  fs.mkdirSync(observability, { recursive: true });
  fs.mkdirSync(processLogs, { recursive: true });
  fs.writeFileSync(path.join(observability, 'workbench-server.jsonl'), '{"a":1}\n{"a":2}\n{"a":3}\n');
  fs.writeFileSync(path.join(observability, 'workbench-ui-events.jsonl'), '{"evt":"click"}\n');
  fs.writeFileSync(path.join(processLogs, 'workbench-5185.stdout.log'), 'boot ok\n');
  fs.writeFileSync(path.join(processLogs, 'workbench-5185.bootstrap.log'), 'bootstrap ok\n');
  fs.writeFileSync(path.join(processLogs, 'notes.txt'), 'not a log\n');
  fs.writeFileSync(path.join(root, 'supervisor.stdout.log'), 'supervisor started\n');
  fs.writeFileSync(path.join(stateDir, 'connections.json'), '{"token":"secret-canary"}');
  // Self-update keeps its logs next to git/apply state; only the two log files
  // may ever be served, so the config next to them is a deliberate canary.
  fs.mkdirSync(path.join(stateDir, 'self-update'), { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'self-update', 'log.txt'), 'self-update started\n');
  fs.writeFileSync(path.join(stateDir, 'self-update', 'activity.jsonl'), '{"event":"update"}\n');
  fs.writeFileSync(path.join(stateDir, 'self-update', 'config.json'), '{"token":"self-update-canary"}');
  const big = Array.from({ length: 5000 }, (_, index) => `row ${index} ${'x'.repeat(60)}\n`).join('');
  fs.writeFileSync(path.join(observability, 'workbench-server-observability.jsonl'), big);
  const roots = defaultLogRoots({ env: { HASHI_WORKBENCH_STATE_DIR: stateDir }, repoRoot: root });
  return { root, stateDir, observability, processLogs, roots, big };
}

const UNVERIFIED = Object.freeze({
  verified: false, method: '', subject: '', email: '', reason: 'trusted_entry_identity_missing',
});
const VERIFIED = Object.freeze({
  verified: true, method: 'cloudflare_access', subject: 'user-123', email: 'boss@example.com', reason: '',
});

async function startServer(t, { roots, now, clientScope, workbenchPage } = {}) {
  const gate = createDiagLogsGate({ roots, instanceId: 'WB-TEST', now });
  const scope = { value: 'loopback' };
  // Page provenance is scripted here so both branches are reachable; the real
  // predicate (`isLocalWorkbenchRequest`) has its own assertions in
  // local_workbench_request.test.js.
  const page = { value: false };
  const app = express();
  app.use('/api/diag', createDiagLogsRouter({
    gate,
    clientScope: clientScope ?? (() => scope.value),
    workbenchPage: workbenchPage ?? (() => page.value),
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const toggle = (enabled, { ttlSeconds = null } = {}) => fetch(
    `${base}/api/diag/gate`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(ttlSeconds == null ? { enabled } : { enabled, ttl_seconds: ttlSeconds }),
    },
  );
  return { gate, base, scope, page, toggle };
}

// ---------------------------------------------------------------------------
// Client scope
// ---------------------------------------------------------------------------

test('classifyClientAddress separates loopback, RFC1918 and everything else', () => {
  const cases = new Map([
    ['127.0.0.1', 'loopback'],
    ['127.9.9.9', 'loopback'],
    ['::1', 'loopback'],
    ['::ffff:127.0.0.1', 'loopback'],
    ['192.168.77.211', 'lan'],
    ['10.0.0.7', 'lan'],
    ['172.16.4.1', 'lan'],
    ['172.31.255.1', 'lan'],
    ['172.32.0.1', 'public'],
    ['8.8.8.8', 'public'],
    ['100.64.0.5', 'public'],
    ['169.254.1.2', 'public'],
    ['203.0.113.4', 'public'],
    ['', 'unknown'],
    ['not-an-ip', 'unknown'],
  ]);
  for (const [address, expected] of cases) {
    assert.equal(classifyClientAddress(address), expected, address);
  }
});

// ---------------------------------------------------------------------------
// Gate state
// ---------------------------------------------------------------------------

test('gate is closed by default and opens for sixty minutes', () => {
  const gate = createDiagLogsGate({ roots: [], instanceId: 'WB', now: () => 1_000_000 });
  assert.equal(gate.isOpen(), false);
  assert.equal(gate.status().enabled, false);
  assert.equal(gate.status().remaining_seconds, null);

  const opened = gate.open();
  assert.equal(opened.enabled, true);
  assert.equal(opened.ttl_seconds, 3600);
  assert.equal(opened.remaining_seconds, 3600);
  assert.equal(DEFAULT_TTL_SECONDS, 3600);
});

test('gate clamps silly TTL values', () => {
  const gate = createDiagLogsGate({ roots: [], now: () => 0 });
  assert.equal(gate.open(1).ttl_seconds, MIN_TTL_SECONDS);
  assert.equal(gate.open(10 ** 9).ttl_seconds, MAX_TTL_SECONDS);
});

test('gate closes itself when the TTL elapses', () => {
  let now = 5_000;
  const gate = createDiagLogsGate({ roots: [], now: () => now });
  gate.open(60);
  now += 59_000;
  assert.equal(gate.isOpen(), true);
  now += 2_000;
  assert.equal(gate.isOpen(), false);
  const status = gate.status();
  assert.equal(status.enabled, false);
  assert.equal(status.last_close_reason, 'ttl_expired');
  assert.equal(status.expires_at, null);
});

test('gate records a manual close', () => {
  const gate = createDiagLogsGate({ roots: [], now: () => 1 });
  gate.open(120);
  const state = gate.close();
  assert.equal(state.enabled, false);
  assert.equal(state.last_close_reason, 'manual');
});

// ---------------------------------------------------------------------------
// Ranges
// ---------------------------------------------------------------------------

test('computeStartOffset honours offset and tail and rejects conflicts', () => {
  assert.equal(computeStartOffset(100), 0);
  assert.equal(computeStartOffset(100, { offset: 40 }), 40);
  assert.equal(computeStartOffset(100, { offset: 400 }), 100);
  assert.equal(computeStartOffset(100, { tail: 30 }), 70);
  assert.throws(() => computeStartOffset(100, { offset: 1, tail: 1 }), /conflicting_range/);
  assert.throws(() => computeStartOffset(100, { tail: 0 }), /invalid_tail/);
});

test('readLogSlice returns full, offset, tail, lines and max_bytes slices', async (t) => {
  const fixture = seedFixture(t);
  const file = path.join(fixture.observability, 'workbench-server.jsonl');
  const full = fs.readFileSync(file);

  const all = await readLogSlice(file, {});
  assert.equal(all.start, 0);
  assert.equal(sha256(all.body), sha256(full));

  const offset = await readLogSlice(file, { offset: 7 });
  assert.equal(offset.start, 7);
  assert.deepEqual(offset.body, full.subarray(7));

  const tail = await readLogSlice(file, { tail: 7 });
  assert.equal(tail.start, full.length - 7);
  assert.deepEqual(tail.body, full.subarray(full.length - 7));

  const lines = await readLogSlice(file, { lines: 2 });
  assert.equal(lines.body.toString('utf8'), '{"a":1}\n{"a":2}\n');

  const capped = await readLogSlice(file, { maxBytes: 4 });
  assert.equal(capped.body.toString('utf8'), '{"a"');
});

test('streaming stays chunked and lossless for a large log', async (t) => {
  const fixture = seedFixture(t);
  const file = path.join(fixture.observability, 'workbench-server-observability.jsonl');
  const chunks = [];
  for await (const chunk of readLogChunks(file, { chunkSize: 1024 })) chunks.push(chunk);
  assert.ok(chunks.length > 10);
  assert.equal(Buffer.concat(chunks).toString('utf8'), fixture.big);
});

// ---------------------------------------------------------------------------
// Path rules
// ---------------------------------------------------------------------------

test('resolveLogRequest refuses traversal, absolute paths and the secrets file', async (t) => {
  const fixture = seedFixture(t);
  const gate = createDiagLogsGate({ roots: fixture.roots, now: () => 0 });

  await assert.rejects(() => resolveLogRequest(gate, '../state/connections.json'), /parent_traversal/);
  await assert.rejects(() => resolveLogRequest(gate, 'observability/../../state/connections.json'), /parent_traversal/);
  await assert.rejects(() => resolveLogRequest(gate, 'C:/Windows/win.ini'), /absolute_path/);
  await assert.rejects(() => resolveLogRequest(gate, '/etc/passwd'), /absolute_path/);
  await assert.rejects(() => resolveLogRequest(gate, 'missing.jsonl'), /not_found/);
});

test('resolveLogRequest finds labelled and unambiguous paths', async (t) => {
  const fixture = seedFixture(t);
  const gate = createDiagLogsGate({ roots: fixture.roots, now: () => 0 });

  const labelled = await resolveLogRequest(gate, 'observability/workbench-server.jsonl');
  assert.equal(labelled.root, 'observability');

  const bare = await resolveLogRequest(gate, 'workbench-ui-events.jsonl');
  assert.equal(bare.root, 'observability');

  const process = await resolveLogRequest(gate, 'process/workbench-5185.stdout.log');
  assert.equal(process.root, 'process');

  const supervisor = await resolveLogRequest(gate, 'supervisor.stdout.log');
  assert.equal(supervisor.root, 'supervisor');
});

test('non-log files in the process directories are not served', async (t) => {
  const fixture = seedFixture(t);
  const gate = createDiagLogsGate({ roots: fixture.roots, now: () => 0 });
  await assert.rejects(() => resolveLogRequest(gate, 'process/notes.txt'), /not_found/);
});

test('a junction that escapes the log root is refused', async (t) => {
  if (process.platform !== 'win32') return;
  const fixture = seedFixture(t);
  const outside = path.join(fixture.root, 'outside');
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'secret.json'), '{"k":"v"}');
  const link = path.join(fixture.observability, 'escape');
  try {
    execFileSync('cmd', ['/c', 'mklink', '/J', link, outside], { stdio: 'pipe' });
  } catch {
    return; // junction creation unavailable in this environment
  }
  t.after(() => fs.rmSync(link, { force: true, recursive: true }));
  const gate = createDiagLogsGate({ roots: fixture.roots, now: () => 0 });
  await assert.rejects(() => resolveLogRequest(gate, 'observability/escape/secret.json'), /not_found/);
});

// ---------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------

test('listing walks the observability root and filters process logs', async (t) => {
  const fixture = seedFixture(t);
  const gate = createDiagLogsGate({ roots: fixture.roots, now: () => 0 });
  const listing = await listLogFiles(gate);
  const keys = listing.files.map((file) => `${file.root}/${file.path}`).sort();
  assert.deepEqual(keys, [
    'observability/workbench-server-observability.jsonl',
    'observability/workbench-server.jsonl',
    'observability/workbench-ui-events.jsonl',
    'process/workbench-5185.bootstrap.log',
    'process/workbench-5185.stdout.log',
    'self-update/activity.jsonl',
    'self-update/log.txt',
    'supervisor/supervisor.stdout.log',
  ]);
  assert.equal(listing.truncated, false);
  assert.ok(listing.total_bytes > 0);
});

test('listing honours max_files', async (t) => {
  const fixture = seedFixture(t);
  const gate = createDiagLogsGate({ roots: fixture.roots, now: () => 0 });
  const listing = await listLogFiles(gate, { maxFiles: 2 });
  assert.equal(listing.file_count, 2);
  assert.equal(listing.truncated, true);
});

// ---------------------------------------------------------------------------
// HTTP surface
// ---------------------------------------------------------------------------

test('gate closed hides every endpoint', async (t) => {
  const fixture = seedFixture(t);
  const { base, scope } = await startServer(t, { roots: fixture.roots });
  assert.equal((await fetch(`${base}/api/diag/logs`)).status, 404);
  assert.equal((await fetch(`${base}/api/diag/logs/workbench-server.jsonl`)).status, 404);
  scope.value = 'lan';
  assert.equal((await fetch(`${base}/api/diag/gate`)).status, 404);
});

test('the page flips the switch from any entry, and no secret is returned', async (t) => {
  const fixture = seedFixture(t);
  const { base, page, toggle, scope } = await startServer(t, { roots: fixture.roots });
  page.value = true;

  // This machine's page.
  let answer = await toggle(true);
  assert.equal(answer.status, 200);
  let body = await answer.json();
  assert.equal(body.enabled, true);
  assert.equal(body.can_toggle, true);
  assert.equal(body.can_read, true);
  assert.equal(body.local_control, undefined, 'no handle any more');
  // And nothing to carry to another route: this read answers the switch, not
  // "who is asking", so it can never stand in for a verified identity.
  assert.equal(body.operator_ticket, undefined, 'the gate mints no operator proof');
  assert.equal((await toggle(false)).status, 200);

  // The LAN page: same page, different entry.
  scope.value = 'lan';
  answer = await toggle(true);
  assert.equal(answer.status, 200);
  body = await answer.json();
  assert.equal(body.enabled, true);
  assert.equal(body.can_toggle, true);
});

test('a caller that is not the page cannot flip it, whatever its socket looks like', async (t) => {
  const fixture = seedFixture(t);
  const { gate, page, toggle, scope } = await startServer(t, { roots: fixture.roots });

  // A relayed LAN browser reaches 127.0.0.1 with no forwarding header: the page
  // check is what stops it, not the socket address.
  page.value = false;
  let answer = await toggle(true);
  assert.equal(answer.status, 403);
  assert.equal((await answer.json()).error, 'workbench_page_required');
  assert.equal(gate.isOpen(), false, 'a refused flip changes nothing');

  page.value = true;
  assert.equal((await toggle(true)).status, 200);
  page.value = false;
  answer = await toggle(false);
  assert.equal(answer.status, 403);
  assert.equal(gate.isOpen(), true, 'still open: the refusal did not close it');

  // A public client is not an entry at all.
  page.value = true;
  scope.value = 'public';
  assert.equal((await toggle(false)).status, 403);
});

test('while the window is open the page reads, and a shut window is a plain 404', async (t) => {
  const fixture = seedFixture(t);
  const { base, page, toggle, scope } = await startServer(t, { roots: fixture.roots });
  page.value = true;

  assert.equal((await fetch(`${base}/api/diag/logs`)).status, 404);
  assert.equal((await toggle(true)).status, 200);

  const listing = await fetch(`${base}/api/diag/logs`);
  assert.equal(listing.status, 200);
  const listed = await listing.json();
  assert.ok(Array.isArray(listed.files) && listed.files.length > 0, 'the open window lists the logs');

  // A plain tab opened on the log address is the same page.
  scope.value = 'lan';
  const tab = await fetch(`${base}/api/diag/logs/workbench-server.jsonl`, { headers: { 'sec-fetch-site': 'none' } });
  assert.equal(tab.status, 200);
  scope.value = 'loopback';

  // A cross-site page is not this Workbench's page and gets nothing.
  page.value = false;
  const cross = await fetch(`${base}/api/diag/logs`, {
    headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
  });
  assert.equal(cross.status, 403);
  assert.equal((await cross.json()).error, 'workbench_page_required');
  page.value = true;

  assert.equal((await toggle(false)).status, 200);
  assert.equal((await fetch(`${base}/api/diag/logs`)).status, 404);
});

test('the page learns the switch state while the window is shut', async (t) => {
  const fixture = seedFixture(t);
  const { base, page } = await startServer(t, { roots: fixture.roots });
  page.value = true;
  const answer = await fetch(`${base}/api/diag/gate`);
  assert.equal(answer.status, 200);
  const body = await answer.json();
  assert.equal(body.enabled, false);
  assert.equal(body.can_toggle, true);

  // A caller that is not the page learns nothing while it is shut.
  page.value = false;
  const hidden = await fetch(`${base}/api/diag/gate`);
  assert.equal(hidden.status, 404);
  assert.equal((await hidden.json()).error, 'diagnostics_disabled');
});

test('the gate says where the logs are and what the caller can do, and nothing else', async (t) => {
  const fixture = seedFixture(t);
  const { base, page, toggle } = await startServer(t, { roots: fixture.roots });
  page.value = true;
  assert.equal((await toggle(true, { ttlSeconds: 600 })).status, 200);
  const body = await (await fetch(`${base}/api/diag/gate`)).json();
  assert.equal(body.can_read, true);
  assert.ok(body.access.current_origin.startsWith('http://'));
  assert.equal(body.access.logs_path, '/api/diag/logs');
  assert.equal(body.access.can_read_logs, true);
  assert.ok(body.remaining_seconds > 0 && body.remaining_seconds <= 600);
  // The old panel payload is gone: no candidate addresses, no sign-in URL.
  assert.equal(body.access.lan_candidates, undefined);
  assert.equal(body.access.lan_sign_in_url, undefined);
});

test('the self-update root serves its two log files and nothing else', async (t) => {
  const fixture = seedFixture(t);
  const gate = createDiagLogsGate({ roots: fixture.roots, now: () => 0 });

  const listing = await listLogFiles(gate);
  const served = listing.files
    .filter((file) => file.root === 'self-update')
    .map((file) => file.path)
    .sort();
  assert.deepEqual(served, ['activity.jsonl', 'log.txt']);

  const log = await resolveLogRequest(gate, 'self-update/log.txt');
  assert.equal(log.root, 'self-update');
  const activity = await resolveLogRequest(gate, 'self-update/activity.jsonl');
  assert.equal(activity.root, 'self-update');

  // config.json sits in the same directory and carries credentials state.
  await assert.rejects(() => resolveLogRequest(gate, 'self-update/config.json'), /not_found/);
});

// ---------------------------------------------------------------------------
// Review: closing the switch must revoke a download that is already running
// ---------------------------------------------------------------------------

test('closing the gate revokes a download that is already streaming', async (t) => {
  const fixture = seedFixture(t);
  const gate = createDiagLogsGate({ roots: fixture.roots, instanceId: 'WB-TEST', now: () => 0 });
  gate.open();

  // Allow the admission check and two chunks, then report the window as dead.
  let remaining = 3;
  const revoking = {
    ...gate,
    isOpen: () => (remaining-- > 0 ? gate.isOpen() : false),
    tokenIsAlive: (token) => (remaining-- > 0 ? gate.tokenIsAlive(token) : false),
  };

  const app = express();
  app.use('/api/diag', createDiagLogsRouter({
    gate: revoking,
    clientScope: () => 'loopback',
    trustedEntry: async () => VERIFIED,
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  await assert.rejects(async () => {
    const response = await fetch(`${base}/api/diag/logs/workbench-server-observability.jsonl`);
    await response.arrayBuffer();
  }, 'the transfer must fail instead of silently truncating');
});

test('the read route binds the live gate window to the stream reader', async () => {
  const source = fs.readFileSync(new URL('./diag_logs.js', import.meta.url), 'utf8');
  assert.ok(
    source.includes('shouldContinue: () => gate.tokenIsAlive(window)'),
    'without this binding the admission check runs once and a download outlives the switch',
  );
});

test('closing and re-opening the gate still revokes the old download', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-diag-window-'));
  try {
    const file = path.join(root, 'big.log');
    fs.writeFileSync(file, Buffer.alloc(256 * 1024, 0x79));
    const gate = createDiagLogsGate({ roots: [], now: () => 0 });
    gate.open();

    const window = gate.activeToken();
    const chunks = readLogChunks(file, {
      chunkSize: 4096,
      shouldContinue: () => gate.tokenIsAlive(window),
    });
    const first = await chunks.next();
    assert.equal(first.value.length, 4096);

    gate.close();
    gate.open(); // a fresh window: same "open" flag, different authority
    assert.equal(gate.isOpen(), true);
    await assert.rejects(async () => {
      // Drain until the reader notices the window is gone.
      for (;;) {
        const step = await chunks.next();
        if (step.done) break;
      }
    }, /gate_closed/);
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('a download still resolving files dies if the switch closes and re-opens', async (t) => {
  // Reviewer reproduction: the window was captured only *after* the async file
  // lookup, so a close+reopen during that lookup handed the request the new
  // window and the old download survived the close.
  const fixture = seedFixture(t);
  const gate = createDiagLogsGate({ roots: fixture.roots, instanceId: 'WB-TEST', now: () => 0 });
  gate.open();

  let swapped = false;
  const racing = {
    isOpen: () => gate.isOpen(),
    activeToken: () => gate.activeToken(),
    tokenIsAlive: (token) => gate.tokenIsAlive(token),
    status: () => gate.status(),
    open: (...args) => gate.open(...args),
    close: (...args) => gate.close(...args),
    get roots() {
      if (!swapped) {
        swapped = true;
        gate.close('manual');
        gate.open();
      }
      return gate.roots;
    },
  };

  const app = express();
  app.use('/api/diag', createDiagLogsRouter({
    gate: racing,
    clientScope: () => 'loopback',
    trustedEntry: async () => VERIFIED,
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const response = await fetch(`${base}/api/diag/logs/workbench-server-observability.jsonl`);
  assert.equal(swapped, true, 'the fixture must have moved the window');
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error, 'diagnostics_disabled');
});

test('the read route pins the switch window before the async file lookup', () => {
  const source = fs.readFileSync(new URL('./diag_logs.js', import.meta.url), 'utf8');
  const capture = source.indexOf('const window = gate.activeToken();');
  // The lookup itself lives in `openLogForRead`, which both the published route
  // and the loopback control listener call.
  const lookup = source.indexOf('await openLogForRead(');
  assert.ok(capture > 0, 'the route must capture the window token');
  assert.ok(
    lookup > capture,
    'capturing the window after the lookup lets a close+reopen resurrect the download',
  );
});

test('a fixed-length read stops at the declared byte count', async () => {
  // Reviewer reproduction: the length was computed from a 10-byte file, the file
  // was appended before the reader finished, and 22 bytes came out.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-diag-len-'));
  try {
    const file = path.join(root, 'growing.log');
    fs.writeFileSync(file, 'a'.repeat(10));
    const declared = 10;
    fs.appendFileSync(file, 'b'.repeat(12));
    const { body } = await readLogSlice(file, { end: declared - 1 });
    assert.equal(body.length, declared);
    assert.equal(body.toString('utf8'), 'a'.repeat(10));
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

test('a log that grows mid-download never exceeds Content-Length', async (t) => {
  const fixture = seedFixture(t);
  const { base, gate, page } = await startServer(t, { roots: fixture.roots });
  gate.open();
  page.value = true;

  const response = await fetch(`${base}/api/diag/logs/workbench-server-observability.jsonl`);
  const declared = Number(response.headers.get('content-length'));
  // Append while the body is being read, exactly like a live log.
  fs.appendFileSync(
    path.join(fixture.observability, 'workbench-server-observability.jsonl'),
    'appended line after the response started\n'.repeat(50),
  );
  const body = Buffer.from(await response.arrayBuffer());
  assert.equal(body.length, declared);
});

// ---------------------------------------------------------------------------
// Review round 2: the LAN operator sign-in the group settings reuse must answer
// ---------------------------------------------------------------------------
//
// Deleting the ticket machinery also deleted the helper this route called, so a
// configured deployment's sign-in answered 500 instead of signing anyone in.
// These spin the real router; only the socket is dressed as a direct LAN caller
// over HTTPS, because a plain test client cannot present a TLS session.

async function lanSignInFixture(t, sessions) {
  const gate = createDiagLogsGate({ roots: [], now: () => 0 });
  const app = express();
  app.use((request, _response, next) => {
    // Newer Node exposes remoteAddress as a getter, so shadow it on the socket.
    Object.defineProperty(request.socket, 'remoteAddress', { value: '192.168.77.50', configurable: true });
    Object.defineProperty(request.socket, 'encrypted', { value: true, configurable: true });
    next();
  });
  app.use('/api/diag', createDiagLogsRouter({ gate, operatorSessions: sessions }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('the LAN sign-in route signs a direct LAN caller in instead of throwing', async (t) => {
  const secret = 'a-long-enough-operator-passphrase';
  const base = await lanSignInFixture(t, new OperatorSessions({ secret, now: () => 0 }));

  const accepted = await fetch(`${base}/api/diag/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ secret }),
  });
  assert.equal(accepted.status, 200);
  assert.match(String(accepted.headers.get('set-cookie')), /Path=\/;/u);
  assert.equal((await accepted.json()).operator.authenticated, true);

  const rejected = await fetch(`${base}/api/diag/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ secret: 'not-the-passphrase' }),
  });
  assert.equal(rejected.status, 401);
  assert.equal((await rejected.json()).error, 'operator_login_rejected');

  const signedOut = await fetch(`${base}/api/diag/session`, { method: 'DELETE' });
  assert.equal(signedOut.status, 200);
});

test('a deployment without a LAN passphrase says so, not 500', async (t) => {
  const base = await lanSignInFixture(t, new OperatorSessions({ secret: '' }));
  const response = await fetch(`${base}/api/diag/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ secret: 'anything' }),
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, 'operator_login_unavailable');
});
