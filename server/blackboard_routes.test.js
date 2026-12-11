import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import { createBlackboardRouter } from './blackboard_routes.js';

function jsonResponse(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

async function startServer(overrides = {}) {
  const calls = [];
  const gateway = overrides.gateway || {
    request: async (path, init, connectionId) => {
      calls.push({ path, init, connectionId });
      if (path.includes('/missing')) return jsonResponse(404, { error: 'nope' });
      if (path.includes('/broken')) return jsonResponse(200, 'not json at all');
      return jsonResponse(200, { ok: true, echoed: path });
    },
  };
  const app = express();
  app.use('/api/v1/blackboards', createBlackboardRouter({
    gateway,
    getActiveConnection: overrides.getActiveConnection || (() => ({ id: 'conn-1' })),
    listConnections: overrides.listConnections || (() => [
      { id: 'conn-1', instance: 'inst-a' },
      { id: 'conn-2', instance: 'inst-b' },
    ]),
    ...(overrides.router || {}),
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    calls,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('a list that names an instance is answered by that instance, not the active one', async (t) => {
  const { base, calls, close } = await startServer();
  t.after(close);

  const pinned = await fetch(`${base}/api/v1/blackboards?instance=inst-b`);
  assert.equal(pinned.status, 200);
  assert.equal(calls[calls.length - 1].connectionId, 'conn-2', 'the named instance answers the list');

  const plain = await fetch(`${base}/api/v1/blackboards`);
  assert.equal(plain.status, 200);
  assert.equal(calls[calls.length - 1].connectionId, 'conn-1', 'an unnamed list keeps using the active connection');
});

test('without an active HASHI connection the proxy answers a machine-readable 503', async (t) => {
  const server = await startServer({ getActiveConnection: () => null });
  t.after(() => server.close());
  const response = await fetch(`${server.base}/api/v1/blackboards/bb_1?instance=inst-a`);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false, error_code: 'blackboard_backend_unavailable' });
  assert.equal(server.calls.length, 0);
});

test('a document read is forwarded to the active connection and passed through', async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const response = await fetch(`${server.base}/api/v1/blackboards/bb_1?agent=may&instance=inst-a`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, echoed: '/api/v1/blackboards/bb_1' });
  assert.equal(server.calls.length, 1);
  assert.equal(server.calls[0].connectionId, 'conn-1');
  assert.equal(server.calls[0].init.method, 'GET');
});

test('an unknown document is reported as such, not as a server error', async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const response = await fetch(`${server.base}/api/v1/blackboards/missing-1?instance=inst-a`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { ok: false, error_code: 'blackboard_not_found' });
});

test('a path-shaped id never reaches HASHI', async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const response = await fetch(`${server.base}/api/v1/blackboards/..%2Fescape?instance=inst-a`);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error_code, 'blackboard_invalid_id');
  assert.equal(server.calls.length, 0);
});

test('state reports require a snapshot and are forwarded as one', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const empty = await fetch(`${server.base}/api/v1/blackboards/bb_1/state?instance=inst-a`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(empty.status, 400);
  assert.equal((await empty.json()).error_code, 'blackboard_state_required');

  const ok = await fetch(`${server.base}/api/v1/blackboards/bb_1/state?instance=inst-a`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ state: { slide: 3 } }),
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(server.calls[0].init.body), { state: { slide: 3 }, events: [] });
});

test('a report that only carries events forwards no state', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const response = await fetch(`${server.base}/api/v1/blackboards/bb_1/state?instance=inst-a`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ state: null, events: [{ type: 'pick', data: { choice: 'B' } }] }),
  });
  assert.equal(response.status, 200);

  const forwarded = JSON.parse(server.calls[0].init.body);
  // The whole point: this page's copy of the state is older than what HASHI
  // holds, so an event-only report must not carry one and overwrite it.
  assert.equal('state' in forwarded, false, 'no state key is forwarded');
  assert.deepEqual(forwarded.events, [{ type: 'pick', data: { choice: 'B' } }]);
  assert.equal(server.calls[0].path, '/api/v1/blackboards/bb_1/state');
});

