import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import express from 'express';
import { prepareLiveVoiceOperation, createLiveVoiceProxy, registerLiveVoiceRoutes } from './live_voice_proxy.js';
import { createLiveCallApi } from '../src/features/live-call/liveCallApi.js';

const base = {
  connection_id: 'hashi4', connection_key: 'key1', instance_id: 'hashi4', instance_generation: 'g1',
  agent_id: 'zelda', session_id: 's1', context_generation: 1,
};
const start = { ...base, operation: 'start', sdp: 'v=0\r\n', idempotency_key: 'attempt1',
  phone_revision: 'a'.repeat(64) };

function setup(response = { ok: true, applied: true }, { entrypoint = 'phone' } = {}) {
  const connection = { id: 'hashi4', enabled: true };
  const calls = [];
  const registry = { get: () => connection, active: () => connection };
  const gateway = { fromInstance: 'wb', request: async (...args) => { calls.push(args); return Response.json(response); } };
  const handler = createLiveVoiceProxy({ registry, gateway, connectionKeyFor: () => 'key1', entrypoint });
  async function run(body, headers = {}) {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, set() { return this; }, json(value) { this.value = value; return this; } };
    await handler({ body, headers: { 'content-type': 'application/json', ...headers } }, res); return res;
  }
  return { run, calls, registry, gateway };
}

test('unknown operation and arbitrary URL/config rejected', () => {
  for (const payload of [{ ...start, operation: 'fetch' }, { ...start, url: 'https://evil' }, { ...start, model: 'other' }, { ...start, owner_id: 'admin' }]) {
    assert.throws(() => prepareLiveVoiceOperation(payload));
  }
});

