import assert from 'node:assert/strict';
import test from 'node:test';
import { RemoteDesktopClient } from './remoteDesktopClient.js';

test('a single 503 frame failure is ignored: last frame kept, no error, polling continues', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const drain = () => new Promise(r => setImmediate(r));
  let frames = 0;
  const client = new RemoteDesktopClient(async operation => {
    if (operation === 'frame') {
      frames++;
      if (frames === 1) throw Object.assign(new Error('desktop_unavailable'), { status: 503, layer: 'worker', retryable: true });
      return { meta: { frame_id: 'frame-ok', view_revision: 'rev-1', age_ms: 0, next_poll_ms: 100 }, blob: null };
    }
    return { ok: true };
  }, () => {});
  try {
    client.state = { ...client.state, session: { session_id: 'session-a' },
      meta: { frame_id: 'frame-a', view_revision: 'rev-1', age_ms: 0, next_poll_ms: 100 },
      blob: { last: true }, receivedAt: performance.now() };
    await client.poll(client.epoch);
    assert.equal(client.state.session?.session_id, 'session-a');
    assert.equal(client.state.blob && client.state.blob.last, true);
    assert.equal(client.state.meta.frame_id, 'frame-a');
    assert.equal(client.state.inputPaused, false);
    assert.equal(client.state.error, '');
    t.mock.timers.tick(1000);
    await drain();
    assert.equal(frames, 2);
    assert.equal(client.state.error, '');
    assert.equal(client.state.meta.frame_id, 'frame-ok');
  } finally { client.dispose(); }
});

test('a non-retryable desktop_unavailable keeps the session, the lease and the last picture', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const drain = () => new Promise(r => setImmediate(r));
  const operations = [];
  let frames = 0;
  const client = new RemoteDesktopClient(async (operation, value) => {
    operations.push([operation, value?.mode || '']);
    if (operation === 'frame') {
      frames++;
      if (frames === 1) throw Object.assign(new Error('desktop_unavailable'), { status: 503, layer: 'hashi', retryable: false });
      return { meta: { frame_id: 'frame-b', view_revision: 'rev-1', age_ms: 0, next_poll_ms: 100 }, blob: null };
    }
    if (operation === 'control' && value?.mode === 'acquire') return { lease_id: 'lease-a', controlling: true };
    if (operation === 'control' && value?.mode === 'heartbeat') return { controlling: true };
    if (operation === 'targets') return { targets: [{ capability_id: 'cap-a', instance_id: 'HASHI3' }] };
    if (operation === 'open') return { session_id: 'session-b', displays: [{ id: 'display-b' }] };
    if (operation === 'close') return { ok: true };
    return { ok: true };
  }, () => {});
  try {
    client.state = { ...client.state, session: { session_id: 'session-a' },
      meta: { frame_id: 'frame-a', view_revision: 'rev-1', age_ms: 0, next_poll_ms: 100 },
      blob: { last: true }, receivedAt: performance.now() };
    await client.acquire();
    await client.poll(client.epoch);
    assert.equal(client.state.session?.session_id, 'session-a', 'one failed capture never replaces the session');
    assert.equal(client.lease, 'lease-a', 'the lease survives it');
    assert.equal(client.state.controlling, true);
    assert.equal(client.state.blob?.last, true, 'the last picture stays on screen');
    assert.equal(client.state.inputPaused, false);
    assert.equal(client.state.error, '');
    assert.equal(operations.some(([operation]) => operation === 'targets' || operation === 'close'), false,
      'no rediscovery and no session close');
    t.mock.timers.tick(1000); await drain();
    assert.equal(frames, 2, 'the next round asks again');
    assert.equal(client.state.meta.frame_id, 'frame-b');
  } finally { client.dispose(); }
});

test('a connection identity change still uses rediscovery even when flagged retryable', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const drain = () => new Promise(r => setImmediate(r));
  let targetsCalls = 0;
  const client = new RemoteDesktopClient(async operation => {
    if (operation === 'frame') throw Object.assign(new Error('desktop_connection_changed'), { status: 409, layer: 'workbench', retryable: true });
    if (operation === 'targets') { targetsCalls++; return { targets: [{ capability_id: 'cap-a', instance_id: 'HASHI3' }] }; }
    if (operation === 'open') return { session_id: 'session-b', displays: [{ id: 'display-b' }] };
    if (operation === 'view') return { ok: true };
    return { ok: true };
  }, () => {});
  try {
    client.state = { ...client.state, session: { session_id: 'session-a' }, receivedAt: performance.now() };
    await client.poll(client.epoch);
    assert.equal(client.state.session, null);
    t.mock.timers.tick(1);
    for (let i = 0; i < 10; i++) await drain();
    assert.equal(targetsCalls, 1);
  } finally { client.dispose(); }
});