test('a report with neither a state nor events is refused', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const response = await fetch(`${server.base}/api/v1/blackboards/bb_1/state?instance=inst-a`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ state: null, events: [] }),
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error_code, 'blackboard_state_required');
  assert.equal(server.calls.length, 0, 'nothing reaches HASHI');
});

test('synthesised audio is read through the same connection and instance', async (t) => {
  const bytes = Buffer.from('OggS-real-audio-bytes');
  const audioCalls = [];
  const gateway = {
    request: async (path, init, connectionId) => {
      audioCalls.push({ path, init, connectionId });
      if (path.includes('/missing-audio')) {
        return { status: 404, ok: false, headers: { get: () => null } };
      }
      return {
        status: 200,
        ok: true,
        headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'audio/ogg' : null) },
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
      };
    },
  };
  const server = await startServer({ gateway });
  t.after(() => server.close());

  const response = await fetch(
    `${server.base}/api/v1/blackboards/bb_1/audio/${'a1b2c3d4'.repeat(4)}.ogg?instance=inst-b`,
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'audio/ogg');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  assert.equal(audioCalls[0].path, `/api/v1/blackboards/bb_1/audio/${'a1b2c3d4'.repeat(4)}.ogg`);
  assert.equal(audioCalls[0].connectionId, 'conn-2', 'the instance in the URL picks the connection');

  const missing = await fetch(`${server.base}/api/v1/blackboards/bb_1/audio/missing-audio.ogg?instance=inst-b`);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error_code, 'blackboard_audio_not_found', 'a gone recording is named, not a bare 404');

  const escaped = await fetch(
    `${server.base}/api/v1/blackboards/bb_1/audio/${encodeURIComponent('../../secret.txt')}?instance=inst-b`,
  );
  assert.equal(escaped.status, 400);
  assert.equal((await escaped.json()).error_code, 'blackboard_invalid_audio');
  assert.equal(audioCalls.length, 2, 'a path-shaped audio name never reaches HASHI');
});

test('narration synthesis keeps the text and passes language and voice', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const empty = await fetch(`${server.base}/api/v1/blackboards/bb_1/tts?instance=inst-a`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '   ' }),
  });
  assert.equal(empty.status, 400);

  await fetch(`${server.base}/api/v1/blackboards/bb_1/tts?instance=inst-a`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'Hello there', language: 'en', voice: 'af_bella' }),
  });
  assert.deepEqual(JSON.parse(server.calls[0].init.body), { text: 'Hello there', language: 'en', voice: 'af_bella' });
});

test('a non-JSON answer and an unreachable HASHI are both reported honestly', async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const broken = await fetch(`${server.base}/api/v1/blackboards/broken-1?instance=inst-a`);
  assert.equal(broken.status, 502);
  assert.equal((await broken.json()).error_code, 'blackboard_invalid_response');

  const throwing = await startServer({ gateway: { request: async () => { throw new Error('boom'); } } });
  t.after(() => throwing.close());
  const down = await fetch(`${throwing.base}/api/v1/blackboards/bb_1?instance=inst-a`);
  assert.equal(down.status, 503);
  assert.equal((await down.json()).error_code, 'blackboard_backend_unavailable');
});

test('a Blackboard call must name the instance it is bound to', async (t) => {
  const server = await startServer();
  t.after(server.close);

  const missing = await fetch(`${server.base}/api/v1/blackboards/bb_1`);
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).error_code, 'blackboard_instance_required');

  const unknown = await fetch(`${server.base}/api/v1/blackboards/bb_1?instance=inst-zzz`);
  assert.equal(unknown.status, 409);
  assert.equal((await unknown.json()).error_code, 'blackboard_instance_unknown');
});

test('the named instance decides which connection is used', async (t) => {
  const server = await startServer({
    gateway: {
      request: async (path, init, connectionId) => {
        server.calls.push({ path, connectionId });
        return jsonResponse(200, { blackboard: { blackboard_id: 'bb_1', instance: 'inst-b', entries: [] } });
      },
    },
  });
  t.after(server.close);

  const read = await fetch(`${server.base}/api/v1/blackboards/bb_1?instance=inst-b`);
  assert.equal(read.status, 200);
  assert.equal(server.calls.at(-1).connectionId, 'conn-2');
  assert.equal((await read.json()).blackboard.instance, 'inst-b');
});

