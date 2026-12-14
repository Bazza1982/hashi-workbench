import test from 'node:test';
import assert from 'node:assert/strict';
import { StandaloneDesktopWorker, classifyProbeError, parseProbeResult, MAX_LINE } from './standalone_desktop_worker.js';

const flush = () => new Promise(resolve => setImmediate(resolve));

// F14: the classification and payload parsing are pure functions so they run
// on any platform (Ubuntu CI included) without the Windows-only probe guard.
test('classifyProbeError maps every probe failure class to a distinct client error', () => {
  const cases = [
    [{ code: 'ENOENT' }, 'desktop_runtime_unavailable'],
    [{ code: 4 }, 'desktop_not_logged_in'],
    [{ code: 5 }, 'desktop_no_active_session'],
    [{ code: 6 }, 'desktop_probe_failed'],
    [{ code: 2 }, 'desktop_secure_host_unavailable'],
    [{ code: 3 }, 'desktop_secure_host_unavailable'],
    [{}, 'desktop_initialization_failed'],                       // timeout / malformed output / shape error
    [undefined, 'desktop_initialization_failed'],
  ];
  for (const [error, code] of cases) {
    assert.equal(classifyProbeError(error).code, code);
  }
});

test('parseProbeResult accepts a valid payload and rejects malformed / wrong-shape payloads', () => {
  const runtime = { system: true };
  const good = '{"session_id":1,"user_sid":"S-1-5-21-1000000000-2000000000-3000000000-1000","is_system":true}';
  const parsed = parseProbeResult(good, runtime);
  assert.equal(parsed.session_id, 1);
  assert.equal(parsed.user_sid, 'S-1-5-21-1000000000-2000000000-3000000000-1000');
  assert.equal(parsed.is_system, true);
  assert.equal(parsed.runtime, runtime);

  assert.throws(() => parseProbeResult('not-json', runtime), /desktop_invalid_probe_payload/);
  assert.throws(() => parseProbeResult('{"session_id":-1,"user_sid":"S-1-5-18","is_system":true}', runtime), /desktop_invalid_probe_payload/);
  assert.throws(() => parseProbeResult('{"session_id":1,"user_sid":"bogus","is_system":true}', runtime), /desktop_invalid_probe_payload/);
  assert.throws(() => parseProbeResult('{"session_id":1,"user_sid":"S-1-5-18","is_system":false}', runtime), /desktop_invalid_probe_payload/);
});

test('an unattended console is a probe target, and only SYSTEM may report it', () => {
  const parsed = parseProbeResult('{"session_id":1,"user_sid":"pre-logon","is_system":true}', { system: true });
  assert.equal(parsed.user_sid, 'pre-logon');
  assert.equal(parsed.is_system, true);
  // Nobody signed in is attested by the SYSTEM host only: a user-context probe
  // must never claim an unattended console.
  assert.throws(() => parseProbeResult('{"session_id":1,"user_sid":"pre-logon","is_system":false}', { system: false }),
    /desktop_invalid_probe_payload/);
});

if (process.platform !== 'win32') {
  test('probe rejects non-Windows platforms before touching the runtime', async () => {
    const worker = new StandaloneDesktopWorker({ systemCheck: async () => false });
    await assert.rejects(worker.probe(), { code: 'desktop_platform_unsupported' });
  });
}

// F94: a single slow request must not tear down the whole worker.
test('a single slow request times out without tearing down the whole worker', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const worker = new StandaloneDesktopWorker({ systemCheck: async () => false });
  worker.start = async () => {};
  worker.closed = false;
  worker.child = { stdin: { writable: true, write: () => {} } };
  worker.pending = new Map();
  let failedCalled = false;
  worker.failed = () => { failedCalled = true; worker.closed = true; };

  const pending = worker.invoke({}, 'desktop_capture', {}, 'actor', 'session');
  await flush();
  assert.equal(worker.pending.size, 1);

  t.mock.timers.tick(6500);
  await assert.rejects(pending, { message: 'desktop_outcome_unknown' });
  assert.equal(failedCalled, false, 'one timed-out request must not reject every pending request');
  assert.equal(worker.closed, false);
  assert.equal(worker.pending.size, 0);
});

test('a timed-out request does not affect a concurrent request, and its late response is ignored', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const worker = new StandaloneDesktopWorker({ systemCheck: async () => false });
  worker.start = async () => {};
  worker.closed = false;
  const writes = [];
  worker.child = { stdin: { writable: true, write: buf => { writes.push(buf.toString()); } } };
  worker.pending = new Map();
  let failedCalled = false;
  worker.failed = () => { failedCalled = true; worker.closed = true; };

  const slow = worker.invoke({}, 'desktop_capture', {}, 'actor', 'session');
  const fast = worker.invoke({}, 'desktop_capture', {}, 'actor', 'session');
  await flush();
  assert.equal(worker.pending.size, 2);

  const slowId = JSON.parse(writes[0]).id;
  const fastId = JSON.parse(writes[1]).id;

  // The fast request completes normally before the slow one times out.
  worker.onData(JSON.stringify({ id: fastId, ok: true, result: { seq: 1 } }) + '\n');
  await fast;
  assert.equal(worker.pending.size, 1, 'only the slow request remains pending');

  t.mock.timers.tick(6500);
  await assert.rejects(slow, { message: 'desktop_outcome_unknown' });
  assert.equal(failedCalled, false);
  assert.equal(worker.pending.size, 0);

  // A response arriving after the timeout must be dropped, not re-reject or crash.
  assert.doesNotThrow(() => worker.onData(JSON.stringify({ id: slowId, ok: true, result: {} }) + '\n'));
  assert.equal(worker.pending.size, 0);
  assert.equal(failedCalled, false);
});

