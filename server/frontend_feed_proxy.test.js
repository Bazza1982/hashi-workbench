import assert from 'node:assert/strict';
import test from 'node:test';

import { readFrontendFeed } from './frontend_feed_proxy.js';

const jsonResponse = (payload, status = 200) => new Response(JSON.stringify(payload), {
  status,
  headers: { 'Content-Type': 'application/json' },
});

test('the Workbench answer feed uses only the canonical FC v2 output route', async () => {
  const calls = [];
  const payload = await readFrontendFeed({
    bridgeRequest: async (path, init) => {
      calls.push({ path, init });
      return jsonResponse({
        ok: true,
        connector_id: 'backend_api',
        endpoint_id: 'ep_aaaaaaaaaaaaaaaaaaaaaaaa',
        session_id: 'ses-one',
        durable_events: [],
        ephemeral_events: [],
      });
    },
    sessionId: 'ses-one',
    requestId: 'req-one',
    runId: 'run-one',
    connectionId: 'hashi3',
    afterDurableSequence: 7,
    afterEphemeralSequence: 11,
    ephemeralEpoch: 17,
    limit: 128,
  });

  assert.equal(payload.connector_id, 'backend_api');
  assert.equal(calls.length, 1);
  const [pathname, query = ''] = calls[0].path.split('?');
  const params = new URLSearchParams(query);
  assert.equal(pathname, '/api/v2/frontend/sessions/ses-one/feed');
  assert.equal(params.get('surface'), 'workbench');
  assert.equal(params.get('client_id'), 'hashi-workbench-v2:hashi3');
  assert.equal(params.get('request_id'), 'req-one');
  assert.equal(params.get('run_id'), 'run-one');
  assert.equal(params.get('after_durable_sequence'), '7');
  assert.equal(params.get('after_ephemeral_sequence'), '11');
  assert.equal(params.get('ephemeral_epoch'), '17');
  assert.equal(params.get('limit'), '128');
  assert.equal(calls[0].init.method, 'GET');
});

test('the feed binds to the same connection-scoped client as chat admission', async () => {
  const clients = [];
  for (const connectionId of ['hashi3', 'hashi4', 'local']) {
    await readFrontendFeed({
      bridgeRequest: async (path) => {
        clients.push(new URL(path, 'http://local.test').searchParams.get('client_id'));
        return jsonResponse({
          ok: true, connector_id: 'backend_api',
          endpoint_id: 'ep_aaaaaaaaaaaaaaaaaaaaaaaa',
          session_id: 'ses-one', durable_events: [], ephemeral_events: [],
        });
      },
      sessionId: 'ses-one', requestId: 'req-one', runId: 'run-one', connectionId,
    });
  }
  assert.deepEqual(clients, [
    'hashi-workbench-v2:hashi3',
    'hashi-workbench-v2:hashi4',
    'hashi-workbench-v2:local',
  ]);
});

test('an invalid or non-FC upstream response is rejected', async () => {
  await assert.rejects(
    readFrontendFeed({
      bridgeRequest: async () => jsonResponse({ ok: true, connector_id: 'telegram' }),
      sessionId: 'ses-one', requestId: 'req-one', runId: 'run-one', connectionId: 'hashi3',
    }),
    error => error.code === 'frontend_feed_contract_invalid' && error.status === 502,
  );
});