test('a document that belongs to another instance is refused, not rendered', async (t) => {
  const server = await startServer({
    gateway: {
      request: async (path, init, connectionId) => {
        server.calls.push({ path, connectionId });
        return jsonResponse(200, { blackboard: { blackboard_id: 'bb_1', instance: 'inst-a', entries: [] } });
      },
    },
  });
  t.after(server.close);

  const read = await fetch(`${server.base}/api/v1/blackboards/bb_1?instance=inst-b`);
  assert.equal(read.status, 409);
  const body = await read.json();
  assert.equal(body.error_code, 'blackboard_instance_mismatch');
  assert.equal(body.board_instance, 'inst-a');
  assert.equal(server.calls.at(-1).connectionId, 'conn-2');
});

test('a deep link naming a real HASHI instance resolves through the gateway identity', async (t) => {
  const calls = [];
  const gateway = {
    request: async (requestPath, init, connectionId) => {
      calls.push({ requestPath, init, connectionId });
      return jsonResponse(200, { ok: true, instance: 'inst-a' });
    },
    verifiedInstanceId: async (id) => ({ 'conn-1': 'inst-a', 'conn-2': 'inst-b' }[id] || null),
  };
  const app = express();
  app.use('/api/v1/blackboards', createBlackboardRouter({
    gateway,
    getActiveConnection: () => ({ id: 'conn-2' }),
    // The production registry carries id/display_name/remote_url/enabled only.
    listConnections: () => ([
      { id: 'conn-1', display_name: 'Studio', remote_url: 'https://a.example', enabled: true },
      { id: 'conn-2', display_name: 'Bench', remote_url: 'https://b.example', enabled: true },
    ]),
  }));
  const listener = await new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
  t.after(() => {
    listener.closeAllConnections();
    return new Promise((resolve) => listener.close(resolve));
  });
  const base = `http://127.0.0.1:${listener.address().port}`;

  const response = await fetch(`${base}/api/v1/blackboards/bb_1?instance=inst-a`);
  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].connectionId, 'conn-1', 'resolved by verified identity, not by the active connection');
});

test('an instance no connection verifies is still refused', async (t) => {
  const gateway = {
    request: async () => jsonResponse(200, { ok: true }),
    verifiedInstanceId: async () => null,
  };
  const app = express();
  app.use('/api/v1/blackboards', createBlackboardRouter({
    gateway,
    getActiveConnection: () => ({ id: 'conn-1' }),
    listConnections: () => ([{ id: 'conn-1', display_name: 'Studio', enabled: true }]),
  }));
  const listener = await new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
  t.after(() => {
    listener.closeAllConnections();
    return new Promise((resolve) => listener.close(resolve));
  });
  const base = `http://127.0.0.1:${listener.address().port}`;
  const response = await fetch(`${base}/api/v1/blackboards/bb_1?instance=inst-z`);
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error_code, 'blackboard_instance_unknown');
});

test('a state report carries the document events through to HASHI', async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const events = [
    { type: 'pressed', data: { id: 'b1', n: 2 }, at: '2026-12-08T00:00:00.000Z' },
    { type: 'emit', data: { kind: 'quiz', answer: 'a' }, at: '2026-12-08T00:00:01.000Z' },
  ];
  const response = await fetch(`${server.base}/api/v1/blackboards/bb_1/state?instance=inst-a`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ state: { slide: 2 }, events }),
  });
  assert.equal(response.status, 200);
  const forwarded = JSON.parse(server.calls[0].init.body);
  assert.deepEqual(forwarded.state, { slide: 2 });
  assert.deepEqual(forwarded.events, events, 'the event payload reaches HASHI, not only its name');
});

