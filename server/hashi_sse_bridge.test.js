import assert from 'node:assert/strict';
import test from 'node:test';

import { HashiSseBridge } from './hashi_sse_bridge.js';

function createFakeRegistry(connection, sharedToken = 'test-shared-token-123456') {
  let current = connection;
  return {
    active: () => current,
    setActive: (next) => { current = next; },
    sharedToken: () => sharedToken,
  };
}

function createFakeEventBus() {
  const published = [];
  return {
    published,
    publish(event) { published.push(event); return event; },
  };
}

function sseResponseFromChunks(chunks) {
  return {
    ok: true,
    status: 200,
    headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'text/event-stream' : null) },
    body: sseStreamFromChunks(chunks),
  };
}

function sseStreamFromChunks(chunks) {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(encoder.encode(chunks[index]));
        index += 1;
      } else {
        controller.close();
      }
    },
  });
}

function readyFrame(instanceId = 'HASHI4') {
  return `event: ready\ndata: {"ok":true,"instance_id":"${instanceId}","seq":0}\n\n`;
}

const CHANGE_FRAME = 'id: 1\nevent: change\ndata: {"seq":1,"agent_id":"zelda","session_id":"ses_1","kind":"assistant.output.available","run_id":"run_1","ts":123.4}\n\n';

test('HashiSseBridge relays upstream HASHI session changes and sse_state to Workbench event bus', async () => {
  const registry = createFakeRegistry({
    id: 'hashi4',
    remote_url: 'http://127.0.0.1:18806',
    enabled: true,
  });
  const events = createFakeEventBus();
  const livenessCalls = [];
  let seenHeaders = null;

  const fetchImpl = async (_url, init) => {
    seenHeaders = init.headers;
    return sseResponseFromChunks([
      readyFrame(),
      ': keepalive\n\n',
      CHANGE_FRAME,
    ]);
  };

  const bridge = new HashiSseBridge({
    registry,
    events,
    fetchImpl,
    onHashiLiveness: (obs) => livenessCalls.push(obs),
    reconnectBaseMs: 60_000,
  });

  bridge.start();
  await new Promise((resolve) => setTimeout(resolve, 40));
  bridge.stop();

  assert.equal(seenHeaders?.Accept, 'text/event-stream');
  assert.ok(seenHeaders?.['X-Hashi-Auth-Scheme'] || seenHeaders?.['x-hashi-auth-scheme']);
  const change = events.published.find((ev) => ev.type === 'hashi.session_change');
  assert.ok(change, `expected hashi.session_change in ${JSON.stringify(events.published)}`);
  assert.equal(change.connection_id, 'hashi4');
  assert.equal(change.agent_id, 'zelda');
  assert.equal(change.session_id, 'ses_1');
  assert.equal(change.kind, 'assistant.output.available');
  assert.equal(change.run_id, 'run_1');
  assert.ok(events.published.some((ev) => ev.type === 'hashi.sse_state' && ev.state === 'connected'));
  assert.ok(livenessCalls.some((item) => item.hashiStatus === 'active' && item.workbenchOnline === true));
  // Minimal contract: no URL, no credentials, no internal fields on the bus.
  assert.equal('remote_url' in change, false);
  assert.equal('shared_token' in change, false);
});

test('HashiSseBridge gracefully marks older HASHI backends (404) as unsupported without retry storms', async () => {
  const registry = createFakeRegistry({
    id: 'hashi_old',
    remote_url: 'http://127.0.0.1:18801',
    enabled: true,
  });
  const events = createFakeEventBus();
  let calls = 0;

  const bridge = new HashiSseBridge({
    registry,
    events,
    fetchImpl: async () => {
      calls += 1;
      return { ok: false, status: 404, body: null };
    },
    reconnectBaseMs: 50,
  });

  bridge.start();
  await new Promise((resolve) => setTimeout(resolve, 140));
  assert.equal(bridge.publicState().state, 'unsupported');
  assert.equal(bridge.publicState().supported, false);
  assert.equal(calls, 1);
  bridge.stop();
});

test('a peer that never answers the request headers is a temporary failure, not an unsupported stream', async () => {
  const registry = createFakeRegistry({
    id: 'hashi_slow',
    remote_url: 'http://127.0.0.1:18899',
    enabled: true,
  });
  const events = createFakeEventBus();
  let calls = 0;

  const bridge = new HashiSseBridge({
    registry,
    events,
    headersTimeoutMs: 60,
    reconnectBaseMs: 50,
    fetchImpl: (_url, init) => {
      calls += 1;
      // Accept the request and never answer: only the headers bound can end it.
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    },
  });

  bridge.start();
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.notEqual(bridge.publicState().state, 'unsupported');
  assert.equal(bridge.publicState().supported, true);
  assert.ok(calls >= 2, 'the bridge retries instead of demoting the stream');
  bridge.stop();
});