test('continuous timeouts do not grow the pending map past its bound', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const worker = new StandaloneDesktopWorker({ systemCheck: async () => false });
  worker.start = async () => {};
  worker.closed = false;
  worker.child = { stdin: { writable: true, write: () => {} } };
  worker.pending = new Map();
  worker.failed = () => { worker.closed = true; };

  // Several real rounds of fill -> time out -> refill. Each round must stay
  // bounded at 32, and each timed-out round must fully drain before the next,
  // so a stream of timeouts can never grow the in-flight work without bound.
  for (let round = 0; round < 3; round++) {
    const inFlight = [];
    for (let i = 0; i < 40; i++) {
      inFlight.push(worker.invoke({}, 'desktop_capture', {}, 'actor', 'session').catch(() => {}));
    }
    await flush();
    assert.equal(worker.pending.size, 32, `round ${round}: pending map stays bounded at 32`);
    await assert.rejects(worker.invoke({}, 'desktop_capture', {}, 'actor', 'session'), { message: 'desktop_worker_busy' });
    t.mock.timers.tick(6500);
    await flush();
    assert.equal(worker.pending.size, 0, `round ${round}: the timed-out round is fully cleared`);
    assert.equal(worker.closed, false, 'a run of timeouts must not tear down the worker');
    await Promise.all(inFlight);
  }
});

// F95: the transport bound must fit the frame cap, base64 and envelope included.
test('a full-HD frame survives the single-line worker transport', async () => {
  const worker = new StandaloneDesktopWorker({ systemCheck: async () => false });
  worker.start = async () => {};
  worker.closed = false;
  worker.child = { stdin: { writable: true, write: () => {} } };
  worker.pending = new Map();
  let failedCalled = false;
  worker.failed = () => { failedCalled = true; worker.closed = true; };

  const pending = worker.invoke({}, 'desktop_capture', {}, 'actor', 'session');
  await flush();
  const id = [...worker.pending.keys()][0];
  const jpeg = Buffer.alloc(1205968, 7);
  const line = JSON.stringify({ id, ok: true, result: {
    meta: { frame_id: 'frame-hd', view_revision: 'view-hd', width: 1920, height: 1080, age_ms: 0 },
    payload: jpeg.toString('base64') } }) + '\n';
  assert.ok(Buffer.byteLength(line) > 1024 * 1024, 'the frame really does outgrow the old one-megabyte line bound');
  assert.ok(line.length < MAX_LINE, 'and it still fits the transport the worker advertises');

  worker.onData(line);
  const result = await pending;
  assert.equal(failedCalled, false, 'a large frame is not a broken line');
  assert.equal(worker.closed, false);
  assert.equal(result.meta.width, 1920);
  assert.equal(Buffer.from(result.payload, 'base64').length, jpeg.length);
  assert.equal(worker.pending.size, 0);
});

test('prewarmed orphan cleanup is shared with launch and completes before supervisor spawn', async () => {
  let reapCalls = 0;
  let releaseReap;
  const order = [];
  const reapGate = new Promise(resolve => { releaseReap = resolve; });
  const fakeChild = () => ({
    pid: 4242, exitCode: null,
    stdin: { writable: true, write: () => {}, end: () => {} },
    stdout: { on: () => {} },
    once: () => {}, kill: () => {},
  });
  const worker = new StandaloneDesktopWorker({
    systemCheck: async () => true,
    reapOrphans: async () => {
      reapCalls += 1;
      order.push('reap:start');
      await reapGate;
      order.push('reap:done');
    },
    spawnProcess: (_cmd, args) => {
      order.push(args[0] === '--supervise' ? 'spawn:supervise' : 'spawn:worker');
      return fakeChild();
    },
  });

  // Simulate background prewarm started during probe().
  const prewarm = worker.reapOnce();
  const launching = worker.launch({
    session_id: 1, user_sid: 'S-1-5-21-1-2-3-1000',
    runtime: { system: true, host: 'C:\\fake\\host.exe', python: 'C:\\fake\\python.exe', source: 'C:\\fake\\src' },
  });
  await flush();
  assert.equal(reapCalls, 1, 'launch reuses the in-flight prewarm instead of re-running cleanup');
  assert.deepEqual(order, ['reap:start'], 'neither worker nor supervisor spawns before cleanup settles');

  releaseReap();
  await Promise.all([prewarm, launching]);
  assert.equal(reapCalls, 1);
  assert.deepEqual(order, ['reap:start', 'reap:done', 'spawn:worker', 'spawn:supervise']);

  // Non-SYSTEM launches never need session-1 supervisor orphan cleanup.
  let nonSystemReaps = 0;
  const userWorker = new StandaloneDesktopWorker({
    systemCheck: async () => false,
    reapOrphans: async () => { nonSystemReaps += 1; },
    spawnProcess: () => fakeChild(),
  });
  await userWorker.launch({
    session_id: 1, user_sid: 'S-1-5-21-1-2-3-1000',
    runtime: { system: false, host: 'C:\\fake\\host.exe', python: 'C:\\fake\\python.exe', source: 'C:\\fake\\src' },
  });
  assert.equal(nonSystemReaps, 0);
});