test('an instance identity resolves in the casing HASHI publishes or the link uses', async (t) => {
  const calls = [];
  const gateway = {
    request: async (requestPath, init, connectionId) => {
      calls.push({ requestPath, connectionId });
      return jsonResponse(200, { ok: true, instance: 'HASHI3' });
    },
    // HASHI publishes its instance id in its own casing.
    verifiedInstanceId: async (id) => ({ 'conn-1': 'HASHI3', 'conn-2': 'HASHI9' }[id] || null),
  };
  const app = express();
  app.use('/api/v1/blackboards', createBlackboardRouter({
    gateway,
    getActiveConnection: () => ({ id: 'conn-2' }),
    listConnections: () => ([
      { id: 'conn-1', display_name: 'Studio', remote_url: 'https://a.example', enabled: true },
      { id: 'conn-2', display_name: 'Bench', remote_url: 'https://b.example', enabled: true },
    ]),
  }));
  const listener = await new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
  t.after(() => {
    listener.closeAllConnections();
    return new Promise((resolve) => listener.close(resolve));
  });
  const base = `http://127.0.0.1:${listener.address().port}`;

  // The deep link Workbench writes uses the identity HASHI published.
  const published = await fetch(`${base}/api/v1/blackboards/bb_1?instance=HASHI3`);
  assert.equal(published.status, 200, 'the published casing resolves');
  // A link someone typed in lower case must reach the same instance, not 409.
  const typed = await fetch(`${base}/api/v1/blackboards/bb_1?instance=hashi3`);
  assert.equal(typed.status, 200, 'a lower-case link resolves to the same instance');
  assert.deepEqual(calls.map((call) => call.connectionId), ['conn-1', 'conn-1']);

  // A different instance still cannot borrow that board.
  const other = await fetch(`${base}/api/v1/blackboards/bb_1?instance=HASHI9`);
  assert.equal(other.status, 409);
  assert.equal((await other.json()).error_code, 'blackboard_instance_mismatch');
});

test('an event-only report never overwrites a newer save from elsewhere', async (t) => {
  // Stand in for HASHI's store: a state is written only when the report carries
  // one, which is exactly the rule that made a stale snapshot destructive.
  const store = { state: { slide: 12 } };
  const gateway = {
    request: async (path, init) => {
      if (path.endsWith('/state')) {
        const body = JSON.parse(init.body);
        if (body.state !== undefined) store.state = body.state;
      }
      return jsonResponse(200, { ok: true, blackboard: { instance: 'inst-a' } });
    },
  };
  const server = await startServer({ gateway });
  t.after(() => server.close());

  const response = await fetch(`${server.base}/api/v1/blackboards/bb_1/state?instance=inst-a`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ state: null, events: [{ type: 'pick' }] }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(store.state, { slide: 12 }, 'the newer save made elsewhere survives the event');
});

test('a picture the board took is forwarded with its request id, unchanged', async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const png = `data:image/png;base64,${Buffer.from('not-really-a-png').toString('base64')}`;
  const response = await fetch(`${server.base}/api/v1/blackboards/bb_6/screenshot?instance=inst-a`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ request_id: 'req-1', screenshot: png, reason: '' }),
  });
  assert.equal(response.status, 200);
  const forwarded = server.calls.at(-1);
  assert.equal(forwarded.path, '/api/v1/blackboards/bb_6/screenshot');
  const body = JSON.parse(forwarded.init.body);
  assert.equal(body.request_id, 'req-1');
  assert.equal(body.screenshot, png, 'the bytes reach HASHI untouched');
  assert.equal(forwarded.connectionId, 'conn-1');
});

test('a board that cannot be captured says so instead of sending a picture', async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const response = await fetch(`${server.base}/api/v1/blackboards/bb_6/screenshot?instance=inst-a`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ request_id: 'req-2', screenshot: null, reason: 'not_capturable' }),
  });
  assert.equal(response.status, 200);
  const body = JSON.parse(server.calls.at(-1).init.body);
  assert.equal(body.screenshot, null, 'no picture is invented');
  assert.equal(body.reason, 'not_capturable');
});