test('HashiSseBridge propagates 503 hashi_inactive immediately and wakes on notifyConnectionActive', async () => {
  const registry = createFakeRegistry({
    id: 'hashi4',
    remote_url: 'http://127.0.0.1:18806',
    enabled: true,
  });
  const events = createFakeEventBus();
  const livenessCalls = [];
  let online = false;

  const bridge = new HashiSseBridge({
    registry,
    events,
    fetchImpl: async () => {
      if (!online) {
        return {
          ok: false,
          status: 503,
          json: async () => ({
            ok: false,
            remote_alive: true,
            hashi_status: 'inactive',
            can_start: true,
            reason_code: 'hashi_inactive',
          }),
        };
      }
      return sseResponseFromChunks([readyFrame()]);
    },
    onHashiLiveness: (obs) => livenessCalls.push(obs),
    reconnectBaseMs: 60_000,
  });

  bridge.start();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(bridge.publicState().state, 'inactive');
  assert.equal(livenessCalls[0]?.hashiStatus, 'inactive');
  assert.equal(livenessCalls[0]?.workbenchOnline, false);
  assert.equal(livenessCalls[0]?.canStartHashi, true);

  online = true;
  bridge.notifyConnectionActive('hashi4');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok(events.published.some((ev) => ev.type === 'hashi.sse_state' && ev.state === 'connected'));
  bridge.stop();
});

test('HTTP 200 with non-SSE content type never becomes connected', async () => {
  const registry = createFakeRegistry({ id: 'hashi4', remote_url: 'http://127.0.0.1:18806' });
  const events = createFakeEventBus();
  let calls = 0;

  const bridge = new HashiSseBridge({
    registry,
    events,
    fetchImpl: async () => {
      calls += 1;
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'text/html' },
        body: sseStreamFromChunks(['<!doctype html><html>login page</html>']),
      };
    },
    reconnectBaseMs: 30,
  });

  bridge.start();
  await new Promise((resolve) => setTimeout(resolve, 120));
  bridge.stop();
  assert.ok(!events.published.some((ev) => ev.type === 'hashi.sse_state' && ev.state === 'connected'));
  assert.ok(events.published.some((ev) => ev.type === 'hashi.sse_state' && ev.state === 'connecting'));
  assert.ok(calls >= 2, 'pseudo-200 endpoint must be retried');
});

test('legacy direct-API mode accepts a well-formed ready identity and connects', async () => {
  const registry = createFakeRegistry(null); // no active connection -> legacy path
  const events = createFakeEventBus();
  let seenUrl = null;

  const bridge = new HashiSseBridge({
    registry,
    events,
    legacyApiBaseUrl: 'http://127.0.0.1:18804',
    fetchImpl: async (url) => {
      seenUrl = url;
      return sseResponseFromChunks([readyFrame('HASHI6'), CHANGE_FRAME]);
    },
    reconnectBaseMs: 60_000,
  });

  bridge.start();
  await new Promise((resolve) => setTimeout(resolve, 40));
  bridge.stop();

  assert.ok(String(seenUrl).includes('/api/v2/frontend/events/stream'));
  assert.ok(events.published.some((ev) => ev.type === 'hashi.sse_state' && ev.state === 'connected'));
  assert.ok(events.published.some((ev) => ev.type === 'hashi.session_change' && ev.agent_id === 'zelda'));
});

test('wrong instance_id in ready frame never becomes connected', async () => {
  const registry = createFakeRegistry({ id: 'hashi4', remote_url: 'http://127.0.0.1:18806' });
  const events = createFakeEventBus();

  const bridge = new HashiSseBridge({
    registry,
    events,
    fetchImpl: async () => sseResponseFromChunks([readyFrame('HASHI9')]),
    reconnectBaseMs: 60_000,
  });

  bridge.start();
  await new Promise((resolve) => setTimeout(resolve, 40));
  bridge.stop();
  assert.ok(!events.published.some((ev) => ev.type === 'hashi.sse_state' && ev.state === 'connected'));
  assert.ok(events.published.some((ev) => ev.type === 'hashi.sse_state' && ev.state === 'disconnected'));
});