test('both media routes enforce bounded JSON before the legacy parser and pin their gateway family', async t => {
  const app = express(), connection = { id: 'hashi4', enabled: true }, calls = [];
  registerLiveVoiceRoutes(app, {
    registry: { get: () => connection, active: () => connection },
    gateway: { fromInstance: 'wb', request: async path => { calls.push(path); return Response.json({ ok: true }); } },
    connectionKeyFor: () => 'key1',
  });
  app.use(express.json({ limit: '64mb' }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  for (const [route, root] of [['live-voice', '/api/v1/live-voice'], ['translate', '/api/v1/translate']]) {
    const post = body => fetch(origin + '/api/' + route + '/operation', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
    });
    const context = { operation: 'context', connection_id: 'hashi4', agent_id: 'zelda', session_id: 's1', context_generation: 1 };
    assert.equal((await post(JSON.stringify(context))).status, 200);
    assert.equal(new URL(calls.at(-1), 'http://local').pathname, root + '/context');
    assert.equal(new URL(calls.at(-1), 'http://local').searchParams.get('context_generation'), '1');
    const count = calls.length;
    const large = await post(JSON.stringify({ ...context, padding: 'x'.repeat(100 * 1024) }));
    assert.equal(large.status, 413);
    assert.deepEqual(await large.json(), { ok: false, error_code: 'live_body_limit', accepted: false });
    const malformed = await post('{');
    assert.equal(malformed.status, 400);
    assert.deepEqual(await malformed.json(), { ok: false, error_code: 'live_body_invalid', accepted: false });
    assert.equal(calls.length, count, 'oversized or malformed JSON never reaches the gateway');
  }
});

test('Windows production service defaults qualified live voice on and preserves an explicit opt-out', () => {
  const source = fs.readFileSync(new URL('../scripts/start_workbench_v2_windows_service.ps1', import.meta.url), 'utf8');
  assert.match(source, /\$env:HASHI_WORKBENCH_LIVE_VOICE\s*=\s*if\s*\(\$env:HASHI_WORKBENCH_LIVE_VOICE\).*?else\s*\{\s*"1"\s*\}/su);
  assert.match(source, /\(\?:LIVE_VOICE\|DESKTOP/u);
});

test('unsafe call IDs cannot alter route', () => assert.throws(() => prepareLiveVoiceOperation({ ...base, operation: 'snapshot', call_id: '../../secrets' })));

test('provider replacement uses the fixed resume route and preserves the call id', () => {
  const op = prepareLiveVoiceOperation({ ...base, operation: 'resume', call_id: 'c1', call_epoch: 3,
    sdp: 'v=0\r\n', idempotency_key: 'resume1', phone_revision: 'a'.repeat(64) });
  assert.equal(op.method, 'POST');
  assert.equal(op.path, '/api/v1/live-voice/calls/c1/resume');
  assert.equal(op.payload.idempotency_key, 'resume1');
  assert.equal(op.payload.phone_revision, 'a'.repeat(64));
  assert.equal(op.payload.call_epoch, 3);
});

test('a restored call snapshot may refresh its connection key server-side', () => {
  const { connection_key: _connectionKey, ...reconnected } = base;
  const op = prepareLiveVoiceOperation({ ...reconnected, operation: 'snapshot', call_id: 'c1' });
  assert.equal(op.method, 'GET');
  assert.ok(op.path.includes('/api/v1/live-voice/calls/c1?'));
});

test('current transport epoch is forwarded and must be a positive integer', () => {
  const op = prepareLiveVoiceOperation({ ...base, operation: 'control', call_id: 'c1',
    action: 'heartbeat', idempotency_key: 'hb-epoch-2', call_epoch: 2 });
  assert.equal(op.payload.call_epoch, 2);
  assert.throws(() => prepareLiveVoiceOperation({ ...base, operation: 'control', call_id: 'c1',
    action: 'heartbeat', idempotency_key: 'hb-invalid-epoch', call_epoch: '2' }), /live_transport_epoch_invalid/);
  assert.throws(() => prepareLiveVoiceOperation({ ...base, operation: 'control', call_id: 'c1',
    action: 'heartbeat', idempotency_key: 'hb-missing-epoch' }), /live_transport_epoch_required/);
});

test('events reader sends scope and bounded cursor', () => {
  const op = prepareLiveVoiceOperation({ ...base, operation: 'events', call_id: 'c1', after: 10, limit: 200 });
  assert.equal(op.method, 'GET'); assert.match(op.path, /after=10/); assert.match(op.path, /context_generation=1/);
  assert.throws(() => prepareLiveVoiceOperation({ ...base, operation: 'events', call_id: 'c1', limit: 501 }));
});

test('browser lifecycle observations use the fixed call route and bounded fields', () => {
  const op = prepareLiveVoiceOperation({
    ...base,
    operation: 'observe',
    call_id: 'c1',
    event: 'client.peer_connection_state',
    event_id: 'observation-1',
    observed_at: '2026-09-30T00:00:00.000Z',
    client_sequence: 4,
    call_epoch: 3,
    detail: { state: 'failed', reason: 'transport_failure' },
  });
  assert.equal(op.method, 'POST');
  assert.equal(op.path, '/api/v1/live-voice/calls/c1/observations');
  assert.equal(op.payload.event, 'client.peer_connection_state');
  assert.throws(() => prepareLiveVoiceOperation({
    ...base,
    operation: 'observe',
    call_id: 'c1',
    event: 'client.peer_connection_state',
    call_epoch: 3,
    event_id: 'observation-2',
    observed_at: '2026-09-30T00:00:00.000Z',
    client_sequence: 5,
    detail: { transcript: 'must never cross the diagnostics route' },
  }));
});

test('Phone opening observations cross the real proxy with media descriptors intact', async () => {
  const media = { version: 1, transport: 'webrtc', protocol: 'openai-live-v1', data_channel: 'oai-events' };
  const { run, calls } = setup({ ok: true, media });
  const started = await run(start);
  assert.deepEqual(started.value.media, media);
  const observation = { ...base, operation: 'observe', call_id: 'c1', call_epoch: 1,
    event: 'client.media_ready', event_id: 'ready-media-1',
    observed_at: '2026-09-30T12:00:00Z', client_sequence: 1,
    detail: { input_active: true, playback_unlocked: true } };
  assert.equal((await run(observation)).statusCode, 200);
  assert.equal(calls.length, 2);
  assert.throws(() => prepareLiveVoiceOperation({ ...observation,
    detail: { ...observation.detail, transcript: 'private speech' } }), /live_observation_invalid/);
});

test('end control preserves whether the user or an automatic client path initiated it', () => {
  const op = prepareLiveVoiceOperation({
    ...base,
    operation: 'control',
    call_id: 'c1',
    action: 'end',
    idempotency_key: 'end1',
    termination_initiator: 'client_fault',
    termination_reason: 'peer_connection_failed',
    call_epoch: 3,
  });
  assert.equal(op.payload.termination_initiator, 'client_fault');
  assert.equal(op.payload.termination_reason, 'peer_connection_failed');
});

test('ended microphone media is forwarded as a recoverable client fault', () => {
  const op = prepareLiveVoiceOperation({ ...base, operation: 'control', call_id: 'c1', call_epoch: 1,
    action: 'end', idempotency_key: 'recover-media-1',
    termination_initiator: 'client_fault', termination_reason: 'media_track_ended' });
  assert.equal(op.payload.termination_reason, 'media_track_ended');
});

test('proxy uses explicitly captured connection and forwards the validated call epoch', async () => {
  const { run, calls } = setup(); await run(start); assert.equal(calls[0][2], 'hashi4');
  assert.equal(JSON.parse(calls[0][1].body).phone_revision, 'a'.repeat(64));
  await run({ ...base, operation: 'control', call_id: 'c1', call_epoch: 7,
    action: 'heartbeat', idempotency_key: 'hb-forwarded-epoch' });
  assert.equal(JSON.parse(calls[1][1].body).call_epoch, 7);
});

test('changed connection key fails before gateway write', async () => {
  const { run, calls } = setup(); const res = await run({ ...start, connection_key: 'old' });
  assert.equal(res.statusCode, 409); assert.equal(calls.length, 0);
});

test('cross-site request rejected', async () => {
  const { run, calls } = setup(); const res = await run(start, { 'sec-fetch-site': 'cross-site' });
  assert.equal(res.statusCode, 403); assert.equal(calls.length, 0);
});

test('old bound connection may end after active selection changes', async () => {
  const x = setup(); x.registry.active = () => ({ id: 'hashi5' });
  assert.equal((await x.run({ ...base, operation: 'control', call_id: 'c1', call_epoch: 1,
    action: 'end', idempotency_key: 'end1' })).statusCode, 200);
  assert.equal((await x.run(start)).statusCode, 409);
});

test('an older backend marks Translate unavailable without hiding typed errors or write uncertainty', async () => {
  const context = { ...base, operation: 'context' };
  const old = setup(undefined, { entrypoint: 'translate' });
  old.gateway.request = async () => new Response('404: Not Found', { status: 404 });
  const unavailable = await old.run(context);
  assert.equal(unavailable.statusCode, 200);
  assert.equal(unavailable.value.capability.available, false);
  assert.equal(unavailable.value.capability.configuration_error, 'live_entry_unavailable');
  assert.equal(unavailable.value.binding, undefined, 'an unsupported entry must not invent a Session binding');

  const write = await old.run(start);
  assert.equal(write.statusCode, 502);
  assert.equal(write.value.accepted, null, 'the availability fallback cannot decide a write outcome');

  old.gateway.request = async () => Response.json({ ok: false, error_code: 'live_session_not_found' }, { status: 404 });
  const typed = await old.run(context);
  assert.equal(typed.statusCode, 404);
  assert.equal(typed.value.error_code, 'live_session_not_found');

  const phone = setup();
  phone.gateway.request = async () => new Response('404: Not Found', { status: 404 });
  assert.equal((await phone.run(context)).statusCode, 502, 'existing Phone error semantics remain explicit');
});

test('gateway timeout is unknown write, never retried', async () => {
  const x = setup(); let count = 0; x.gateway.request = async () => { count++; throw new Error('timeout'); };
  const res = await x.run(start); assert.equal(res.value.accepted, null); assert.equal(count, 1);
});

test('top-level secret fields never forwarded', async () => {
  const x = setup({ ok: true, applied: true, api_key: 'SECRET', instructions: 'PRIVATE' });
  const res = await x.run(start); assert.equal(res.value.api_key, undefined); assert.equal(res.value.instructions, undefined);
});

test('foreground recovery binding survives the capability proxy', async () => {
  const foreground_call = { call_id: 'c1', phase: 'recovering', binding: {
    instance_id: 'hashi4', instance_generation: 'g1', agent_id: 'zelda',
    session_id: 's1', context_generation: 1, call_id: 'c1', call_epoch: 2,
  } };
  const body = { operation: 'context', connection_id: 'hashi4', agent_id: 'zelda',
    session_id: 's1', context_generation: 1 };
  const response = await setup({ ok: true, foreground_call }).run(body);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.value.foreground_call, foreground_call);
});

test('qualified HASHI live response contract survives the proxy unchanged', async () => {
  const response = { ok: true, call_id: 'c1', sdp_answer: 'v=0\r\n', sideband_ready: true,
    phone: { revision: 'a'.repeat(64), voice: 'willow' },
    provider_session_id: 'live_1', binding: { instance_id: 'hashi4', instance_generation: 'g1',
      agent_id: 'zelda', session_id: 's1', context_generation: 1, call_id: 'c1', call_epoch: 1 } };
  const res = await setup(response).run(start);
  assert.equal(res.value.sdp_answer, 'v=0\r\n');
  assert.equal(res.value.binding.call_id, 'c1');
  assert.equal(res.value.provider_session_id, 'live_1');
  assert.equal(res.value.phone.voice, 'willow');
});

test('phone-specific task decisions are not part of the proxy contract', () => {
  assert.throws(() => prepareLiveVoiceOperation({
    ...base, operation: 'decision', call_id: 'c1', delegation_id: 'd1',
    decision: 'confirm', proposal_version: 1, proposal_digest: 'a'.repeat(64), idempotency_key: 'dec1',
  }), /live_operation_invalid/);
});

test('client network write failure is unknown and not replayed', async () => {
  let count = 0; const api = createLiveCallApi(async () => { count++; throw new Error('down'); });
  await assert.rejects(api.start({ ...base, phone_revision: 'a'.repeat(64) }, 'v=0', 'key'), e => e.accepted === null && e.code === 'live_outcome_unknown');
  assert.equal(count, 1);
});

test('client read failure is not reported as accepted write', async () => {
  const api = createLiveCallApi(async () => { throw new Error('down'); });
  await assert.rejects(api.snapshot(base, 'c1'), e => e.accepted === false && e.code === 'live_read_failed');
});

test('client requests no-store same-origin redirect-error', async () => {
  const initHistory = [];
  const api = createLiveCallApi(async (_url, init) => { initHistory.push(init); return Response.json({ ok: true }); });
  await api.snapshot(base, 'c1');
  assert.equal(initHistory[0].cache, 'no-store'); assert.equal(initHistory[0].credentials, 'same-origin'); assert.equal(initHistory[0].redirect, 'error');
});

test('explicit 409 upstream rejection remains known', async () => {
  const x = setup();
  x.gateway.request = async () => new Response(JSON.stringify({ ok: false, error_code: 'live_call_already_active' }), {
    status: 409, headers: { 'Content-Type': 'application/json' },
  });
  const res = await x.run(start); assert.equal(res.statusCode, 409); assert.equal(res.value.error_code, 'live_call_already_active');
  assert.equal(res.value.accepted, false);
});