test('only an image data URL is accepted, and a bad one never reaches HASHI', async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const before = server.calls.length;
  for (const screenshot of ['data:text/html;base64,PHNjcmlwdD4=', 'https://example.com/a.png', 'data:image/png;base64,<script>']) {
    const response = await fetch(`${server.base}/api/v1/blackboards/bb_6/screenshot?instance=inst-a`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ screenshot }),
    });
    assert.equal(response.status, 400, `${screenshot.slice(0, 24)} is refused`);
    assert.equal((await response.json()).error_code, 'blackboard_invalid_screenshot');
  }
  assert.equal(server.calls.length, before, 'nothing was forwarded');
});

test('an on-demand capture takes the board that is open and answers its caller', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  // An Agent asks for one picture of a board it is watching.
  const opened = await fetch(`${server.base}/api/v1/blackboards/bb_6/capture-requests?instance=inst-a`, { method: 'POST' });
  assert.equal(opened.status, 202);
  const { request_id: requestId } = await opened.json();
  assert.match(requestId, /^cap_/);

  // A second ask for another board must not be answered by this one.
  const other = await fetch(`${server.base}/api/v1/blackboards/bb_7/capture-requests?instance=inst-a`, { method: 'POST' });
  const otherId = (await other.json()).request_id;
  assert.notEqual(otherId, requestId);

  // The page showing bb_6 asks what to capture and gets exactly that ask.
  const claim = await fetch(`${server.base}/api/v1/blackboards/bb_6/capture-requests?instance=inst-a`);
  assert.equal((await claim.json()).request_id, requestId);

  // Its answer comes home through the screenshot route, keyed by that request.
  const posted = await fetch(`${server.base}/api/v1/blackboards/bb_6/screenshot?instance=inst-a`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ request_id: requestId, screenshot: 'data:image/png;base64,AAAA' }),
  });
  assert.equal(posted.status, 200);

  const result = await fetch(`${server.base}/api/v1/blackboards/bb_6/capture-requests/${requestId}?instance=inst-a`);
  const answer = await result.json();
  assert.equal(answer.status, 'ready');
  assert.equal(answer.screenshot, 'data:image/png;base64,AAAA');

  // The board nobody was showing is reported as not open, not left hanging.
  const missed = await fetch(`${server.base}/api/v1/blackboards/bb_7/capture-requests/${otherId}?instance=inst-a&wait=1`);
  const missedBody = await missed.json();
  assert.equal(missedBody.status, 'board_not_open');
  assert.equal(missedBody.screenshot, null);
});

test('a picture taken for an Agent still comes back when HASHI cannot store it yet', async (t) => {
  // The storage route lives on the HASHI side and is not in every build; the
  // caller that asked for the picture must not lose it because of that.
  const server = await startServer({
    gateway: { request: async () => { throw new Error('connect ECONNREFUSED'); } },
  });
  t.after(() => server.close());

  const opened = await fetch(`${server.base}/api/v1/blackboards/bb_6/capture-requests?instance=inst-a`, { method: 'POST' });
  const { request_id: requestId } = await opened.json();
  await fetch(`${server.base}/api/v1/blackboards/bb_6/capture-requests?instance=inst-a`);

  const waiting = fetch(`${server.base}/api/v1/blackboards/bb_6/capture-requests/${requestId}?instance=inst-a&wait=1`)
    .then((response) => response.json());
  const posted = await fetch(`${server.base}/api/v1/blackboards/bb_6/screenshot?instance=inst-a`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ request_id: requestId, screenshot: 'data:image/png;base64,BBBB' }),
  });
  assert.equal(posted.status, 200, 'the page is not told its picture was lost');
  const postedBody = await posted.json();
  assert.equal(postedBody.forwarded, false);
  assert.equal(postedBody.error_code, 'blackboard_backend_unavailable');
  assert.equal(postedBody.request_id, requestId);

  const answer = await waiting;
  assert.equal(answer.status, 'ready');
  assert.equal(answer.screenshot, 'data:image/png;base64,BBBB');
});