test('a permanently unsupported platform does not schedule recurring discovery', async () => {
  let targetsCalls = 0;
  const client = new RemoteDesktopClient(async operation => {
    if (operation === 'targets') {
      targetsCalls++;
      throw Object.assign(new Error('desktop_platform_unsupported'), { status: 501, retryable: true });
    }
    return { ok: true };
  }, () => {});
  try {
    await client.discover();
    assert.equal(targetsCalls, 1);
    assert.equal(client.state.error, 'desktop_platform_unsupported');
    assert.ok(!client.discoveryTimer);
    await new Promise(r => setTimeout(r, 30));
    assert.equal(targetsCalls, 1);
  } finally { client.dispose(); }
});

test('explicit reconnect revalidates the cached binding immediately', async () => {
  const bodies = [];
  const client = new RemoteDesktopClient(async (operation, value) => {
    bodies.push([operation, value]);
    if (operation === 'targets') return { targets: [{ capability_id: 'cap-a', instance_id: 'HASHI3' }] };
    if (operation === 'open') return { session_id: 'session-a', displays: [{ id: 'display-a' }] };
    return { ok: true };
  }, () => {});
  try {
    await client.discover();
    await client.reconnect();
    const targetsCalls = bodies.filter(([op]) => op === 'targets');
    assert.equal(targetsCalls.length, 2);
    assert.equal(targetsCalls[1][1]?.revalidate, true);
  } finally { client.dispose(); }
});

test('sendText rejects concurrent duplicate calls, excludes uncertain chunk from unsent, and stops on reconnect', async () => {
  let currentSession = 's1';
  let currentLease = 'l1';
  let inFlightReject = null;
  const sent = [];
  const client = new RemoteDesktopClient(async (operation, value) => {
    if (operation === 'targets') return { targets: [{ capability_id: 'cap-a', instance_id: 'NP2' }] };
    if (operation === 'open') return { session_id: currentSession, displays: [{ id: 'd1' }] };
    if (operation === 'view') return { ok: true };
    if (operation === 'frame') return { meta: { frame_id: 'f1', view_revision: 'v1', width: 800, height: 600, age_ms: 0, next_poll_ms: 500 }, blob: null };
    if (operation === 'control') return { ok: true, controlling: value.mode !== 'release', lease_id: currentLease };
    if (operation === 'input') {
      sent.push({ session_id: value.session_id, lease_id: value.lease_id, text: value.event.text, seq: value.event.seq });
      if (value.event.seq === 2 && inFlightReject) {
        return await new Promise((_resolve, reject) => { inFlightReject = reject; });
      }
      return { ok: true, seq: value.event.seq, injected: true };
    }
    return { ok: true };
  }, () => {});
  try {
    await client.discover();
    await client.acquire();
    // 3 chunks of 4096 chars each
    const c1 = 'A'.repeat(4096), c2 = 'B'.repeat(4096), c3 = 'C'.repeat(10);
    const fullText = c1 + c2 + c3;
    inFlightReject = () => {};
    const pendingSend = client.sendText(fullText);
    // Concurrent duplicate call must be rejected immediately
    const duplicate = await client.sendText('extra');
    assert.equal(duplicate.status, 'rejected');

    // Wait for chunk 1 to confirm and chunk 2 to enter in-flight
    await new Promise(r => setTimeout(r, 20));
    assert.equal(sent.length, 2);
    assert.equal(sent[0].lease_id, 'l1');

    // Reconnect while chunk 2 is in-flight, then fail chunk 2 as unknown
    currentSession = 's2';
    currentLease = 'l2';
    await client.reconnect();
    await client.acquire();
    inFlightReject(new Error('desktop_outcome_unknown'));

    const receipt = await pendingSend;
    assert.equal(receipt.confirmed, 1);
    assert.equal(receipt.status, 'partial');
    assert.equal(receipt.uncertain, c2);
    assert.equal(receipt.unsent, c3);
    // Chunk 3 must NEVER be sent to the new session s2/l2
    assert.equal(sent.some(entry => entry.session_id === 's2' || entry.lease_id === 'l2'), false);
    // The stale queue error from s1/l1 must NOT release the new lease l2 or set error on s2
    assert.equal(client.lease, 'l2');
    assert.equal(client.state.controlling, true);
    assert.equal(client.state.error, '');
  } finally { client.dispose(); }
});

