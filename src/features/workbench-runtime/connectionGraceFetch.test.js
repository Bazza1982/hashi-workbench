import assert from 'node:assert/strict';
import test from 'node:test';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';

import {
  DEFAULT_CONNECTION_GRACE_MS,
  boundedConnectionGraceMs,
  connectionRetryDelay,
  endpointCircuitKey,
  installConnectionGraceFetch,
  nextConnectionState,
} from './connectionGraceFetch.js';

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
}

function target() {
  const values = new Map();
  return {
    location: { origin: 'http://workbench.test' },
    localStorage: { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)) },
    fetch: null,
  };
}


async function pendingRecoveryFixture(t, { offlineRead = true, probe, chat } = {}) {
  let at = Date.parse('2026-10-29T00:00:00.000Z');
  let nextTimer = 0;
  const timers = new Map();
  const host = target();
  host.localStorage.setItem('workbench-offline-read-enabled-v1', offlineRead ? '1' : '0');
  host.setTimeout = (callback, delay) => {
    assert.ok(delay > 0, 'recovery must not spin at zero delay');
    const id = ++nextTimer;
    timers.set(id, { callback, delay });
    return id;
  };
  host.clearTimeout = id => timers.delete(id);
  let connection = 'a';
  const probes = [];
  const attempts = [];
  const fetchImpl = async (input, init = {}) => {
    const path = new URL(String(input), host.location.origin).pathname;
    if (path === '/api/system') {
      probes.push(at);
      return probe ? probe(probes.length) : json({ bridge: { online: true } });
    }
    if (path === '/api/hashi/connections/b/select') {
      connection = 'b';
      return json({ hashi: { active_connection: connection } });
    }
    if (path === '/api/config') return json({ hashi: { active_connection: connection }, agents: [] });
    if (path === '/api/chat') {
      attempts.push(init.body);
      return chat ? chat(attempts.length, init.body, at) : json({ ok: true }, attempts.length === 1 ? 502 : 202);
    }
    throw new Error('unexpected ' + path);
  };
  const grace = installConnectionGraceFetch({ target: host, fetchImpl, now: () => at });
  t.after(() => grace.uninstall());
  await host.fetch('/api/system');
  await host.fetch('/api/config');
  assert.equal(timers.size, 0, 'healthy idle connections need no recovery timer');
  const body = new FormData();
  body.append('text', 'pending recovery');
  body.append('idempotency_key', 'pending-recovery-key');
  body.append('originated_at', new Date(at).toISOString());
  body.append('source_message_id', 'pending-recovery-source');
  const controller = new AbortController();
  const queued = await host.fetch('/api/chat', { method: 'POST', body, signal: controller.signal });
  assert.equal((await queued.json()).queued, true);
  return {
    host, grace, timers, probes, attempts, controller, body,
    async fire({ settle = true } = {}) {
      assert.equal(timers.size, 1, 'exactly one pending-send wake-up is owned');
      const [id, { callback, delay }] = timers.entries().next().value;
      timers.delete(id);
      at += delay;
      await callback();
      if (settle) await new Promise(resolve => setImmediate(resolve));
      return delay;
    },
    async switchConnection() {
      await host.fetch('/api/hashi/connections/b/select', { method: 'POST' });
    },
  };
}

test('connection grace is bounded and missing storage really defaults to fifteen seconds', () => {
  assert.equal(boundedConnectionGraceMs('15000'), 15_000);
  assert.equal(boundedConnectionGraceMs(null), DEFAULT_CONNECTION_GRACE_MS);
  assert.equal(boundedConnectionGraceMs(undefined), DEFAULT_CONNECTION_GRACE_MS);
  assert.equal(boundedConnectionGraceMs(''), DEFAULT_CONNECTION_GRACE_MS);
  assert.equal(boundedConnectionGraceMs(-1), 0);
  assert.equal(boundedConnectionGraceMs(999_999), 300_000);
  assert.equal(boundedConnectionGraceMs('bad'), DEFAULT_CONNECTION_GRACE_MS);

  const host = target();
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: async () => json({ bridge: { online: true } }) });
  assert.equal(grace.getState().graceMs, DEFAULT_CONNECTION_GRACE_MS);
  grace.uninstall();

  let state = nextConnectionState({}, { ok: true, at: 1_000, graceMs: 15_000 });
  state = nextConnectionState(state, { ok: false, at: 2_000, graceMs: 15_000 });
  assert.equal(state.status, 'degraded');
  assert.equal(state.sinceMs, 0);
  state = nextConnectionState(state, { ok: false, at: 16_999, graceMs: 15_000 });
  assert.equal(state.status, 'degraded');
  state = nextConnectionState(state, { ok: false, at: 17_000, graceMs: 15_000 });
  assert.equal(state.status, 'offline');
  assert.deepEqual([1, 2, 3, 4, 99].map(connectionRetryDelay), [2_000, 5_000, 15_000, 30_000, 30_000]);
});

test('a transient bridge failure serves the last healthy system as degraded, then exposes offline after grace', async () => {
  let now = 1_000;
  let systemOnline = true;
  const calls = [];
  const fake = async (input) => {
    const path = new URL(String(input), 'http://workbench.test').pathname;
    calls.push(path);
    if (path === '/api/system') return json({ bridge: { online: systemOnline } });
    if (path === '/api/config') return json({ hashi: { active_connection: 'a' }, agents: [{ id: 'agent', online: systemOnline }] });
    if (path === '/api/sessions') return json({ sessions: {} });
    throw new Error(`unexpected ${path}`);
  };
  const host = target();
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake, now: () => now, graceMs: 15_000 });

  assert.equal((await (await host.fetch('/api/system')).json()).bridge.connection_status, 'online');
  await host.fetch('/api/config');
  systemOnline = false;
  now = 2_000;
  const degraded = await (await host.fetch('/api/system')).json();
  assert.equal(degraded.bridge.online, true);
  assert.equal(degraded.bridge.connection_status, 'degraded');
  const config = await (await host.fetch('/api/config')).json();
  assert.equal(config.agents[0].online, true);

  now = 17_000;
  const offline = await (await host.fetch('/api/system')).json();
  assert.equal(offline.bridge.online, false);
  assert.equal(offline.bridge.connection_status, 'offline');
  assert.equal(grace.getState().status, 'offline');
  grace.uninstall();
});

test('degraded chat sends are queued and replayed only after system recovery', async () => {
  let now = 1_000;
  let systemOnline = true;
  const sent = [];
  const fake = async (input, init = {}) => {
    const path = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test').pathname;
    if (path === '/api/system') return json({ bridge: { online: systemOnline } });
    if (path === '/api/config') return json({ hashi: { active_connection: 'a' }, agents: [{ id: 'agent', online: systemOnline }] });
    if (path === '/api/chat') { sent.push(init.body); return json({ ok: true, request_id: 'server-request' }); }
    throw new Error(`unexpected ${path}`);
  };
  const host = target();
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake, now: () => now, graceMs: 15_000 });
  await host.fetch('/api/system');
  await host.fetch('/api/config');

  systemOnline = false;
  now = 2_000;
  await host.fetch('/api/system');
  const body = new FormData();
  body.append('text', 'hello');
  body.append('idempotency_key', 'same-key');
  body.append('originated_at', '2026-10-16T00:00:00.000Z');
  body.append('source_message_id', 'optimistic-original');
  const queued = await host.fetch('/api/chat', { method: 'POST', body });
  assert.equal(queued.status, 202);
  const queuedBody = await queued.json();
  assert.equal(queuedBody.queued, true);
  assert.ok(queuedBody.queue_id);
  assert.equal(grace.pendingCount(), 1);
  assert.equal(sent.length, 0);

  systemOnline = true;
  now = 4_000;
  await host.fetch('/api/system');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].get('idempotency_key'), 'same-key');
  assert.equal(sent[0].get('originated_at'), '2026-10-16T00:00:00.000Z');
  assert.equal(sent[0].get('source_message_id'), 'optimistic-original');
  assert.equal(grace.pendingCount(), 0);
  grace.uninstall();
});