test('an ask for one instance is never claimed by a page on another', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const opened = await fetch(`${server.base}/api/v1/blackboards/bb_6/capture-requests?instance=inst-b`, { method: 'POST' });
  assert.equal(opened.status, 202);

  const wrongInstance = await fetch(`${server.base}/api/v1/blackboards/bb_6/capture-requests?instance=inst-a`);
  assert.equal((await wrongInstance.json()).request_id, '', 'a page on inst-a must not take inst-b work');

  const rightInstance = await fetch(`${server.base}/api/v1/blackboards/bb_6/capture-requests?instance=INST-B`);
  assert.notEqual((await rightInstance.json()).request_id, '', 'instance names match without case');
});

test('a capture the page took for nobody keeps the old hard-failure answers', async (t) => {
  const server = await startServer({
    gateway: { request: async () => { throw new Error('connect ECONNREFUSED'); } },
  });
  t.after(() => server.close());

  const posted = await fetch(`${server.base}/api/v1/blackboards/bb_6/screenshot?instance=inst-a`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ screenshot: 'data:image/png;base64,CCCC' }),
  });
  assert.equal(posted.status, 503);
  assert.equal((await posted.json()).error_code, 'blackboard_backend_unavailable');
});

test('a picture is only filed for the board that asked, never for another one', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const opened = await fetch(`${server.base}/api/v1/blackboards/bb_7/capture-requests?instance=inst-a`, { method: 'POST' });
  assert.equal(opened.status, 202);
  const { request_id: requestId } = await opened.json();

  const foreignRead = await fetch(`${server.base}/api/v1/blackboards/bb_8/capture-requests/${requestId}?instance=inst-a`);
  assert.equal(foreignRead.status, 200);
  assert.equal((await foreignRead.json()).status, 'unknown', 'another board cannot read this request at all');

  const ownRead = await fetch(`${server.base}/api/v1/blackboards/bb_7/capture-requests/${requestId}?instance=inst-a`);
  assert.equal((await ownRead.json()).status, 'pending', 'the board that asked still sees it waiting');

  const foreignSettle = await fetch(`${server.base}/api/v1/blackboards/bb_8/screenshot?instance=inst-a`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ request_id: requestId, screenshot: 'data:image/png;base64,QQQQ' }),
  });
  assert.equal(foreignSettle.status, 409, 'another board is refused outright');
  const foreignError = await foreignSettle.json();
  assert.equal(foreignError.error_code, 'blackboard_capture_request_foreign');

  const afterForeign = await fetch(`${server.base}/api/v1/blackboards/bb_7/capture-requests/${requestId}?instance=inst-a`);
  assert.equal((await afterForeign.json()).status, 'pending', 'another board must not file its picture as this answer');

  await fetch(`${server.base}/api/v1/blackboards/bb_7/screenshot?instance=inst-a`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ request_id: requestId, screenshot: 'data:image/png;base64,QQQQ' }),
  });

  const settled = await fetch(`${server.base}/api/v1/blackboards/bb_7/capture-requests/${requestId}?instance=inst-a`);
  const answer = await settled.json();
  assert.equal(answer.status, 'ready', 'the board that asked can still answer');
  assert.equal(answer.screenshot, 'data:image/png;base64,QQQQ');
});

test('an Agent asks once and gets the picture the open board took', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  // One call. While it waits, the page showing the board learns what to
  // capture and hands the pixels back.
  const asking = fetch(`${server.base}/api/v1/blackboards/bb_9/capture?instance=inst-a`, { method: 'POST' });
  let requestId = null;
  for (let attempt = 0; attempt < 60 && !requestId; attempt += 1) {
    const poll = await fetch(`${server.base}/api/v1/blackboards/bb_9/capture-requests?instance=inst-a`);
    const body = await poll.json();
    requestId = body.request_id || null;
    if (!requestId) await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(requestId, 'the open page was told to take a picture');
  const posted = await fetch(`${server.base}/api/v1/blackboards/bb_9/screenshot?instance=inst-a`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ request_id: requestId, screenshot: 'data:image/png;base64,CCCC' }),
  });
  assert.equal(posted.status, 200);

  const answer = await (await asking).json();
  assert.equal(answer.ok, true);
  assert.equal(answer.status, 'ready');
  assert.equal(answer.screenshot, 'data:image/png;base64,CCCC');
  assert.equal(answer.request_id, requestId);
});