test('lost receipt after remote move execution replays same seq idempotently and next click succeeds', async () => {
  let releases = 0;
  let lastSeq = 0;
  const results = new Map();
  const attempts = [];
  let dropFirstMoveReceipt = true;
  const client = new RemoteDesktopClient(async (operation, value) => {
    if (operation === 'control' && value.mode === 'acquire') return { ok: true, controlling: true, lease_id: 'lease-m' };
    if (operation === 'control' && value.mode === 'release') { releases++; return { ok: true, controlling: false }; }
    if (operation === 'control' && value.mode === 'heartbeat') return { ok: true, controlling: true };
    if (operation === 'input') {
      const ev = value.event;
      const digest = JSON.stringify(ev);
      attempts.push({ seq: ev.seq, kind: ev.kind, x: ev.x, y: ev.y });
      // Simulate real server idempotency cache (session.py:499-503):
      if (results.has(ev.seq)) {
        const prev = results.get(ev.seq);
        if (prev.digest !== digest) throw Object.assign(new Error('desktop_input_conflict'), { status: 409 });
        return prev.receipt;
      }
      if (ev.seq !== lastSeq + 1) throw Object.assign(new Error('desktop_input_out_of_order'), { status: 409 });
      lastSeq = ev.seq;
      const receipt = { ok: true, seq: ev.seq, injected: true };
      results.set(ev.seq, { digest, receipt });
      if (ev.kind === 'move' && dropFirstMoveReceipt) {
        dropFirstMoveReceipt = false;
        throw Object.assign(new Error('desktop_outcome_unknown'), { status: 502, layer: 'transport', retryable: false });
      }
      return receipt;
    }
    if (operation === 'frame') return { meta: { frame_id: 'f2', view_revision: 'v1', width: 800, height: 600, age_ms: 0, next_poll_ms: 500 }, blob: null };
    return { ok: true };
  }, () => {});
  try {
    client.state = { ...client.state, session: { session_id: 's1' }, meta: { frame_id: 'f1', view_revision: 'v1', width: 800, height: 600, age_ms: 0, next_poll_ms: 500 }, receivedAt: performance.now() };
    await client.acquire();
    client.input({ kind: 'move', x: 0.5, y: 0.5 });
    client.flushMove();
    const clickOutcome = await new Promise(resolve => {
      client.input({ kind: 'down', button: 'left', x: 0.5, y: 0.5 }, resolve);
    });
    assert.equal(clickOutcome, 'confirmed');
    assert.equal(releases, 0);
    assert.equal(client.state.controlling, true);
    assert.equal(client.lease, 'lease-m');
    assert.deepEqual(attempts, [
      { seq: 1, kind: 'move', x: 0.5, y: 0.5 },
      { seq: 1, kind: 'move', x: 0.5, y: 0.5 },
      { seq: 2, kind: 'down', x: 0.5, y: 0.5 },
    ]);
  } finally { client.dispose(); }
});