test('a first retryable chat response enters the grace queue with offline reading enabled', async () => {
  let now = 1_000;
  let chatAttempts = 0;
  const sent = [];
  const projected = [];
  const fake = async (input, init = {}) => {
    const path = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test').pathname;
    if (path === '/api/system') return json({ bridge: { online: true } });
    if (path === '/api/config') {
      return json({ hashi: { active_connection: 'a' }, agents: [{ id: 'agent', online: true }] });
    }
    if (path === '/api/chat') {
      chatAttempts += 1;
      sent.push(init.body);
      if (chatAttempts === 1) return json({ ok: false, error_code: 'upstream_unavailable' }, 502);
      return json({ ok: true, request_id: 'accepted-after-jitter' }, 202);
    }
    throw new Error(`unexpected ${path}`);
  };
  const host = target();
  host.localStorage.setItem('workbench-offline-read-enabled-v1', '1');
  host.CustomEvent = class CustomEvent {
    constructor(type, options = {}) { this.type = type; this.detail = options.detail; }
  };
  host.dispatchEvent = (event) => { projected.push(event); return true; };
  const grace = installConnectionGraceFetch({
    target: host,
    fetchImpl: fake,
    now: () => now,
    graceMs: 15_000,
  });
  await host.fetch('/api/system');
  await host.fetch('/api/config');

  const body = new FormData();
  body.append('text', 'survive a short gateway gap');
  body.append('idempotency_key', 'stable-jitter-key');
  body.append('originated_at', '2026-10-27T09:21:12.127Z');
  body.append('source_message_id', 'optimistic-jitter');
  const queued = await host.fetch('/api/chat', { method: 'POST', body });

  assert.equal(queued.status, 202);
  assert.equal((await queued.json()).queued, true);
  assert.equal(grace.getState().status, 'degraded');
  assert.equal(grace.pendingCount(), 1);

  now = 3_000;
  await host.fetch('/api/system');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(chatAttempts, 2);
  assert.equal(sent[1].get('idempotency_key'), 'stable-jitter-key');
  assert.equal(sent[1].get('originated_at'), '2026-10-27T09:21:12.127Z');
  assert.equal(sent[1].get('source_message_id'), 'optimistic-jitter');
  assert.equal(grace.pendingCount(), 0);
  assert.equal(projected.at(-1)?.detail?.delivery?.request_id, 'accepted-after-jitter');
  grace.uninstall();
});

test('a first chat transport error preserves message identity with offline reading enabled', async () => {
  let now = 1_000;
  let chatAttempts = 0;
  const sent = [];
  const fake = async (input, init = {}) => {
    const path = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test').pathname;
    if (path === '/api/system') return json({ bridge: { online: true } });
    if (path === '/api/config') return json({ hashi: { active_connection: 'a' }, agents: [] });
    if (path === '/api/chat') {
      chatAttempts += 1;
      sent.push(init.body);
      if (chatAttempts === 1) throw new TypeError('fetch failed');
      return json({ ok: true, request_id: 'accepted-after-transport-jitter' }, 202);
    }
    throw new Error(`unexpected ${path}`);
  };
  const host = target();
  host.localStorage.setItem('workbench-offline-read-enabled-v1', '1');
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake, now: () => now });
  await host.fetch('/api/system');
  await host.fetch('/api/config');

  const body = new FormData();
  body.append('text', 'preserve identity after transport jitter');
  body.append('idempotency_key', 'stable-transport-key');
  body.append('originated_at', '2026-10-27T09:21:12.127Z');
  body.append('source_message_id', 'optimistic-transport');
  const queued = await host.fetch('/api/chat', { method: 'POST', body });

  assert.equal(queued.status, 202);
  assert.equal((await queued.json()).queued, true);
  assert.equal(grace.pendingCount(), 1);

  now = 3_000;
  await host.fetch('/api/system');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(chatAttempts, 2);
  assert.equal(sent[1].get('idempotency_key'), 'stable-transport-key');
  assert.equal(sent[1].get('originated_at'), '2026-10-27T09:21:12.127Z');
  assert.equal(sent[1].get('source_message_id'), 'optimistic-transport');
  assert.equal(grace.pendingCount(), 0);
  grace.uninstall();
});

for (const failure of ['502', 'transport']) {
  test(`a delayed ${failure} from A cannot degrade B or replay after switching`, async () => {
    let connection = 'a';
    let epoch = 1;
    let releaseChat;
    let rejectChat;
    let notifyStarted;
    const started = new Promise(resolve => { notifyStarted = resolve; });
    const delayedChat = new Promise((resolve, reject) => { releaseChat = resolve; rejectChat = reject; });
    const calls = [];
    const connections = [
      { id: 'a', remote_url: 'https://a.invalid' },
      { id: 'b', remote_url: 'https://b.invalid' },
    ];
    const publicState = () => ({ active_connection: connection, connection_epoch: epoch, connections });
    const fake = async (input, init = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test').pathname;
      if (path === '/api/system') return json({ bridge: { online: true } });
      if (path === '/api/config') return json({ hashi: publicState(), agents: [] });
      if (path === '/api/hashi/connections/b/select') {
        connection = 'b';
        epoch += 1;
        return json({ ok: true, ...publicState() });
      }
      if (path === '/api/chat') {
        calls.push({ connection, body: init.body });
        notifyStarted();
        return delayedChat;
      }
      throw new Error(`unexpected ${path}`);
    };
    const host = target();
    const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake, now: () => 1_000 });
    await host.fetch('/api/system');
    await host.fetch('/api/config');
    const body = new FormData();
    body.append('agentId', 'agent');
    body.append('text', 'sent on A');
    body.append('source_message_id', 'source-a');
    const request = host.fetch('/api/chat', {
      method: 'POST',
      headers: {
        'x-workbench-connection-id': 'a',
        'x-workbench-connection-scope': fingerprintText('https://a.invalid'),
      },
      body,
    });
    await started;
    await host.fetch('/api/hashi/connections/b/select', { method: 'POST' });
    if (failure === '502') releaseChat(json({ ok: false, error_code: 'upstream_unavailable' }, 502));
    else rejectChat(new TypeError('fetch failed'));
    const result = await request;
    const outcome = await result.json();
    assert.equal(outcome.accepted, null);
    assert.equal(outcome.outcome_known, false);
    assert.equal(outcome.queued, false);
    assert.equal(grace.getState().status, 'online', 'A failure must not degrade B');
    assert.equal(grace.pendingCount(), 0);
    await host.fetch('/api/system');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(grace.getState().status, 'online');
    assert.equal(calls.length, 1, 'A request must never be replayed under B');
    assert.equal(calls[0].connection, 'a');
    grace.uninstall();
  });
}

for (const change of ['round-trip switch', 'same-id endpoint change']) {
  test(`an A request cannot replay after ${change}`, async () => {
    let endpoint = 'https://a.invalid';
    let epoch = 1;
    let releaseChat;
    const delayedChat = new Promise(resolve => { releaseChat = resolve; });
    const connections = () => [{ id: 'a', remote_url: endpoint }, { id: 'b', remote_url: 'https://b.invalid' }];
    const fake = async (input) => {
      const path = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test').pathname;
      if (path === '/api/system') return json({ bridge: { online: true } });
      if (path === '/api/config') return json({ hashi: { active_connection:'a', connection_epoch:epoch, connections:connections() }, agents:[] });
      if (path === '/api/hashi/connections/b/select') {
        epoch += 1;
        return json({ ok:true, active_connection:'b', connection_epoch:epoch, connections:connections() });
      }
      if (path === '/api/hashi/connections/a/select') {
        epoch += 1;
        return json({ ok:true, active_connection:'a', connection_epoch:epoch, connections:connections() });
      }
      if (path === '/api/chat') return delayedChat;
      throw new Error(`unexpected ${path}`);
    };
    const host = target();
    const grace = installConnectionGraceFetch({ target:host, fetchImpl:fake, now:() => 1_000 });
    await host.fetch('/api/system');
    await host.fetch('/api/config');
    const request = host.fetch('/api/chat', {
      method:'POST',
      headers:{
        'x-workbench-connection-id':'a',
        'x-workbench-connection-scope':fingerprintText(endpoint),
      },
      body:new FormData(),
    });
    if (change === 'round-trip switch') {
      await host.fetch('/api/hashi/connections/b/select', { method:'POST' });
      await host.fetch('/api/hashi/connections/a/select', { method:'POST' });
    } else {
      endpoint = 'https://replacement.invalid';
      epoch += 1;
      await host.fetch('/api/config');
    }
    releaseChat(json({ ok:false }, 502));
    const outcome = await (await request).json();
    assert.equal(outcome.accepted, null);
    assert.equal(outcome.outcome_known, false);
    assert.equal(outcome.queued, false);
    assert.equal(grace.getState().status, 'online');
    assert.equal(grace.pendingCount(), 0);
    grace.uninstall();
  });
}