test('a board that cannot be captured answers the one call with the reason', async (t) => {
  const server = await startServer();
  t.after(() => server.close());

  const asking = fetch(`${server.base}/api/v1/blackboards/bb_10/capture?instance=inst-a`, { method: 'POST' });
  let requestId = null;
  for (let attempt = 0; attempt < 60 && !requestId; attempt += 1) {
    const poll = await fetch(`${server.base}/api/v1/blackboards/bb_10/capture-requests?instance=inst-a`);
    const body = await poll.json();
    requestId = body.request_id || null;
    if (!requestId) await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(requestId);
  await fetch(`${server.base}/api/v1/blackboards/bb_10/screenshot?instance=inst-a`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ request_id: requestId, screenshot: null, reason: 'not_capturable' }),
  });

  const answer = await (await asking).json();
  assert.equal(answer.ok, false);
  assert.equal(answer.screenshot, null);
  assert.equal(answer.reason, 'not_capturable');
});

test('a capture the caller gave up on is not handed to a board that opens later', async (t) => {
  // A short wait stands in for the real five seconds: the point is what happens
  // after a one-call capture has already answered.
  const server = await startServer({ router: { captureWaitMs: 120 } });
  t.after(() => server.close());

  // Nobody is showing the board, so the one call gives up and says so.
  const givingUp = await fetch(`${server.base}/api/v1/blackboards/bb_11/capture?instance=inst-a`, { method: 'POST' });
  const answer = await givingUp.json();
  assert.equal(answer.ok, false);
  assert.equal(answer.status, 'board_not_open');

  // The board opens a moment later. It must be handed nothing: that request
  // already went back unanswered to its caller.
  const stale = await (await fetch(`${server.base}/api/v1/blackboards/bb_11/capture-requests?instance=inst-a`)).json();
  assert.equal(stale.request_id, '');

  // Timing out and then opening the board is an ordinary sequence: the next
  // call still gets its picture.
  const asking = fetch(`${server.base}/api/v1/blackboards/bb_11/capture?instance=inst-a`, { method: 'POST' });
  let requestId = null;
  for (let attempt = 0; attempt < 60 && !requestId; attempt += 1) {
    const poll = await fetch(`${server.base}/api/v1/blackboards/bb_11/capture-requests?instance=inst-a`);
    requestId = (await poll.json()).request_id || null;
    if (!requestId) await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(requestId, 'the open page is told to take the fresh picture');
  await fetch(`${server.base}/api/v1/blackboards/bb_11/screenshot?instance=inst-a`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ request_id: requestId, screenshot: 'data:image/png;base64,EEEE' }),
  });
  const fresh = await (await asking).json();
  assert.equal(fresh.ok, true);
  assert.equal(fresh.screenshot, 'data:image/png;base64,EEEE');
});

test('a capture that was already answered is not offered to the page again', async (t) => {
  const server = await startServer({ router: { captureWaitMs: 2000 } });
  t.after(() => server.close());

  const asking = fetch(`${server.base}/api/v1/blackboards/bb_12/capture?instance=inst-a`, { method: 'POST' });
  let requestId = null;
  for (let attempt = 0; attempt < 60 && !requestId; attempt += 1) {
    const poll = await fetch(`${server.base}/api/v1/blackboards/bb_12/capture-requests?instance=inst-a`);
    requestId = (await poll.json()).request_id || null;
    if (!requestId) await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(requestId);
  await fetch(`${server.base}/api/v1/blackboards/bb_12/screenshot?instance=inst-a`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ request_id: requestId, screenshot: null, reason: 'not_capturable' }),
  });

  const answer = await (await asking).json();
  assert.equal(answer.ok, false);
  assert.equal(answer.reason, 'not_capturable');

  // The page polls again: the request its answer belonged to is finished, so
  // there is nothing left to claim.
  const again = await (await fetch(`${server.base}/api/v1/blackboards/bb_12/capture-requests?instance=inst-a`)).json();
  assert.equal(again.request_id, '');
});