test('upstream abrupt disconnect reconnects and publishes resumed catch-up signal', async () => {
  const registry = createFakeRegistry({ id: 'hashi4', remote_url: 'http://127.0.0.1:18806' });
  const events = createFakeEventBus();
  let calls = 0;

  const bridge = new HashiSseBridge({
    registry,
    events,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        // Stream that dies right after the ready frame.
        return sseResponseFromChunks([readyFrame()]);
      }
      return sseResponseFromChunks([readyFrame(), CHANGE_FRAME]);
    },
    reconnectBaseMs: 20,
  });

  bridge.start();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok(events.published.some((ev) => ev.type === 'hashi.sse_state' && ev.state === 'connected'));
  // Reconnect after upstream EOF: state connected again with resumed:true so
  // the browser immediately refetches the current session once.
  await new Promise((resolve) => setTimeout(resolve, 80));
  bridge.stop();
  const connectedEvents = events.published.filter((ev) => ev.type === 'hashi.sse_state' && ev.state === 'connected');
  assert.ok(connectedEvents.length >= 2, `expected reconnect, got ${JSON.stringify(events.published)}`);
  assert.equal(connectedEvents[connectedEvents.length - 1].resumed, true);
  assert.ok(events.published.some((ev) => ev.type === 'hashi.session_change'));
  assert.ok(calls >= 2);
});

test('stalled stream with no bytes recovers via stall timeout', async () => {
  const registry = createFakeRegistry({ id: 'hashi4', remote_url: 'http://127.0.0.1:18806' });
  const events = createFakeEventBus();
  let calls = 0;

  const bridge = new HashiSseBridge({
    registry,
    events,
    fetchImpl: async (_url, init) => {
      calls += 1;
      if (calls === 1) {
        // Stream that validates ready and then never sends another byte.
        // Emulate real fetch semantics: aborting the request cancels the body.
        const encoder = new TextEncoder();
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'text/event-stream' },
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode(readyFrame()));
              init.signal?.addEventListener('abort', () => {
                try { controller.error(new Error('Aborted')); } catch { /* ignore */ }
              });
            },
            pull() { /* never pushes, never closes */ },
            cancel() {},
          }),
        };
      }
      return sseResponseFromChunks([readyFrame()]);
    },
    reconnectBaseMs: 20,
    stallTimeoutMs: 120,
  });

  bridge.start();
  await new Promise((resolve) => setTimeout(resolve, 260));
  bridge.stop();
  assert.ok(calls >= 2, `stalled stream must be aborted and reconnected, calls=${calls}`);
  const connectedEvents = events.published.filter((ev) => ev.type === 'hashi.sse_state' && ev.state === 'connected');
  assert.ok(connectedEvents.length >= 1);
});

test('unsupported mark recovers after backend upgrade via notifyConnectionActive', async () => {
  const registry = createFakeRegistry({ id: 'hashi_old', remote_url: 'http://127.0.0.1:18801' });
  const events = createFakeEventBus();
  let upgraded = false;

  const bridge = new HashiSseBridge({
    registry,
    events,
    fetchImpl: async () => {
      if (!upgraded) return { ok: false, status: 404, body: null };
      return sseResponseFromChunks([readyFrame('HASHI_OLD')]);
    },
    reconnectBaseMs: 50,
  });

  bridge.start();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(bridge.publicState().state, 'unsupported');

  upgraded = true;
  bridge.notifyConnectionActive('hashi_old');
  await new Promise((resolve) => setTimeout(resolve, 60));
  bridge.stop();
  assert.ok(events.published.some((ev) => ev.type === 'hashi.sse_state' && ev.state === 'connected'),
    `expected recovery after upgrade: ${JSON.stringify(events.published)}`);
});

test('unsupported mark re-probes automatically after the slow re-probe interval', async () => {
  const registry = createFakeRegistry({ id: 'hashi_old', remote_url: 'http://127.0.0.1:18801' });
  const events = createFakeEventBus();
  let calls = 0;
  let upgraded = false;

  const bridge = new HashiSseBridge({
    registry,
    events,
    fetchImpl: async () => {
      calls += 1;
      if (!upgraded) return { ok: false, status: 404, body: null };
      return sseResponseFromChunks([readyFrame('HASHI_OLD')]);
    },
    reconnectBaseMs: 50,
    unsupportedReprobeMs: 150,
  });

  bridge.start();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(bridge.publicState().state, 'unsupported');
  assert.equal(calls, 1);

  upgraded = true;
  await new Promise((resolve) => setTimeout(resolve, 240));
  bridge.stop();
  assert.ok(events.published.some((ev) => ev.type === 'hashi.sse_state' && ev.state === 'connected'),
    `expected automatic reprobe recovery: ${JSON.stringify(events.published)}`);
});