test('another browser switching connections fences the old request despite a stale config response', async () => {
  const connections = [
    { id:'a', remote_url:'https://a.invalid' },
    { id:'b', remote_url:'https://b.invalid' },
  ];
  let configCalls = 0;
  let releaseConfig;
  let releaseChat;
  const staleConfig = new Promise(resolve => { releaseConfig = resolve; });
  const delayedChat = new Promise(resolve => { releaseChat = resolve; });
  const fake = async (input) => {
    const path = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test').pathname;
    if (path === '/api/system') return json({ bridge:{ online:true } });
    if (path === '/api/config') {
      configCalls += 1;
      return configCalls === 1
        ? json({ hashi:{ active_connection:'a', connection_epoch:1, connections }, agents:[] })
        : staleConfig;
    }
    if (path === '/api/runtime-summary') {
      return json({ hashi:{ active_connection:'b', connection_epoch:2, connections }, agents:[] });
    }
    if (path === '/api/chat') return delayedChat;
    throw new Error(`unexpected ${path}`);
  };
  const host = target();
  const grace = installConnectionGraceFetch({ target:host, fetchImpl:fake, now:() => 1_000 });
  await host.fetch('/api/system');
  await host.fetch('/api/config');
  const request = host.fetch('/api/chat', {
    method:'POST',
    headers:{
      'x-workbench-connection-id':'a',
      'x-workbench-connection-scope':fingerprintText('https://a.invalid'),
    },
    body:new FormData(),
  });
  const olderConfigRequest = host.fetch('/api/config');
  await host.fetch('/api/runtime-summary');
  releaseConfig(json({ hashi:{ active_connection:'a', connection_epoch:1, connections }, agents:[] }));
  await olderConfigRequest;
  releaseChat(json({ ok:false }, 502));
  const outcome = await (await request).json();
  assert.equal(outcome.outcome_known, false);
  assert.equal(outcome.queued, false);
  assert.equal(grace.getState().activeConnectionId, 'b');
  assert.equal(grace.getState().status, 'online');
  assert.equal(grace.pendingCount(), 0);
  grace.uninstall();
});

test('a discarded in-flight queued replay cannot degrade the replacement connection on transport failure', async () => {
  let connection = 'a';
  let online = true;
  let now = 1_000;
  let rejectReplay;
  let notifyStarted;
  const started = new Promise(resolve => { notifyStarted = resolve; });
  const fake = async (input) => {
    const path = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test').pathname;
    if (path === '/api/system') return json({ bridge:{ online } });
    if (path === '/api/config') return json({ hashi:{ active_connection:connection }, agents:[] });
    if (path === '/api/hashi/connections/b/select') {
      connection = 'b';
      return json({ ok:true, active_connection:connection });
    }
    if (path === '/api/chat') {
      notifyStarted();
      return new Promise((_resolve, reject) => { rejectReplay = reject; });
    }
    throw new Error(`unexpected ${path}`);
  };
  const host = target();
  const grace = installConnectionGraceFetch({ target:host, fetchImpl:fake, now:() => now });
  await host.fetch('/api/system');
  await host.fetch('/api/config');
  online = false; now = 2_000;
  await host.fetch('/api/system');
  const queued = await host.fetch('/api/chat', { method:'POST', body:new FormData() });
  assert.equal((await queued.json()).queued, true);
  online = true; now = 4_000;
  await host.fetch('/api/system');
  await started;
  await host.fetch('/api/hashi/connections/b/select', { method:'POST' });
  assert.equal(grace.pendingCount(), 0);
  rejectReplay(new TypeError('late replay transport failure'));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(grace.getState().status, 'online');
  assert.equal(grace.pendingCount(), 0);
  grace.uninstall();
});

test('discovering a changed endpoint discards an in-flight replay even when the old endpoint was unknown', async () => {
  let now = 1_000;
  let online = true;
  let endpointKnown = false;
  let releaseReplay;
  let notifyStarted;
  const started = new Promise(resolve => { notifyStarted = resolve; });
  const fake = async (input) => {
    const path = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test').pathname;
    if (path === '/api/system') return json({ bridge:{ online } });
    if (path === '/api/config') return json({
      hashi:{
        active_connection:'a',
        ...(endpointKnown ? { connections:[{ id:'a', remote_url:'https://replacement.invalid' }] } : {}),
      },
      agents:[],
    });
    if (path === '/api/chat') {
      notifyStarted();
      return new Promise(resolve => { releaseReplay = resolve; });
    }
    throw new Error(`unexpected ${path}`);
  };
  const host = target();
  const grace = installConnectionGraceFetch({ target:host, fetchImpl:fake, now:() => now });
  await host.fetch('/api/system');
  await host.fetch('/api/config');
  online = false; now = 2_000;
  await host.fetch('/api/system');
  const queued = await host.fetch('/api/chat', {
    method:'POST',
    headers:{
      'x-workbench-connection-id':'a',
      'x-workbench-connection-scope':fingerprintText('https://original.invalid'),
    },
    body:new FormData(),
  });
  assert.equal((await queued.json()).queued, true);
  online = true; now = 4_000;
  await host.fetch('/api/system');
  await started;
  endpointKnown = true;
  await host.fetch('/api/config');
  assert.equal(grace.pendingCount(), 0);
  releaseReplay(json({ ok:false }, 502));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(grace.getState().status, 'online');
  grace.uninstall();
});

test('cancelling an in-flight voice upload stays local and does not degrade or replay it', async () => {
  let chatAttempts = 0;
  let voiceAttempts = 0;
  const fake = async (input, init = {}) => {
    const path = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test').pathname;
    if (path === '/api/system') return json({ bridge: { online: true } });
    if (path === '/api/config') return json({ hashi: { active_connection: 'a' }, agents: [] });
    if (path !== '/api/chat') throw new Error(`unexpected ${path}`);
    chatAttempts += 1;
    if (init.body?.get?.('media_type') === 'voice') {
      voiceAttempts += 1;
      return new Promise((_resolve, reject) => {
        const cancelled = () => reject(Object.assign(new Error('cancelled'), { name: 'AbortError' }));
        if (init.signal?.aborted) cancelled();
        else init.signal?.addEventListener('abort', cancelled, { once: true });
      });
    }
    return json({ ok: true, request_id: 'text-after-cancel' }, 202);
  };
  const host = target();
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake });
  await host.fetch('/api/system');
  await host.fetch('/api/config');

  const abort = new AbortController();
  const voice = new FormData();
  voice.append('media_type', 'voice');
  const upload = host.fetch('/api/chat', { method: 'POST', body: voice, signal: abort.signal });
  abort.abort();
  await assert.rejects(upload, error => error?.name === 'AbortError');

  assert.equal(grace.getState().status, 'online');
  assert.equal(grace.pendingCount(), 0);
  const text = new FormData();
  text.append('text', 'send after voice cancel');
  text.append('idempotency_key', 'text-after-cancel-key');
  text.append('originated_at', '2026-10-27T10:00:00.000Z');
  text.append('source_message_id', 'text-after-cancel-source');
  assert.equal((await host.fetch('/api/chat', { method: 'POST', body: text })).status, 202);
  await host.fetch('/api/system');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(voiceAttempts, 1);
  assert.equal(chatAttempts, 2, 'the cancelled voice upload must not be replayed');
  grace.uninstall();
});

test('an already-cancelled ordinary request is neither degradation evidence nor replay work', async () => {
  let chatAttempts = 0;
  const fake = async (input, init = {}) => {
    const path = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test').pathname;
    if (path === '/api/system') return json({ bridge: { online: true } });
    if (path === '/api/config') return json({ hashi: { active_connection: 'a' }, agents: [] });
    if (path !== '/api/chat') throw new Error(`unexpected ${path}`);
    chatAttempts += 1;
    if (init.signal?.aborted) throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
    return json({ ok: true, request_id: 'unexpected-send' }, 202);
  };
  const host = target();
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake });
  await host.fetch('/api/system');
  await host.fetch('/api/config');

  const abort = new AbortController();
  abort.abort();
  const text = new FormData();
  text.append('text', 'already cancelled');
  text.append('idempotency_key', 'already-cancelled-key');
  text.append('originated_at', '2026-10-27T10:00:30.000Z');
  text.append('source_message_id', 'already-cancelled-source');
  await assert.rejects(
    host.fetch('/api/chat', { method: 'POST', body: text, signal: abort.signal }),
    error => error?.name === 'AbortError',
  );

  assert.equal(chatAttempts, 1);
  assert.equal(grace.getState().status, 'online');
  assert.equal(grace.getState().failureCount, 0);
  assert.equal(grace.pendingCount(), 0);
  grace.uninstall();
});