test('createRemoteDesktopApi marks idempotent heartbeat 502 and network failures as retryable', async () => {
  const { createRemoteDesktopApi } = await import('./remoteDesktopApi.js');
  const api502 = createRemoteDesktopApi({
    connectionId: 'local-desktop',
    fetchImpl: async () => new Response('<html>502 Bad Gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } }),
  });
  await assert.rejects(
    api502('control', { session_id: 's1', mode: 'heartbeat', lease_id: 'l1' }),
    err => err.message === 'desktop_upstream_invalid' && err.retryable === true,
  );
  const apiNet = createRemoteDesktopApi({
    connectionId: 'local-desktop',
    fetchImpl: async () => { throw new TypeError('network down'); },
  });
  await assert.rejects(
    apiNet('control', { session_id: 's1', mode: 'heartbeat', lease_id: 'l1' }),
    err => err.message === 'desktop_connection_unavailable' && err.retryable === true,
  );
});

test('repeated capture failures pause stale input and a new picture restores it', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let broken = false;
  const inputs = [];
  const client = new RemoteDesktopClient(async (op, args) => {
    if (op === 'frame') {
      if (broken) throw Object.assign(new Error('desktop_secure_host_unavailable'), { status: 503 });
      return { meta:{frame_id:'fresh', view_revision:'v', age_ms:0}, blob:{ fresh:true } };
    }
    if (op === 'control') return { lease_id:'lease', controlling:true };
    if (op === 'input') { inputs.push(args.event); return { seq:args.event.seq, injected:true }; }
    return {};
  }, () => {});
  try {
    client.state = { ...client.state, session:{ session_id:'a' } };
    await client.poll(client.epoch);
    await client.acquire();
    broken = true;
    for (let i = 0; i < 3; i++) await client.poll(client.epoch);
    assert.equal(client.state.inputPaused, true);
    assert.equal(client.state.error, 'desktop_capture_failed');
    assert.equal(client.input({kind:'down', button:'left'}), false);
    assert.equal(inputs.length, 0);
    await client.acceptFrame({meta:client.state.meta, visible:false, blob:null}, client.epoch);
    assert.equal(client.state.inputPaused, true, 'an unchanged receipt cannot unlock a stale picture');
    broken = false;
    await client.poll(client.epoch);
    assert.equal(client.state.error, '');
    assert.equal(client.input({kind:'down', button:'left'}), true);
    assert.equal(inputs.length, 1);
  } finally { client.dispose(); }
});

test('a switch during probe keeps forcing discovery until the current console answers', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] });
  const probes = [];
  const client = new RemoteDesktopClient(async (op, args) => {
    if (op === 'targets') {
      probes.push(args.revalidate);
      if (probes.length === 1) throw Object.assign(new Error('desktop_no_active_session'), { retryable:true });
      return { targets:[] };
    }
    if (op === 'frame') throw new Error('desktop_session_expired');
    return {};
  }, () => {});
  try {
    client.state.session = {session_id:'old'};
    await client.poll(client.epoch);
    for (const ms of [1, 1100]) {
      t.mock.timers.tick(ms);
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.deepEqual(probes, [true, true]);
  } finally { client.dispose(); }
});

test('capture pause rejects unsent input while the in-flight event and cleanups finish in order', async () => {
  const sent = [], receipts = [];
  let finish;
  const client = new RemoteDesktopClient(async (op, args) => {
    if (op === 'control') return { controlling:true, lease_id:'lease' };
    if (op !== 'input') return {};
    const { seq, kind } = args.event;
    sent.push([seq, kind]);
    if (seq === 1) await new Promise(resolve => { finish = resolve; });
    return { seq, injected:true };
  }, () => {});
  try {
    client.state.session = { session_id:'session' };
    await client.acquire();
    for (const kind of ['down','text','up','key_down','key_up','wheel','reset','move']) {
      client.input({ kind }, outcome => receipts.push([kind, outcome]));
    }
    client.pauseCapture(new Error('desktop_capture_failed'));
    assert.deepEqual([...receipts].sort(), ['key_down','move','text','wheel'].map(kind => [kind,'rejected']));
    assert.deepEqual(sent, [[1,'down']]);
    finish();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(sent, [[1,'down'],[2,'up'],[3,'key_up'],[4,'reset']]);
    assert.deepEqual(receipts.slice(4), sent.map(([,kind]) => [kind,'confirmed']));
    await client.acceptFrame({ meta:{frame_id:'new',view_revision:'v',age_ms:0}, blob:{} }, client.epoch);
    assert.equal(client.input({kind:'down'}), true);
    assert.deepEqual(sent.at(-1), [5,'down']);
  } finally { client.dispose(); }
});