test('A/B instance switch never applies old instance events to the new instance', async () => {
  const registry = createFakeRegistry({ id: 'hashi4', remote_url: 'http://127.0.0.1:18806' });
  const events = createFakeEventBus();
  let releaseOldChunk = null;
  const oldGate = new Promise((resolve) => { releaseOldChunk = resolve; });
  let currentInstance = 'hashi4';
  let switched = false;

  const bridge = new HashiSseBridge({
    registry,
    events,
    fetchImpl: async () => {
      if (!switched) {
        // Old connection: ready validated, then a pending change chunk that is
        // only released after the switch.
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'text/event-stream' },
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(readyFrame('HASHI4')));
              void oldGate.then(() => {
                controller.enqueue(new TextEncoder().encode(
                  'event: change\ndata: {"seq":2,"agent_id":"zelda","session_id":"ses_1","kind":"stale.from.old","run_id":"run_1"}\n\n'));
                controller.close();
              });
            },
            cancel() {},
          }),
        };
      }
      currentInstance = 'hashi3';
      return sseResponseFromChunks([
        readyFrame('HASHI3'),
        'event: change\ndata: {"seq":3,"agent_id":"zelda","session_id":"ses_1","kind":"fresh.from.new","run_id":"run_1"}\n\n',
      ]);
    },
    reconnectBaseMs: 60_000,
  });

  bridge.start();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok(events.published.some((ev) => ev.type === 'hashi.sse_state' && ev.state === 'connected' && ev.connection_id === 'hashi4'));

  switched = true;
  registry.setActive({ id: 'hashi3', remote_url: 'http://127.0.0.1:18807' });
  bridge.syncActiveConnection({ force: true });
  await new Promise((resolve) => setTimeout(resolve, 30));
  releaseOldChunk();
  await new Promise((resolve) => setTimeout(resolve, 40));
  bridge.stop();

  const changes = events.published.filter((ev) => ev.type === 'hashi.session_change');
  assert.ok(changes.some((ev) => ev.connection_id === 'hashi3' && ev.kind === 'fresh.from.new'));
  assert.ok(!changes.some((ev) => ev.connection_id === 'hashi4' && ev.kind === 'stale.from.old'),
    `stale old-instance event leaked: ${JSON.stringify(changes)}`);
});

test('publisher rejection never breaks the upstream stream or the reconnect state machine', async () => {
  const registry = createFakeRegistry({ id: 'hashi4', remote_url: 'http://127.0.0.1:18806' });
  const published = [];
  const events = {
    published,
    publish(event) {
      published.push(event);
      if (event.type === 'hashi.session_change') throw new Error('unsafe field rejected');
      return event;
    },
  };
  let calls = 0;

  const bridge = new HashiSseBridge({
    registry,
    events,
    fetchImpl: async () => {
      calls += 1;
      const encoder = new TextEncoder();
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'text/event-stream' },
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(readyFrame()));
            controller.enqueue(encoder.encode(CHANGE_FRAME));
            controller.enqueue(encoder.encode(
              'id: 2\nevent: change\ndata: {"seq":2,"agent_id":"zelda","session_id":"ses_1","kind":"assistant.output.available"}\n\n'));
            // Stream stays open: a rejected publish must not kill it.
          },
          pull() {},
          cancel() {},
        }),
      };
    },
    reconnectBaseMs: 20,
  });

  bridge.start();
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(bridge.publicState().state, 'connected');
  bridge.stop();
  assert.equal(calls, 1, 'publisher rejection must not cause reconnect churn');
  assert.ok(published.some((ev) => ev.type === 'hashi.sse_state' && ev.state === 'connected'));
});

test('a relay-only instance never subscribes to the local loopback stream endpoint', async () => {
  const registry = createFakeRegistry({
    id: 'studio', remote_url: 'http://127.0.0.1:8765', enabled: true, transport: 'exchange',
  });
  const events = createFakeEventBus();
  const fetchedUrls = [];
  const bridge = new HashiSseBridge({
    registry,
    events,
    fetchImpl: async (url) => {
      fetchedUrls.push(String(url));
      return sseResponseFromChunks([readyFrame('HASHI5')]);
    },
    reconnectBaseMs: 60_000,
  });

  bridge.start();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(fetchedUrls.length, 0, 'must not request the local loopback stream for a relay-only target');
  assert.equal(bridge.state, 'unsupported');
  assert.deepEqual(bridge.publicState(), {
    state: 'unsupported',
    connection_id: 'studio',
    supported: false,
    reason: 'exchange_relay_stream_unsupported',
    transport: 'exchange',
  });
  const boundary = events.published.find((event) => event.type === 'hashi.sse_state');
  assert.equal(boundary?.reason, 'exchange_relay_stream_unsupported');
  assert.equal(boundary?.transport, 'exchange');

  // Switching back to a direct instance opens the direct stream and clears the boundary.
  registry.setActive({ id: 'hashi5', remote_url: 'http://192.168.0.50:8765', enabled: true });
  bridge.syncActiveConnection({ force: true });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(fetchedUrls[0], 'http://192.168.0.50:8765/workbench/v1/proxy/api/v2/frontend/events/stream');
  assert.equal(bridge.publicState().reason, undefined);
  assert.equal(bridge.publicState().transport, undefined);
  bridge.stop();
});