test('voice 502 and transport failures never enter the ordinary chat replay queue', async () => {
  let chatAttempts = 0;
  const fake = async (input, init = {}) => {
    const path = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test').pathname;
    if (path === '/api/system') return json({ bridge: { online: true } });
    if (path === '/api/config') return json({ hashi: { active_connection: 'a' }, agents: [] });
    if (path !== '/api/chat') throw new Error(`unexpected ${path}`);
    assert.equal(init.body?.get?.('media_type'), 'voice');
    chatAttempts += 1;
    if (chatAttempts === 1) return json({ ok: false, error_code: 'upstream_unavailable' }, 502);
    throw new TypeError('voice transport failed');
  };
  const host = target();
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake });
  await host.fetch('/api/system');
  await host.fetch('/api/config');

  const voice502 = new FormData();
  voice502.append('media_type', 'voice');
  const response = await host.fetch('/api/chat', { method: 'POST', body: voice502 });
  assert.equal(response.status, 502);
  assert.equal(grace.pendingCount(), 0);
  await host.fetch('/api/system');

  const voiceTransport = new FormData();
  voiceTransport.append('media_type', 'voice');
  await assert.rejects(
    host.fetch('/api/chat', { method: 'POST', body: voiceTransport }),
    /voice transport failed/,
  );
  assert.equal(grace.pendingCount(), 0);
  await host.fetch('/api/system');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(chatAttempts, 2, 'health recovery must not replay either voice upload');
  grace.uninstall();
});

test('cancelling a first-failure queued text removes its ownership before later text flushes', async () => {
  let now = 1_000;
  let chatAttempts = 0;
  const sent = [];
  const projected = [];
  const fake = async (input, init = {}) => {
    const path = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test').pathname;
    if (path === '/api/system') return json({ bridge: { online: true } });
    if (path === '/api/config') return json({ hashi: { active_connection: 'a' }, agents: [] });
    if (path !== '/api/chat') throw new Error(`unexpected ${path}`);
    chatAttempts += 1;
    sent.push(init.body);
    if (chatAttempts === 1) return json({ ok: false, error_code: 'upstream_unavailable' }, 502);
    return json({ ok: true, request_id: 'later-text' }, 202);
  };
  const host = target();
  host.CustomEvent = class CustomEvent {
    constructor(type, options = {}) { this.type = type; this.detail = options.detail; }
  };
  host.dispatchEvent = (event) => { projected.push(event); return true; };
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake, now: () => now });
  await host.fetch('/api/system');
  await host.fetch('/api/config');

  const abort = new AbortController();
  const cancelled = new FormData();
  cancelled.append('text', 'cancel this queued text');
  cancelled.append('idempotency_key', 'cancelled-key');
  cancelled.append('originated_at', '2026-10-27T10:01:00.000Z');
  cancelled.append('source_message_id', 'cancelled-source');
  const queued = await host.fetch('/api/chat', {
    method: 'POST', body: cancelled, signal: abort.signal,
  });
  assert.equal(queued.status, 202);
  abort.abort();
  assert.equal(grace.pendingCount(), 0);
  assert.equal(projected.length, 1);
  assert.equal(projected[0].detail.delivery.accepted, null,
    'local cancellation must not claim the server rejected the request');

  const later = new FormData();
  later.append('text', 'later valid text');
  later.append('idempotency_key', 'later-key');
  later.append('originated_at', '2026-10-27T10:01:01.000Z');
  later.append('source_message_id', 'later-source');
  assert.equal((await host.fetch('/api/chat', { method: 'POST', body: later })).status, 202);
  assert.equal(grace.pendingCount(), 1);

  now = 3_000;
  await host.fetch('/api/system');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(grace.pendingCount(), 0);
  assert.equal(chatAttempts, 2);
  assert.equal(sent[1].get('source_message_id'), 'later-source');
  grace.uninstall();
});

test('a request cancelled after degraded enqueue cannot block the next valid text', async () => {
  let now = 1_000;
  let online = true;
  const sent = [];
  const fake = async (input, init = {}) => {
    const path = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test').pathname;
    if (path === '/api/system') return json({ bridge: { online } });
    if (path === '/api/config') return json({ hashi: { active_connection: 'a' }, agents: [] });
    if (path !== '/api/chat') throw new Error(`unexpected ${path}`);
    if (init.signal?.aborted) throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
    sent.push(init.body);
    return json({ ok: true, request_id: 'accepted-text' }, 202);
  };
  const host = target();
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake, now: () => now });
  await host.fetch('/api/system');
  await host.fetch('/api/config');
  online = false;
  await host.fetch('/api/system');

  const abort = new AbortController();
  const cancelled = new FormData();
  cancelled.append('text', 'cancel while degraded');
  cancelled.append('idempotency_key', 'degraded-cancel-key');
  cancelled.append('originated_at', '2026-10-27T10:02:00.000Z');
  cancelled.append('source_message_id', 'degraded-cancel-source');
  assert.equal((await host.fetch('/api/chat', {
    method: 'POST', body: cancelled, signal: abort.signal,
  })).status, 202);
  abort.abort();

  const valid = new FormData();
  valid.append('text', 'valid after degraded cancel');
  valid.append('idempotency_key', 'degraded-valid-key');
  valid.append('originated_at', '2026-10-27T10:02:01.000Z');
  valid.append('source_message_id', 'degraded-valid-source');
  assert.equal((await host.fetch('/api/chat', { method: 'POST', body: valid })).status, 202);
  assert.equal(grace.pendingCount(), 1);

  online = true;
  now = 3_000;
  await host.fetch('/api/system');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(grace.pendingCount(), 0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].get('source_message_id'), 'degraded-valid-source');
  grace.uninstall();
});

test('cancelling an active replay releases later text even when transport ignores abort', async () => {
  let now = 1_000;
  let online = true;
  let releaseIgnoredReplay;
  let ignoredReplayStarted = false;
  const sent = [];
  const fake = async (input, init = {}) => {
    const path = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test').pathname;
    if (path === '/api/system') return json({ bridge: { online } });
    if (path === '/api/config') return json({ hashi: { active_connection: 'a' }, agents: [] });
    if (path !== '/api/chat') throw new Error(`unexpected ${path}`);
    const sourceId = init.body.get('source_message_id');
    sent.push(sourceId);
    if (sourceId === 'ignored-abort-source') {
      ignoredReplayStarted = true;
      return new Promise(resolve => { releaseIgnoredReplay = () => resolve(json({
        ok: true, request_id: 'late-ignored-response',
      }, 202)); });
    }
    return json({ ok: true, request_id: 'valid-after-active-cancel' }, 202);
  };
  const host = target();
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake, now: () => now });
  await host.fetch('/api/system');
  await host.fetch('/api/config');
  online = false;
  await host.fetch('/api/system');

  const abort = new AbortController();
  const cancelled = new FormData();
  cancelled.append('text', 'transport ignores this cancellation');
  cancelled.append('idempotency_key', 'ignored-abort-key');
  cancelled.append('originated_at', '2026-10-27T10:02:30.000Z');
  cancelled.append('source_message_id', 'ignored-abort-source');
  assert.equal((await host.fetch('/api/chat', {
    method: 'POST', body: cancelled, signal: abort.signal,
  })).status, 202);

  const valid = new FormData();
  valid.append('text', 'must not wait for ignored abort');
  valid.append('idempotency_key', 'active-cancel-valid-key');
  valid.append('originated_at', '2026-10-27T10:02:31.000Z');
  valid.append('source_message_id', 'active-cancel-valid-source');
  assert.equal((await host.fetch('/api/chat', { method: 'POST', body: valid })).status, 202);

  online = true;
  now = 3_000;
  await host.fetch('/api/system');
  for (let index = 0; index < 20 && !ignoredReplayStarted; index += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  assert.equal(ignoredReplayStarted, true);
  abort.abort();
  for (let index = 0; index < 20 && grace.pendingCount(); index += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  assert.equal(grace.pendingCount(), 0);
  assert.deepEqual(sent, ['ignored-abort-source', 'active-cancel-valid-source']);

  releaseIgnoredReplay();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(sent, ['ignored-abort-source', 'active-cancel-valid-source'],
    'the late ignored response must not replay or consume another queue entry');
  grace.uninstall();
});