test('capture pause cancels a delayed move retry without guessing the first outcome', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] });
  const outcomes = [];
  let attempts = 0;
  const client = new RemoteDesktopClient(async op => {
    if (op === 'control') return { lease_id:'lease', controlling:true };
    if (op === 'input') { attempts++; throw new Error('desktop_outcome_unknown'); }
    return {};
  }, () => {});
  try {
    client.state.session = { session_id:'session' };
    await client.acquire();
    client.input({kind:'move', x:0.5, y:0.5}, value => outcomes.push(value));
    client.flushMove();
    await new Promise(resolve => setImmediate(resolve));
    client.pauseCapture(new Error('desktop_capture_failed'));
    t.mock.timers.tick(150);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attempts, 1);
    assert.deepEqual(outcomes, ['unknown']);
  } finally { client.dispose(); }
});

test('capture pause survives release, lease expiry and reacquisition until a fresh picture', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] });
  const inputs = [];
  const client = new RemoteDesktopClient(async (op, args) => {
    if (op === 'control') return { controlling:args.mode === 'acquire', lease_id:'lease' };
    if (op === 'frame') return { meta:{frame_id:'old',view_revision:'v',age_ms:0}, visible:false };
    if (op === 'input') { inputs.push(args.event.frame_id); return { seq:args.event.seq, injected:true }; }
    return {};
  }, () => {});
  try {
    client.state.session = {session_id:'session'};
    await client.acquire();
    client.pauseCapture(new Error('desktop_capture_failed'));
    await client.release();
    assert.equal(client.state.inputPaused, true);
    await client.acquire();
    assert.equal(client.input({kind:'down'}), false);
    t.mock.timers.tick(2000);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(client.state.controlling, false);
    assert.equal(client.state.inputPaused, true);
    await client.acquire();
    assert.equal(client.state.controlling, true);
    assert.equal(client.input({kind:'key_down', key:'Enter'}), false);
    await client.acceptFrame({ meta:{frame_id:'new',view_revision:'v',age_ms:0}, blob:{} }, client.epoch);
    assert.equal(client.input({kind:'down'}), true);
    assert.deepEqual(inputs, ['new']);
    client.pauseCapture(new Error('desktop_capture_failed'));
    await client.disconnect();
    assert.equal(client.state.inputPaused, false);
  } finally { client.dispose(); }
});

test('HTTP decode failure downgrades the engine but only a full picture ends capture pause', async () => {
  const { createRemoteDesktopApi } = await import('./remoteDesktopApi.js');
  const requests = [];
  const meta = { frame_id:'old', view_revision:'v', width:16, height:16, age_ms:0 };
  const api = createRemoteDesktopApi({
    connectionId:'local-desktop', clientId:'test',
    videoDecoderFactory:() => ({ reason:'decode_failed', async decode() { return null; } }),
    fetchImpl:async (_, init) => {
      const body = JSON.parse(init.body);
      if (body.operation !== 'frame') return Response.json({ok:true});
      requests.push(body);
      const first = requests.length === 1;
      const info = first ? { ...meta, frame_id:'broken', engine:{engine:'gpu_video'} } : { ...meta, frame_id:'new' };
      return new Response(new Uint8Array([1,2,3]), { headers:{
        'Content-Type':first ? 'video/h264' : 'image/jpeg', 'X-Desktop-Meta':JSON.stringify(info),
      } });
    },
  });
  const client = new RemoteDesktopClient(api, () => {});
  try {
    client.state.session = {session_id:'session'};
    const previous = new Blob(['previous']);
    await client.acceptFrame({meta, blob:previous}, client.epoch);
    const receivedAt = client.state.receivedAt;
    client.applyEngine('gpu_video');
    client.pauseCapture(new Error('desktop_capture_failed'));
    await client.poll(client.epoch);
    assert.equal(requests[0].engine_mode, 'gpu_video');
    assert.equal(client.state.engine, 'turbo_tiles');
    assert.equal(client.state.inputPaused, true);
    assert.equal(client.state.meta.frame_id, 'old');
    assert.equal(client.state.gpuFallbackReason, 'decode_failed');
    assert.equal(client.state.receivedAt, receivedAt);
    assert.equal(client.state.blob, previous);
    assert.equal(client.state.error, 'desktop_capture_failed');
    await client.poll(client.epoch);
    assert.equal(requests[1].engine_mode, 'turbo_tiles');
    assert.equal(requests[1].after_frame, '');
    assert.equal(client.state.meta.frame_id, 'new');
    assert.equal(client.state.inputPaused, false);
    assert.equal(client.state.error, '');
  } finally { client.dispose(); }
});