test('virtual 120-second network delay preserves origin identity and returns FC confirmation', async () => {
  const base = Date.parse('2026-10-16T00:00:00.000Z');
  let now = base;
  let systemOnline = true;
  const sent = [];
  const projected = [];
  const fake = async (input, init = {}) => {
    const path = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test').pathname;
    if (path === '/api/system') return json({ bridge: { online: systemOnline } });
    if (path === '/api/config') return json({ hashi: { active_connection: 'a' }, agents: [] });
    if (path === '/api/chat') {
      sent.push(init.body);
      const delaySeconds = (now - Date.parse(init.body.get('originated_at'))) / 1000;
      return json({
        ok: true,
        accepted: false,
        state: 'awaiting_confirmation',
        confirmation_required: true,
        confirmation: {
          id: 'conf-virtual-delay', confirmation_id: 'conf-virtual-delay',
          state: 'awaiting_confirmation', reason: 'stale',
          threshold_seconds: 30, delay_seconds: delaySeconds,
        },
      }, 202);
    }
    throw new Error(`unexpected ${path}`);
  };
  const host = target();
  host.localStorage.setItem('workbench-offline-read-enabled-v1', '1');
  host.CustomEvent = class CustomEvent {
    constructor(type, options = {}) { this.type = type; this.detail = options.detail; }
  };
  host.dispatchEvent = (event) => { projected.push(event); return true; };
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake, now: () => now, graceMs: 15_000 });
  await host.fetch('/api/system');
  await host.fetch('/api/config');

  systemOnline = false;
  now = base + 1_000;
  await host.fetch('/api/system');
  const originatedAt = new Date(now).toISOString();
  const body = new FormData();
  body.append('text', 'execute only after confirmation');
  body.append('idempotency_key', 'virtual-delay-key');
  body.append('originated_at', originatedAt);
  body.append('source_message_id', 'virtual-delay-source');
  const queued = await host.fetch('/api/chat', { method: 'POST', body });
  assert.equal(queued.status, 202);
  assert.equal(grace.pendingCount(), 1);

  // Advance a deterministic clock rather than depending on a real outage.
  now += 120_000;
  systemOnline = true;
  await host.fetch('/api/system');
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(sent.length, 1);
  assert.equal(sent[0].get('originated_at'), originatedAt);
  assert.equal(sent[0].get('idempotency_key'), 'virtual-delay-key');
  assert.equal(sent[0].get('source_message_id'), 'virtual-delay-source');
  assert.equal(grace.pendingCount(), 0);
  assert.equal(projected.length, 1);
  assert.equal(projected[0].type, 'hashi:queued-chat-result');
  assert.equal(projected[0].detail.delivery.state, 'awaiting_confirmation');
  assert.equal(projected[0].detail.delivery.confirmation.delay_seconds, 120);
  grace.uninstall();
});

test('a queued permanent rejection preserves its typed compatibility body for the UI', async () => {
  let now = 1_000;
  let systemOnline = true;
  const projected = [];
  const fake = async (input) => {
    const path = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test').pathname;
    if (path === '/api/system') return json({ bridge: { online: systemOnline } });
    if (path === '/api/config') return json({ hashi: { active_connection: 'a' }, agents: [] });
    if (path === '/api/chat') return json({
      ok: false,
      error: 'Upstream wording must not be rendered.',
      error_code: 'message_freshness_unsupported',
    }, 409);
    throw new Error(`unexpected ${path}`);
  };
  const host = target();
  host.CustomEvent = class CustomEvent {
    constructor(type, options = {}) { this.type = type; this.detail = options.detail; }
  };
  host.dispatchEvent = (event) => { projected.push(event); return true; };
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake, now: () => now, graceMs: 15_000 });
  await host.fetch('/api/system');
  await host.fetch('/api/config');

  systemOnline = false;
  now = 2_000;
  await host.fetch('/api/system');
  const queued = await host.fetch('/api/chat', { method: 'POST', body: new FormData() });
  assert.equal(queued.status, 202);

  systemOnline = true;
  now = 4_000;
  await host.fetch('/api/system');
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(grace.pendingCount(), 0);
  assert.equal(projected.length, 1);
  assert.equal(projected[0].detail.status, 409);
  assert.equal(projected[0].detail.ok, false);
  assert.equal(projected[0].detail.delivery.error_code, 'message_freshness_unsupported');
  grace.uninstall();
});

test('queued chat from a prior backend is discarded instead of replayed into the new backend', async () => {
  let now = 1_000;
  let online = true;
  let connection = 'a';
  const sent = [];
  const projected = [];
  const fake = async (input, init = {}) => {
    const path = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test').pathname;
    if (path === '/api/system') return json({ bridge: { online } });
    if (path === '/api/config') return json({ hashi: { active_connection: connection }, agents: [] });
    if (path === '/api/chat') { sent.push(init.body); return json({ ok: true }); }
    throw new Error(`unexpected ${path}`);
  };
  const host = target();
  host.CustomEvent = class CustomEvent {
    constructor(type, options = {}) { this.type = type; this.detail = options.detail; }
  };
  host.dispatchEvent = (event) => { projected.push(event); return true; };
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake, now: () => now, graceMs: 15_000 });
  await host.fetch('/api/system');
  await host.fetch('/api/config');
  online = false; now = 2_000;
  await host.fetch('/api/system');
  const body = new FormData();
  body.append('agentId', 'agent');
  body.append('session_id', 'session-a');
  body.append('session_context_generation', '3');
  body.append('source_message_id', 'optimistic-a');
  await host.fetch('/api/chat', {
    method: 'POST',
    headers: {
      'x-workbench-connection-id': 'a',
      'x-workbench-connection-scope': 'scope-a',
    },
    body,
  });
  assert.equal(grace.pendingCount(), 1);
  connection = 'b';
  now = 4_000;
  await host.fetch('/api/config');
  assert.equal(grace.pendingCount(), 0);
  assert.equal(projected.length, 1, 'discarding replay ownership must settle the optimistic row');
  assert.deepEqual(projected[0].detail.scope, {
    connection_id: 'a',
    connection_scope: 'scope-a',
    agent_id: 'agent',
    session_id: 'session-a',
    context_generation: 3,
    source_message_id: 'optimistic-a',
  });
  assert.equal(projected[0].detail.ok, false);
  assert.equal(projected[0].detail.delivery.accepted, null);
  assert.equal(projected[0].detail.delivery.outcome_known, false);
  assert.equal(projected[0].detail.delivery.error_code, 'queued_chat_connection_changed');
  online = true;
  await host.fetch('/api/system');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sent.length, 0);
  grace.uninstall();
});

test('degraded transcript polling is locally acknowledged during the retry backoff', async () => {
  let now = 1_000;
  let online = true;
  let transcriptCalls = 0;
  const fake = async (input) => {
    const url = new URL(String(input), 'http://workbench.test');
    if (url.pathname === '/api/system') return json({ bridge: { online } });
    if (url.pathname.startsWith('/api/transcript/')) { transcriptCalls += 1; throw new Error('remote down'); }
    throw new Error(`unexpected ${url.pathname}`);
  };
  const host = target();
  installConnectionGraceFetch({ target: host, fetchImpl: fake, now: () => now, graceMs: 15_000 });
  await host.fetch('/api/system');
  online = false;
  now = 2_000;
  await host.fetch('/api/system');
  const poll = await (await host.fetch('/api/transcript/a/poll?offset=57')).json();
  assert.equal(poll.offset, 57);
  assert.deepEqual(poll.messages, []);
  assert.equal(transcriptCalls, 0);
});

test('one Agent transcript failure stays local and never marks the HASHI instance offline', async () => {
  let now = 1_000;
  let transcriptCalls = 0;
  const fake = async (input) => {
    const url = new URL(String(input), 'http://workbench.test');
    if (url.pathname === '/api/system') return json({ bridge: { online: true } });
    if (url.pathname === '/api/transcript/agent-a/poll') {
      transcriptCalls += 1;
      return json({ ok: false, error_code: 'agent_restarting' }, 503);
    }
    throw new Error(`unexpected ${url.pathname}`);
  };
  const host = target();
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake, now: () => now, graceMs: 15_000 });
  await host.fetch('/api/system');

  const first = await (await host.fetch('/api/transcript/agent-a/poll?offset=12')).json();
  assert.equal(first.degraded, true);
  assert.equal(first.offset, 12);
  assert.equal(grace.getState().status, 'online');

  now = 30_000;
  const second = await (await host.fetch('/api/transcript/agent-a/poll?offset=12')).json();
  assert.equal(second.degraded, true);
  assert.equal(grace.getState().status, 'online');
  assert.equal(transcriptCalls, 2, 'the Agent endpoint may retry without degrading the instance');
  grace.uninstall();
});

test('system retry backoff skips redundant probes while still advancing the grace clock', async () => {
  let now = 1_000;
  let online = true;
  let systemCalls = 0;
  const fake = async (input) => {
    const url = new URL(String(input), 'http://workbench.test');
    if (url.pathname === '/api/system') { systemCalls += 1; return json({ bridge: { online } }); }
    throw new Error(`unexpected ${url.pathname}`);
  };
  const host = target();
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake, now: () => now, graceMs: 15_000 });
  await host.fetch('/api/system');
  online = false;
  now = 2_000;
  await host.fetch('/api/system');
  assert.equal(systemCalls, 2);
  now = 3_000;
  assert.equal((await (await host.fetch('/api/system')).json()).bridge.connection_status, 'degraded');
  assert.equal(systemCalls, 2, '2-second backoff suppresses the redundant upstream probe');
  now = 18_000;
  const offline = await (await host.fetch('/api/system')).json();
  assert.equal(offline.bridge.connection_status, 'offline');
  assert.equal(grace.getState().status, 'offline');
  grace.uninstall();
});

test('server configuration can update connectionGraceMs when not locally overridden', async () => {
  const host = target();
  const fake = async (input) => {
    const url = new URL(String(input), 'http://workbench.test');
    if (url.pathname === '/api/config') return json({ connectionGraceMs: 25_000, hashi: { active_connection: 'a' } });
    throw new Error(`unexpected ${url.pathname}`);
  };
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake });
  assert.equal(grace.getState().graceMs, 15_000);
  await host.fetch('/api/config');
  assert.equal(grace.getState().graceMs, 25_000);
  grace.uninstall();
});


for (const enableWhen of ['before-send', 'while-queued']) {
  test(`offline reading enabled ${enableWhen} preserves queued chat recovery`, async () => {
    let now = 1_000;
    let online = true;
    const sent = [];
    const host = target();
    if (enableWhen === 'before-send') {
      host.localStorage.setItem('workbench-offline-read-enabled-v1', '1');
    }
    const fake = async (input, init = {}) => {
      const pathname = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test').pathname;
      if (pathname === '/api/system') return json({ bridge: { online } });
      if (pathname === '/api/config') return json({ hashi: { active_connection: 'a' }, agents: [] });
      if (pathname === '/api/chat') {
        sent.push(init.body);
        return json({ ok: true, request_id: 'cached-reader-accepted' }, 202);
      }
      throw new Error(`unexpected ${pathname}`);
    };
    const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake, now: () => now, graceMs: 15_000 });
    try {
      await host.fetch('/api/system');
      await host.fetch('/api/config');
      online = false;
      now = 2_000;
      await host.fetch('/api/system');
      const body = new FormData();
      body.append('text', 'recover this send without changing its identity');
      body.append('idempotency_key', 'cached-reader-send');
      body.append('originated_at', '2026-10-29T00:00:00.000Z');
      body.append('source_message_id', 'cached-reader-source');
      const response = await host.fetch('/api/chat', { method: 'POST', body });
      assert.equal(response.status, 202);
      assert.equal((await response.json()).queued, true);
      assert.equal(grace.pendingCount(), 1);
      assert.equal(sent.length, 0);
      host.localStorage.setItem('workbench-offline-read-enabled-v1', '1');
      online = true;
      now = 4_000;
      await host.fetch('/api/system');
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal(sent.length, 1);
      assert.equal(sent[0].get('idempotency_key'), 'cached-reader-send');
      assert.equal(sent[0].get('originated_at'), '2026-10-29T00:00:00.000Z');
      assert.equal(sent[0].get('source_message_id'), 'cached-reader-source');
      assert.equal(grace.pendingCount(), 0);
    } finally {
      grace.uninstall();
    }
  });
}

test('response delivery never waits for cache serialization', async () => {
  let releaseBody;
  const bodyReady = new Promise((resolve) => { releaseBody = resolve; });
  const fake = async () => {
    const response = json({ sessions: { a: {} } });
    response.clone = () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: () => bodyReady,
    });
    return response;
  };
  const host = target();
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake });
  const delivered = await Promise.race([
    host.fetch('/api/sessions').then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), 25)),
  ]);
  assert.equal(delivered, true);
  assert.equal(grace.getState().genericCacheEntries, 0);
  releaseBody(JSON.stringify({ sessions: { a: {} } }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(grace.getState().genericCacheEntries, 1);
  grace.uninstall();
});

test('offline overview cache keeps core, runtime and jobs in separate entries', async t => {
  const host=target();
  let offline=false;
  const grace=installConnectionGraceFetch({target:host,fetchImpl:async input=>{
    if(offline) throw Error('offline');
    return json({overview:{section:new URL(String(input),host.location.origin).searchParams.get('section')}});
  }});
  t.after(()=>grace.uninstall());
  for(const section of ['core','status','jobs']) await host.fetch('/api/agents/one/overview?section='+section);
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(grace.getState().genericCacheEntries,3);
  offline=true;
  for(const section of ['core','status','jobs']) {
    const result=await host.fetch('/api/agents/one/overview?section='+section);
    assert.equal((await result.json()).overview.section,section);
  }
});

test('fallback cache has a strict LRU entry bound', async () => {
  const host = target();
  const fake = async (input) => {
    const url = new URL(String(input), 'http://workbench.test');
    return json({ url: url.href });
  };
  const grace = installConnectionGraceFetch({
    target: host,
    fetchImpl: fake,
    maxGenericCacheEntries: 2,
    maxGenericCacheBytes: 1_000_000,
  });
  await host.fetch('/api/transcript/a?limit=1');
  await host.fetch('/api/transcript/a?limit=2');
  await host.fetch('/api/transcript/a?limit=3');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(grace.getState().genericCacheEntries, 2);
  assert.ok(grace.getState().genericCacheBytes > 0);
  grace.uninstall();

});

for (const status of [503, 429]) {
  test(`admission uncertainty on first HTTP ${status} never enters automatic replay`, async t => {
    const host = target();
    let attempts = 0;
    const payload = { ok: false, accepted: null, state: 'unknown', retry_safe: false,
      error_code: 'chat_admission_unconfirmed', diagnostic_ref: 'fcerr_fixture',
      message: 'Admission receipt unavailable. Check before retrying.' };
    const grace = installConnectionGraceFetch({ target: host, fetchImpl: async input => {
      if (String(input) === '/api/system') return json({ bridge: { online: true } });
      attempts += 1;
      return json(payload, status);
    } });
    t.after(() => grace.uninstall());
    await host.fetch('/api/system');
    const body = new FormData();
    body.append('text', 'possibly committed');
    body.append('idempotency_key', 'unknown-admission');
    body.append('originated_at', new Date().toISOString());
    const response = await host.fetch('/api/chat', { method: 'POST', body });
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), payload);
    assert.equal(grace.pendingCount(), 0);
    await host.fetch('/api/system');
    await grace.flushPending();
    assert.equal(attempts, 1);
  });
}

test('admission uncertainty during queued recovery preserves the error and stops replay', async t => {
  const payload = { ok: false, accepted: null, state: 'unknown', retry_safe: false,
    error_code: 'chat_admission_unconfirmed', request_ids: ['already-accepted'],
    diagnostic_ref: 'fcerr_fixture', message: 'Check before retrying.' };
  const fixture = await pendingRecoveryFixture(t, {
    chat: count => count === 1 ? json({ ok: false }, 502) : json(payload, 503),
  });
  const events = [];
  fixture.host.dispatchEvent = event => { events.push(event); return true; };
  await fixture.fire();
  assert.equal(fixture.grace.pendingCount(), 0);
  assert.equal(fixture.timers.size, 0);
  assert.equal(events.length, 1);
  assert.equal(events[0].detail.ok, false);
  assert.deepEqual(events[0].detail.delivery, payload);
  await fixture.grace.flushPending();
  assert.equal(fixture.attempts.length, 2);
});

for (const offlineRead of [false, true]) {
  test(`pending chat recovery retries without a runtime poll (offline reading ${offlineRead})`, async t => {
    const fixture = await pendingRecoveryFixture(t, { offlineRead });
    assert.equal(await fixture.fire(), 2_000);
    assert.equal(fixture.probes.length, 2);
    assert.equal(fixture.attempts.length, 2);
    assert.equal(fixture.grace.pendingCount(), 0);
    assert.equal(fixture.timers.size, 0, 'successful delivery stops recovery work');
    for (const field of ['idempotency_key', 'originated_at', 'source_message_id']) {
      assert.equal(fixture.attempts[1].get(field), fixture.body.get(field));
    }
  });
}

for (const failure of ['http', 'transport']) {
  test(`pending chat recovery backs off failed ${failure} probes and includes waiting in message age`, async t => {
    let observedAge = null;
    const fixture = await pendingRecoveryFixture(t, {
      probe: count => {
        if (count === 1 || count === 5) return json({ bridge: { online: true } });
        if (failure === 'transport') throw new TypeError('network gap');
        return json({ bridge: { online: false } }, 503);
      },
      chat: (count, body, at) => {
        if (count === 1) return json({ ok: false }, 502);
        observedAge = (at - Date.parse(body.get('originated_at'))) / 1000;
        return json({ ok: true, state: 'awaiting_confirmation', confirmation_required: true }, 202);
      },
    });
    for (const delay of [2_000, 5_000, 15_000]) {
      assert.equal(await fixture.fire(), delay);
      assert.equal(fixture.attempts.length, 1, 'unhealthy probes must not replay a chat');
    }
    assert.equal(await fixture.fire(), 30_000);
    assert.equal(observedAge, 52, 'retry waiting is part of the original send age');
    assert.equal(fixture.attempts.length, 2);
    assert.equal(fixture.grace.pendingCount(), 0);
    assert.equal(fixture.timers.size, 0);
  });
}

test('pending chat recovery rearms after a retryable replay failure', async t => {
  const fixture = await pendingRecoveryFixture(t, {
    chat: count => json({ ok: count > 2 }, count > 2 ? 202 : 502),
  });
  assert.equal(await fixture.fire(), 2_000);
  assert.equal(fixture.attempts.length, 2);
  assert.equal(fixture.grace.pendingCount(), 1);
  assert.equal(await fixture.fire(), 2_000);
  assert.equal(fixture.attempts.length, 3);
  assert.equal(fixture.grace.pendingCount(), 0);
  assert.equal(fixture.timers.size, 0);
});

test('pending chat recovery does not overlap a slow replay or accumulate timers', async t => {
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  const fixture = await pendingRecoveryFixture(t, {
    chat: count => count === 1 ? json({ ok: false }, 502) : slow,
  });
  try {
    assert.equal(await fixture.fire(), 2_000);
    assert.equal(fixture.attempts.length, 2);
    assert.equal(fixture.timers.size, 0, 'in-flight replay owns no polling timer');
    await fixture.host.fetch('/api/system');
    assert.equal(fixture.attempts.length, 2, 'a regular healthy probe cannot duplicate the replay');
  } finally { release(json({ ok: true }, 202)); }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fixture.grace.pendingCount(), 0);
  assert.equal(fixture.timers.size, 0);
});

for (const boundary of ['cancel', 'switch', 'uninstall']) {
  test(`pending chat recovery stops its scheduled work on ${boundary}`, async t => {
    const fixture = await pendingRecoveryFixture(t);
    assert.equal(fixture.timers.size, 1);
    if (boundary === 'cancel') fixture.controller.abort();
    if (boundary === 'switch') await fixture.switchConnection();
    if (boundary === 'uninstall') fixture.grace.uninstall();
    assert.equal(fixture.timers.size, 0);
    assert.equal(fixture.attempts.length, 1);
  });
}

for (const boundary of ['switch', 'uninstall']) {
  test(`pending chat recovery ignores an in-flight probe after ${boundary}`, async t => {
    let release;
    const slow = new Promise(resolve => { release = resolve; });
    const fixture = await pendingRecoveryFixture(t, {
      probe: count => count === 1 ? json({ bridge: { online: true } }) : slow,
    });
    const recovering = fixture.fire();
    try {
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(fixture.probes.length, 2);
      if (boundary === 'switch') await fixture.switchConnection();
      else fixture.grace.uninstall();
    } finally { release(json({ bridge: { online: true } })); }
    await recovering;
    assert.equal(fixture.attempts.length, 1, 'late health must not dispatch abandoned work');
    assert.equal(fixture.timers.size, 0);
  });
}

test('pending chat recovery keeps newer healthy evidence while an older probe is in flight', async t => {
  let releaseProbe, releaseReplay;
  const slowProbe = new Promise(resolve => { releaseProbe = resolve; });
  const slowReplay = new Promise(resolve => { releaseReplay = resolve; });
  const fixture = await pendingRecoveryFixture(t, {
    probe: count => count === 2 ? slowProbe : json({ bridge: { online: true } }),
    chat: count => count === 1 ? json({ ok: false }, 502) : slowReplay,
  });
  const recovering = fixture.fire();
  try {
    await new Promise(resolve => setImmediate(resolve));
    await fixture.host.fetch('/api/system');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(fixture.attempts.length, 2);
    releaseProbe(json({ bridge: { online: false } }, 503));
    await recovering;
    assert.equal(fixture.grace.getState().status, 'online', 'an older probe cannot undo newer recovery');
  } finally {
    releaseProbe(json({ bridge: { online: false } }, 503));
    releaseReplay(json({ ok: true }, 202));
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fixture.grace.pendingCount(), 0);
  assert.equal(fixture.timers.size, 0);
});

test('pending chat recovery cancels probe body parsing when uninstalled', async t => {
  let releaseBody;
  const slowBody = new Promise(resolve => { releaseBody = resolve; });
  const fixture = await pendingRecoveryFixture(t, {
    probe: count => {
      const response = json({ bridge: { online: true } });
      if (count === 2) response.clone = () => ({ json: () => slowBody });
      return response;
    },
  });
  const recovering = fixture.fire({ settle: false });
  let cancelledBeforeBody;
  try {
    await new Promise(resolve => setImmediate(resolve));
    fixture.grace.uninstall();
    cancelledBeforeBody = await Promise.race([
      recovering.then(() => true),
      new Promise(resolve => setImmediate(() => resolve(false))),
    ]);
  } finally {
    releaseBody({ bridge: { online: true } });
    await recovering;
  }
  assert.equal(cancelledBeforeBody, true, 'disposal cannot wait on an unresponsive response body');
  assert.equal(fixture.attempts.length, 1);
  assert.equal(fixture.timers.size, 0);
});


for (const failure of ['response','transport']) test(
  'transcript delivery resumes within five seconds after repeated '+failure+' outages while unrelated endpoints retain backoff',
  async () => {
    let at=1000, online=false, transcriptCalls=0, overviewCalls=0;
    const host=target();
    const fake=async input=>{
      const pathname=new URL(String(input),host.location.origin).pathname;
      if(pathname==='/api/system') return json({bridge:{online:true}});
      if(pathname==='/api/transcript/agent/poll') {
        transcriptCalls++;
        if(online) return json({ok:true,offset:13,messages:[{role:'assistant',text:'Restart complete'}]});
        if(failure==='transport') throw Error('instance restarting');
        return json({ok:false,error_code:'agent_restarting'},503);
      }
      if(pathname==='/api/agents/agent/overview') {
        overviewCalls++; return json({ok:false},503);
      }
      throw Error('unexpected path');
    };
    const grace=installConnectionGraceFetch({target:host,fetchImpl:fake,now:()=>at});
    try {
      await host.fetch('/api/system');
      for(let attempt=0;attempt<4;attempt++) {
        at+=31000;
        await host.fetch('/api/transcript/agent/poll?offset=12');
        await host.fetch('/api/agents/agent/overview');
      }
      assert.equal(transcriptCalls,4);
      at+=4900;
      await host.fetch('/api/transcript/agent/poll?offset=12');
      assert.equal(transcriptCalls,4,'failed delivery reads still back off without spinning');
      online=true; at+=200;
      const recovered=await (await host.fetch('/api/transcript/agent/poll?offset=12')).json();
      assert.equal(recovered.messages?.[0]?.text,'Restart complete',
        'a recovered instance must not hide the terminal notice for a 30-second endpoint cooldown');
      await host.fetch('/api/agents/agent/overview');
      assert.equal(overviewCalls,4,'unrelated Agent backoff is preserved');
      assert.equal(grace.getState().status,'online','one Agent never forces an instance outage');
    } finally { grace.uninstall(); }
  });

test('endpoint circuit key distinguishes scope query but ignores cursor offsets', () => {
  const base = 'http://workbench.test';
  const overviewConfig = endpointCircuitKey('GET', new URL(`${base}/api/agents/a/overview?section=config`));
  const overviewSummary = endpointCircuitKey('GET', new URL(`${base}/api/agents/a/overview?section=summary`));
  assert.notEqual(overviewConfig, overviewSummary, 'different sections must not share a circuit breaker');

  const pollA = endpointCircuitKey('GET', new URL(`${base}/api/transcript/a/poll?offset=10`));
  const pollB = endpointCircuitKey('GET', new URL(`${base}/api/transcript/a/poll?offset=20`));
  assert.equal(pollA, pollB, 'cursor offsets must not fragment the circuit breaker');

  const cursorA = endpointCircuitKey('GET', new URL(`${base}/api/transcript/a/poll?message_cursor=abc`));
  const cursorB = endpointCircuitKey('GET', new URL(`${base}/api/transcript/a/poll?message_cursor=def`));
  assert.equal(cursorA, cursorB, 'message_cursor must share the intended circuit');

  const plain = endpointCircuitKey('GET', new URL(`${base}/api/system`));
  assert.equal(plain, 'GET:/api/system');
});

test('endpoint circuit key is connection-scoped and serializes scope params canonically', () => {
  const base = 'http://workbench.test';
  const url = new URL(`${base}/api/config?section=profile`);
  const gen0 = endpointCircuitKey('GET', url, 0);
  const gen1 = endpointCircuitKey('GET', url, 1);
  assert.notEqual(gen0, gen1, 'a backend generation must isolate the circuit breaker');

  const encoded = endpointCircuitKey('GET', new URL(`${base}/api/config?section=a b&role=x`));
  assert.equal(encoded, 'GET:/api/config?role=x&section=a%20b', 'scope params must be encoded and sorted');
});

test('switching backend resets the endpoint circuit and never serves the previous instance data', async () => {
  let connection = 'a';
  let overviewCalls = 0;
  let overviewFails = true;
  const fake = async (input) => {
    const url = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test');
    if (url.pathname === '/api/system') return json({ bridge: { online: true } });
    if (url.pathname === '/api/config') return json({ hashi: { active_connection: connection }, agents: [] });
    if (url.pathname === '/api/runtime-summary') {
      connection = 'b';
      return json({ hashi: { active_connection: connection }, agents: [] });
    }
    if (url.pathname === '/api/agents/agent/overview') {
      overviewCalls += 1;
      if (overviewFails) return json({ ok: false }, 500);
      return json({ id: 'agent', online: true, summary: `instance:${connection}` });
    }
    throw new Error(`unexpected ${url.pathname}`);
  };
  const host = target();
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake, now: () => Date.now() });
  try {
    await host.fetch('/api/config');
    await host.fetch('/api/agents/agent/overview');
    assert.equal(overviewCalls, 1);
    await host.fetch('/api/agents/agent/overview');
    assert.equal(overviewCalls, 1, 'a tripped circuit must short-circuit the repeated read');

    await host.fetch('/api/runtime-summary');
    overviewFails = false;
    const res = await host.fetch('/api/agents/agent/overview');
    assert.equal(overviewCalls, 2, 'switching backend must reset the endpoint circuit');
    const payload = await res.json();
    assert.equal(payload.summary, 'instance:b', 'must return the new instance, not the old cache');
  } finally {
    grace.uninstall();
  }
});

test('a stale config response without epoch cannot re-select the previous instance', async () => {
  let connection = 'a';
  let configCalls = 0;
  let releaseConfig;
  const delayedConfig = new Promise((resolve) => { releaseConfig = resolve; });
  const fake = async (input) => {
    const url = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test');
    if (url.pathname === '/api/config') {
      configCalls += 1;
      return configCalls === 1
        ? json({ hashi: { active_connection: connection }, agents: [] })
        : delayedConfig;
    }
    if (url.pathname === '/api/hashi/connections/b/select') {
      connection = 'b';
      return json({ ok: true, hashi: { active_connection: connection }, agents: [] });
    }
    throw new Error(`unexpected ${url.pathname}`);
  };
  const host = target();
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake, now: () => 1_000 });
  try {
    await host.fetch('/api/config');
    assert.equal(grace.getState().activeConnectionId, 'a');

    const staleConfig = host.fetch('/api/config');
    await host.fetch('/api/hashi/connections/b/select', { method: 'POST' });
    assert.equal(grace.getState().activeConnectionId, 'b');

    releaseConfig(json({ hashi: { active_connection: 'a' }, agents: [] }));
    await staleConfig;

    assert.equal(grace.getState().activeConnectionId, 'b', 'a stale HASHI4 config must not re-select HASHI4');
  } finally {
    grace.uninstall();
  }
});

test('a stale instance system failure cannot mark the new connection offline', async () => {
  let connection = 'a';
  let systemReads = 0;
  let releaseSystem;
  const delayedSystem = new Promise((resolve) => { releaseSystem = resolve; });
  const fake = async (input) => {
    const url = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test');
    if (url.pathname === '/api/system') {
      systemReads += 1;
      if (systemReads === 1) return json({ bridge: { online: true } });
      if (systemReads === 2) return delayedSystem;
      return json({ bridge: { online: true } });
    }
    if (url.pathname === '/api/config') return json({ hashi: { active_connection: connection }, agents: [] });
    if (url.pathname === '/api/hashi/connections/b/select') {
      connection = 'b';
      return json({ ok: true, hashi: { active_connection: connection }, agents: [] });
    }
    throw new Error(`unexpected ${url.pathname}`);
  };
  const host = target();
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake, now: () => 1_000, graceMs: 15_000 });
  try {
    await host.fetch('/api/system');
    await host.fetch('/api/config');
    assert.equal(grace.getState().status, 'online');
    assert.equal(grace.getState().failureCount, 0);

    const staleSystem = host.fetch('/api/system');
    await host.fetch('/api/hashi/connections/b/select', { method: 'POST' });

    releaseSystem(json({ bridge: { online: false } }, 503));
    await staleSystem;

    assert.equal(grace.getState().failureCount, 0, 'a stale HASHI4 failure must not mark HASHI5 offline');
    assert.equal(grace.getState().status, 'online');
  } finally {
    grace.uninstall();
  }
});

test('a stale instance system success cannot heal the new connection after it fails', async () => {
  let connection = 'a';
  let systemReads = 0;
  let releaseSystem;
  const delayedSystem = new Promise((resolve) => { releaseSystem = resolve; });
  const fake = async (input) => {
    const url = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test');
    if (url.pathname === '/api/system') {
      systemReads += 1;
      if (systemReads === 1) return json({ bridge: { online: true } });
      if (systemReads === 2) return delayedSystem;
      return json({ bridge: { online: false } }, 503);
    }
    if (url.pathname === '/api/config') return json({ hashi: { active_connection: connection }, agents: [] });
    if (url.pathname === '/api/hashi/connections/b/select') {
      connection = 'b';
      return json({ ok: true, hashi: { active_connection: connection }, agents: [] });
    }
    throw new Error(`unexpected ${url.pathname}`);
  };
  const host = target();
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake, now: () => 1_000, graceMs: 15_000 });
  try {
    await host.fetch('/api/system');
    await host.fetch('/api/config');

    const staleSystem = host.fetch('/api/system');
    await host.fetch('/api/hashi/connections/b/select', { method: 'POST' });

    await host.fetch('/api/system');
    assert.equal(grace.getState().failureCount, 1, 'HASHI5 failure must be recorded');

    releaseSystem(json({ bridge: { online: true }, instance: 'a' }));
    await staleSystem;

    assert.equal(grace.getState().failureCount, 1, 'a stale HASHI4 success must not heal HASHI5');
  } finally {
    grace.uninstall();
  }
});

test('a stale instance cached body cannot repopulate the new connection cache', async () => {
  let connection = 'a';
  let overviewReads = 0;
  let releaseOverview;
  const delayedOverview = new Promise((resolve) => { releaseOverview = resolve; });
  const fake = async (input) => {
    const url = new URL(typeof input === 'string' ? input : input.url, 'http://workbench.test');
    if (url.pathname === '/api/system') return json({ bridge: { online: true } });
    if (url.pathname === '/api/config') return json({ hashi: { active_connection: connection }, agents: [] });
    if (url.pathname === '/api/agents/agent/overview') {
      overviewReads += 1;
      if (overviewReads === 1) return delayedOverview;
      return json({ id: 'agent', online: true, summary: 'instance:b' });
    }
    if (url.pathname === '/api/hashi/connections/b/select') {
      connection = 'b';
      return json({ ok: true, hashi: { active_connection: connection }, agents: [] });
    }
    throw new Error(`unexpected ${url.pathname}`);
  };
  const host = target();
  const grace = installConnectionGraceFetch({ target: host, fetchImpl: fake, now: () => 1_000 });
  try {
    await host.fetch('/api/system');
    await host.fetch('/api/config');

    const staleOverview = host.fetch('/api/agents/agent/overview');
    await host.fetch('/api/hashi/connections/b/select', { method: 'POST' });

    releaseOverview(json({ id: 'agent', online: true, summary: 'instance:a' }));
    await staleOverview;

    assert.equal(grace.getState().genericCacheEntries, 0, 'a stale HASHI4 body must not enter the new connection cache');
  } finally {
    grace.uninstall();
  }
});
