import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { HashiGatewayClient } from './hashi_connections.js';
import { commandConnectionKey } from './command_ui_proxy.js';
import {
  handleVoiceDecision,
  handleVoiceUpload,
  handleVoiceStatus,
  readVoiceTranscript,
  prepareVoiceDecision,
  prepareVoiceUpload,
  voiceConnectionContext,
  resolveVoiceConnectionContext,
} from './voice_chat_proxy.js';
import {
  makeVoiceForm,
  validateVoiceDecision,
  validateVoiceDelivery,
} from '../src/features/chat-panel/voiceMessagePolicy.js';

const connection = { id: 'hashi-test', remote_url: 'https://hashi.invalid', enabled: true };
const recording = () => ({ body: { agentId: 'agent-a', session_id: 'session-a', session_context_generation: '3',
  idempotency_key: 'recording-key', media_type: 'voice', connection_id: connection.id,
  originated_at: '2026-10-16T00:00:00.000Z', source_message_id: 'recording-key',
  connection_key: commandConnectionKey(connection, 'WB'), deliver_to_telegram: 'false', token: 'never-forward' },
  files: [{ buffer: Buffer.from('audio-bytes'), originalname: 'voice.m4a', mimetype: 'audio/mp4' }], headers: {} });
const sink = () => ({ statusCode: 0, status(n) { this.statusCode = n; return this; }, set() { return this; }, json(payload) { this.payload = payload; return this; } });
const response = (payload, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
const connectorCapabilities = () => ({
  ok: true,
  session_api_version: '1.0',
  message_freshness: { capability:'message_freshness_v1', pending_receipt_supported:true },
  frontend_connector: {
    version: '1.1', atomic_run_admission: true, attachment_stage_idempotency: true, multi_attachment: true,
    preserves_attachment_order: true, content_types: ['text', 'attachment', 'audio'],
  },
  audio: { input: true, semantic_roles: ['voice_message'] },
  limits: { max_attachments_per_message: 16, max_attachment_bytes: 64 * 1024 * 1024,
    max_total_attachment_bytes_per_message: 64 * 1024 * 1024 },
});

test('voice preflight derives support from the chosen Agent and refuses a route changed during the read', async () => {
  let active = connection;
  const registry = { active: () => active };
  const gateway = { fromInstance: 'WB', request: async path => response(path === '/api/v1/capabilities'
    ? { ok: true } : { ok: true,
      agents: [{ agent_id: 'agent-a', available: true, native_audio_chat: false }, { agent_id: 'other', available: true, native_audio_chat: true }] }) };
  const context = await resolveVoiceConnectionContext(registry, gateway, connection.id, 'agent-a');
  assert.equal(context.audio_supported, false);
  gateway.request = async () => {
    active = { ...connection, remote_url: 'https://changed.invalid' };
    return response({ ok: true, agents: [{ agent_id: 'agent-a', available: true, native_audio_chat: true }] });
  };
  await assert.rejects(resolveVoiceConnectionContext(registry, gateway, connection.id, 'agent-a'), { code: 'voice_connection_changed' });
});

test('voice preflight accepts transcribed recording without native audio model input or output', async () => {
  const gateway = { fromInstance: 'WB', request: async path => response(
    path === '/api/v1/capabilities' ? connectorCapabilities()
      : { ok: true, agents: [{ agent_id: 'agent-a', available: true, native_audio_chat: false }] },
  ) };
  const context = await resolveVoiceConnectionContext({ active: () => connection }, gateway, connection.id, 'agent-a');
  assert.equal(context.audio_supported, true);
});

function sessionGateway({ connectionRef = () => connection, events = [], onRequest = () => {} } = {}) {
  const calls = [];
  const gateway = {
    fromInstance: 'WB',
    async request(path, options = {}, connectionId) {
      const method = String(options.method || 'GET').toUpperCase();
      let body = options.body;
      if (typeof body === 'string' && options.headers?.['Content-Type'] === 'application/json') body = JSON.parse(body);
      const call = { path, method, body, connectionId };
      calls.push(call);
      const override = await onRequest(call);
      if (override) return override;
      if (path === '/api/v1/sessions/session-a' && method === 'GET') {
        return response({ ok: true, session: { session_id: 'session-a', agent_id: 'agent-a', context_generation: 3 } });
      }
      if (path === '/api/v1/capabilities' && method === 'GET') return response(connectorCapabilities());
      if (path === '/api/v1/sessions/session-a/attachments' && method === 'POST') {
        return response({ ok: true, attachment: { attachment_id: 'att-voice', upload_required: true } }, 201);
      }
      if (path === '/api/v1/sessions/session-a/attachments/att-voice/content' && method === 'PUT') {
        return response({ ok: true, attachment: { attachment_id: 'att-voice' } });
      }
      if (path === '/api/v1/sessions/session-a/attachments/att-voice/commit' && method === 'POST') {
        return response({ ok: true, attachment: { attachment_id: 'att-voice', state: 'committed' } });
      }
      if (path === '/api/v1/sessions/session-a/runs' && method === 'POST') {
        return response({ ok: true, session_id: 'session-a', run_id: 'run-voice',
          request_id: 'req-voice', message_id: 'message-voice', context_generation: 3,
          state: 'queued' }, 202);
      }
      if (path === '/api/v1/sessions/session-a/runs/run-voice' && method === 'GET') {
        return response({ ok: true, run: { session_id: 'session-a', run_id: 'run-voice', request_id: 'req-voice', state: 'running' } });
      }
      if (path.startsWith('/api/v1/sessions/session-a/events?') && method === 'GET') {
        return response({ ok: true, events });
      }
      if (path === '/api/v1/sessions/session-a/voice-transcripts/voice-pending' && method === 'POST') {
        return response({ ok: true, state: body.decision === 'confirm' ? 'confirmed' : 'discarded',
          accepted: body.decision === 'confirm', request_id: 'req-voice', run_id: 'run-voice',
          session_id: 'session-a', context_generation: 3,
          transcript: { transcript_id: 'voice-pending', safe_voice_state: body.decision === 'confirm' ? 'released' : 'discarded' } });
      }
      return response({ ok: false, error_code: 'unexpected_route' }, 500);
    },
  };
  return { gateway, calls, connectionRef };
}

test('a later confirmation event takes precedence over transcript-ready and foreign Run events', async () => {
  const events = [
    { run_id: 'run-voice', kind: 'voice.input.transcript_ready', detail: { text: 'not yet approved' } },
    { run_id: 'run-voice', kind: 'voice.input.transcript_pending_confirmation', detail: { transcript_id: 'voice-pending', text: 'review this' } },
    { run_id: 'run-other', kind: 'run.completed' },
  ];
  const { gateway, calls } = sessionGateway({ events });
  const prepared = { sessionId: 'session-a', contextGeneration: 3 };
  const result = await readVoiceTranscript(gateway, connection, prepared, { run_id: 'run-voice' });
  assert.equal(result.confirmation.transcript, 'review this');
  events.push({ run_id: 'run-voice', kind: 'voice.input.transcript_confirmed' });
  assert.deepEqual(await readVoiceTranscript(gateway, connection, prepared, { run_id: 'run-voice' }), { confirmation: null });
  assert.ok(calls.every(call => call.method === 'GET'));
});

test('slow transcription keeps the accepted Run receipt instead of reporting an uncertain upload', async (t) => {
  let elapsed = 0;
  t.mock.method(Date, 'now', () => { elapsed += 20001; return elapsed; });
  const { gateway, calls } = sessionGateway();
  const res = sink();
  await handleVoiceUpload(recording(), res, { registry: { active: () => connection }, gateway });
  assert.equal(res.statusCode, 202);
  assert.equal(res.payload.ok, true);
  assert.equal(res.payload.transcription_pending, true);
  assert.equal(res.payload.run_id, 'run-voice');
  assert.equal(res.payload.request_id, 'req-voice');
  assert.equal(calls.filter(call => call.method === 'POST' && call.path.endsWith('/runs')).length, 1);
});

test('voice status restores an exact existing Run and rejects stale Session, request or connection bindings without writing', async () => {
  for (const variant of ['valid', 'request', 'generation', 'connection']) {
    const events = [{ run_id: 'run-voice', kind: 'voice.input.transcript_pending_confirmation',
      detail: { transcript_id: 'voice-pending', text: 'Blue River 7' } }];
    const { gateway, calls } = sessionGateway({ events });
    const body = { agentId: 'agent-a', session_id: 'session-a', session_context_generation: 3,
      connection_id: connection.id, connection_key: commandConnectionKey(connection, 'WB'),
      run_id: 'run-voice', request_id: 'req-voice' };
    if (variant === 'request') body.request_id = 'req-foreign';
    if (variant === 'generation') body.session_context_generation++;
    if (variant === 'connection') body.connection_key = 'old-binding';
    const res = sink();
    await handleVoiceStatus({ body, headers: {} }, res, { registry: { active: () => connection }, gateway });
    assert.equal(res.statusCode, variant === 'valid' ? 200 : 409);
    if (variant === 'valid') assert.equal(res.payload.voice_confirmation.transcript, 'Blue River 7');
    else assert.equal(res.payload.voice_confirmation, undefined);
    assert.ok(calls.every(call => call.method === 'GET'), 'status recovery has no upstream writes');
  }
});

test('voice upload uses one typed Session Run, preserves Safe Voice confirmation and never calls legacy chat', async () => {
  const events = [{ run_id: 'run-voice', kind: 'voice.input.transcript_pending_confirmation',
    detail: { transcript_id: 'voice-pending', text: 'transcribed but not submitted', safe_voice_state: 'pending_confirmation' } }];
  const { gateway, calls } = sessionGateway({ events });
  const registry = { active: () => connection };
  const res = sink(); await handleVoiceUpload(recording(), res, { registry, gateway });
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.accepted, false);
  assert.equal(res.payload.confirmation_required, true);
  assert.equal(res.payload.voice_confirmation.transcript, 'transcribed but not submitted');
  assert.equal(res.payload.voice_confirmation.pending_id, 'voice-pending');
  assert.ok(calls.some(call => call.path === '/api/v1/sessions/session-a/runs' && call.method === 'POST'));
  assert.ok(!calls.some(call => call.path.includes('/api/chat') || call.path === '/api/admin/command'));
  const stage = calls.find(call => call.path.endsWith('/attachments') && call.method === 'POST');
  assert.equal(stage.body.semantic_role, 'voice_message');
  assert.equal(typeof stage.body.idempotency_key, 'string');
  const run = calls.find(call => call.path.endsWith('/runs'));
  assert.deepEqual(run.body.message.content, [{ type: 'audio', attachment_id: 'att-voice', mime_type: 'audio/mp4', semantic_role: 'voice_message' }]);
  assert.equal(run.body.delivery_policy.targets[0].enabled, true);
});

test('delayed voice retries preserve pending and terminal freshness receipts without starting transcription', async () => {
  for (const state of ['awaiting_confirmation', 'confirming', 'discarded', 'expired', 'superseded']) {
    const waiting = ['awaiting_confirmation', 'confirming'].includes(state);
    const { gateway, calls } = sessionGateway({ onRequest: async call => {
      if (call.path.endsWith('/runs') && call.method === 'POST') {
        return response({
          ok:true, accepted:false, session_id:'session-a', state,
          confirmation_required:waiting,
          confirmation:{ confirmation_id:'conf-voice-delay', session_id:'session-a', state,
            reason:'stale', received_at:'2026-10-16T00:02:00Z',
            expires_at:'2026-10-16T00:17:00Z' },
        }, 202);
      }
      return null;
    } });
    const res = sink();
    await handleVoiceUpload(recording(), res, {
      registry:{ active:() => connection }, gateway,
    });
    assert.equal(res.statusCode, waiting ? 202 : 200, state);
    assert.equal(res.payload.state, state);
    assert.equal(res.payload.accepted, false);
    assert.equal(res.payload.confirmation_required, waiting);
    assert.equal(calls.some(call => call.path.includes('/events?')), false, state);
  }
});

test('retrying an uncertain voice send reuses attachment-stage and Run idempotency identities', async () => {
  const events = [{ run_id: 'run-voice', kind: 'voice.input.transcript_pending_confirmation',
    detail: { transcript_id: 'voice-pending', text: 'review this' } }];
  const { gateway, calls } = sessionGateway({ events });
  const registry = { active: () => connection };
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = sink();
    await handleVoiceUpload(recording(), res, { registry, gateway });
    assert.equal(res.payload.voice_confirmation.pending_id, 'voice-pending');
  }
  const stageKeys = calls.filter(call => call.path.endsWith('/attachments') && call.method === 'POST')
    .map(call => call.body.idempotency_key);
  const runKeys = calls.filter(call => call.path.endsWith('/runs'))
    .map(call => call.body.idempotency_key);
  assert.equal(stageKeys.length, 2);
  assert.equal(new Set(stageKeys).size, 1);
  assert.deepEqual(runKeys, ['recording-key', 'recording-key']);
});

test('changed or disabled connection, stale key and mismatched MIME/filename reject before an upstream write', async () => {
  for (const variant of ['connection', 'key', 'disabled', 'mime']) {
    const req = recording(); let current = connection; let calls = 0;
    if (variant === 'connection') current = { ...connection, id: 'other' };
    if (variant === 'key') req.body.connection_key = 'old';
    if (variant === 'disabled') current = { ...connection, enabled: false };
    if (variant === 'mime') req.files[0].originalname = 'voice.ogg';
    const res = sink(); await handleVoiceUpload(req, res, { registry: { active: () => current }, gateway: { fromInstance: 'WB', request: () => { calls++; } } });
    assert.equal(calls, 0, variant); assert.equal(res.payload.accepted, false, variant);
  }
  assert.throws(() => voiceConnectionContext(null, 'WB', connection.id), /unavailable/);
  assert.equal(voiceConnectionContext(connection, 'WB', connection.id).connection_key, recording().body.connection_key);
});

test('voice admission uncertainty is explicit and a changed connection never replays the accepted Run', async () => {
  for (const kind of ['selection', 'html', 'network', 'no-identity']) {
    let current = connection;
    const { gateway, calls } = sessionGateway({ onRequest: async call => {
      if (kind === 'html' && call.path === '/api/v1/sessions/session-a') return new Response('<html>login</html>');
      if (kind === 'network' && call.path.endsWith('/runs')) throw Error('private endpoint details');
      if (kind === 'selection' && call.path.endsWith('/runs')) current = { ...connection, remote_url: 'https://another.invalid' };
      if (kind === 'no-identity' && call.path.endsWith('/runs')) return response({ ok: true,
        session_id: 'session-a', run_id: 'run-voice', message_id: 'message-voice',
        context_generation: 3, state: 'queued' }, 202);
      return null;
    } });
    const res = sink();
    await handleVoiceUpload(recording(), res, { registry: { active: () => current }, gateway });
    assert.equal(res.payload.ok, false, kind);
    assert.ok(!JSON.stringify(res.payload).includes('private endpoint'));
    if (kind === 'selection') {
      assert.equal(res.payload.accepted, true);
      assert.equal(res.payload.error_code, 'voice_connection_changed');
    } else if (kind === 'html') {
      assert.equal(res.payload.accepted, false);
      assert.equal(calls.some(call => call.path.endsWith('/runs')), false);
    } else if (kind === 'no-identity') {
      // A 202 without the canonical request identity cannot prove admission.
      assert.equal(res.payload.accepted, null);
      assert.equal(res.payload.error_code, 'voice_outcome_unknown');
    } else {
      assert.equal(res.payload.accepted, null);
    }
    assert.equal(calls.filter(call => call.path.endsWith('/runs')).length, kind === 'html' ? 0 : 1);
  }
});

test('unsupported Session voice fails closed before any attachment or Run write', async () => {
  let writes = 0;
  const { gateway } = sessionGateway({ onRequest: async call => {
    if (call.path === '/api/v1/capabilities') return response({ ...connectorCapabilities(), audio: { input: false, semantic_roles: [] } });
    if (call.method !== 'GET') writes++;
    return null;
  } });
  const res = sink();
  await handleVoiceUpload(recording(), res, { registry: { active: () => connection }, gateway });
  assert.equal(res.payload.error_code, 'audio_attachment_unsupported');
  assert.equal(res.payload.accepted, false);
  assert.equal(writes, 0);
  const req = recording(); req.body.caption = 'sneaked text';
  assert.throws(() => prepareVoiceUpload(req.body, req.files, connection, 'WB'), /invalid_voice/);
});

test('confirmation and discard use the bound connection and only confirmation returns a request identity', async () => {
  for (const decision of ['confirm', 'discard', 'keep']) {
    let payload;
    const req = { headers: { 'content-type': 'application/json', 'x-hashi-voice-confirmation': '1' },
      body: { agentId: 'agent-a', session_id: 'session-a', session_context_generation: 3,
        connection_id: connection.id, connection_key: commandConnectionKey(connection, 'WB'),
        pending_id: `voice-pending-${decision}`, decision } };
    req.body.pending_id = 'voice-pending';
    const { gateway, calls } = sessionGateway({ onRequest: async call => {
      if (call.method === 'POST' && call.path.endsWith('/voice-transcripts/voice-pending')) {
        payload = call.body;
        return response({ ok: true, state: decision === 'confirm' ? 'confirmed' : decision === 'keep' ? 'draft' : 'discarded',
          accepted: decision === 'confirm',
          ...(decision === 'confirm' ? { request_id: 'request-confirmed' } : {}),
          session_id: 'session-a', context_generation: 3 });
      }
      return null;
    } });
    const res = sink();
    await handleVoiceDecision(req, res, { registry: { active: () => connection }, gateway });
    assert.deepEqual(payload, { decision, session_context_generation: 3 });
    assert.equal(calls.filter(call => call.method === 'POST').length, 1);
    assert.ok(!calls.some(call => call.path === '/api/admin/command'));
    assert.equal(res.statusCode, 200);
    assert.equal(res.payload.accepted, decision === 'confirm');
    assert.equal(res.payload.request_id, decision === 'confirm' ? 'request-confirmed' : undefined);
  }
  const invalid = recording();
  assert.throws(() => prepareVoiceDecision(invalid.body, connection, 'WB'), /invalid_voice_confirmation/);
  const forged = { ...invalid.body, agentId: 'agent-a', session_id: 'session-a',
    session_context_generation: 3, pending_id: 'voice-forged', decision: 'confirm',
    transcript: 'browser cannot choose this' };
  assert.throws(() => prepareVoiceDecision(forged, connection, 'WB'), /invalid_voice_confirmation/);
});

test('an uncertain confirmation response never becomes a known rejection or success', async () => {
  const req = { headers: { 'content-type': 'application/json', 'x-hashi-voice-confirmation': '1' },
    body: { agentId: 'agent-a', session_id: 'session-a', session_context_generation: 3,
      connection_id: connection.id, connection_key: commandConnectionKey(connection, 'WB'),
      pending_id: 'voice-uncertain', decision: 'confirm' } };
  const res = sink();
  let writes = 0;
  const { gateway } = sessionGateway({ onRequest: async call => {
    if (call.method === 'POST' && call.path.endsWith('/voice-transcripts/voice-uncertain')) {
      writes++;
      return response({ ok: false, error_code: 'voice_confirmation_outcome_unknown' }, 503);
    }
    return null;
  } });
  req.body.pending_id = 'voice-uncertain';
  await handleVoiceDecision(req, res, { registry: { active: () => connection }, gateway });
  assert.equal(writes, 1);
  assert.equal(res.statusCode, 503);
  assert.equal(res.payload.accepted, null);
  await assert.rejects(validateVoiceDecision(response(res.payload, 503), 'confirm'),
    error => error.uncertain === true);
});

test('actual Workbench HTTP route parses browser multipart and fences a later connection edit', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-voice-http-'));
  const received = [];
  const upstream = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    const isJson = String(req.headers['content-type'] || '').includes('application/json');
    const body = isJson && raw.length ? JSON.parse(raw.toString('utf8')) : raw;
    received.push({ path: req.url, method: req.method, headers: req.headers, body });
    assert.equal(req.headers['x-hashi-auth-scheme'], 'hashi-shared-hmac-v1');
    let payload = { ok: true };
    let status = 200;
    if (req.url === '/workbench/v1/proxy/api/v1/sessions/session-http') {
      payload = { ok: true, session: { session_id: 'session-http', agent_id: 'agent-http', context_generation: 2 } };
    } else if (req.url === '/workbench/v1/proxy/api/v1/capabilities') {
      payload = connectorCapabilities();
    } else if (req.url === '/workbench/v1/proxy/api/v1/agents') {
      payload = { ok: true, agents: [{ agent_id: 'agent-http', available: true, native_audio_chat: false }] };
    } else if (req.url === '/workbench/v1/proxy/api/v1/sessions/session-http/attachments') {
      payload = { ok: true, attachment: { attachment_id: 'att-http', upload_required: true } };
      status = 201;
    } else if (req.url === '/workbench/v1/proxy/api/v1/sessions/session-http/attachments/att-http/content') {
      assert.equal(raw.toString(), 'complete-header-and-tail');
      payload = { ok: true, attachment: { attachment_id: 'att-http' } };
    } else if (req.url === '/workbench/v1/proxy/api/v1/sessions/session-http/attachments/att-http/commit') {
      payload = { ok: true, attachment: { attachment_id: 'att-http', state: 'committed' } };
    } else if (req.url === '/workbench/v1/proxy/api/v1/sessions/session-http/runs') {
      payload = { ok: true, session_id: 'session-http', run_id: 'run-http-voice',
        message_id: 'msg-http-voice', request_id: 'request-http-voice', state: 'queued' };
      status = 202;
    } else if (req.url.startsWith('/workbench/v1/proxy/api/v1/sessions/session-http/events?')) {
      payload = { ok: true, events: [{ run_id: 'run-http-voice',
        kind: 'voice.input.transcript_pending_confirmation', detail: {
          transcript_id: 'transcript-http-voice', text: 'review before sending',
        } }] };
    } else {
      payload = { ok: false, error_code: 'unexpected_route' };
      status = 404;
    }
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const reserve = http.createServer(); reserve.listen(0, '127.0.0.1'); await once(reserve, 'listening');
  const port = reserve.address().port; await new Promise((resolve) => reserve.close(resolve));
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const child = spawn(process.execPath, ['server/index.js'], { cwd: repo,
    env: { ...process.env, PORT: String(port), BRIDGE_U_API: '', HASHI_REMOTE_URL: '',
      HASHI_WORKBENCH_STATE_DIR: path.join(root, 'state'), HASHI_WORKBENCH_DATA_DIR: path.join(root, 'data'),
      HASHI_WORKBENCH_OBSERVABILITY_DIR: path.join(root, 'logs'), HASHI_REMOTE_SHARED_TOKEN: 'isolated-voice-test-token',
      HASHI_WORKBENCH_CONNECTIONS_JSON: JSON.stringify({ active_connection: 'voice-test', connections: [{ id: 'voice-test', display_name: 'Voice test', enabled: true, remote_url: `http://127.0.0.1:${upstream.address().port}` }] }),
    }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = ''; child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
  t.after(async () => {
    if (child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); }
    await new Promise((resolve) => upstream.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${port}`;
  let binding;
  const readinessDeadline = Date.now() + 15_000;
  while (Date.now() < readinessDeadline) {
    if (child.exitCode !== null) throw Error(`Isolated server exited: ${output}`);
    try {
      const result = await fetch(`${origin}/api/chat/voice-context?connection_id=voice-test&agent_id=agent-http`);
      if (result.ok) { binding = await result.json(); break; }
    } catch { /* loopback listener starting */ }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(binding?.connection_key, output);
  const item = { agentId: 'agent-http', sessionId: 'session-http', contextGeneration: 2,
    connectionId: 'voice-test', connectionKey: binding.connection_key, idempotencyKey: 'recording-http',
    originatedAt:'2026-10-16T00:00:00.000Z', sourceMessageId:'recording-http',
    blob: new Blob(['complete-header-and-tail'], { type: 'audio/webm;codecs=opus' }) };
  const accepted = await validateVoiceDelivery(await fetch(`${origin}/api/chat`, { method: 'POST', body: makeVoiceForm(item) }));
  assert.equal(accepted.voice_confirmation.pending_id, 'transcript-http-voice');
  assert.ok(received.length >= 7);
  assert.ok(received.every(call => !call.path.includes('/api/chat')));
  const staged = received.find(call => call.path.endsWith('/attachments') && call.method === 'POST');
  assert.equal(staged.body.semantic_role, 'voice_message');
  const run = received.find(call => call.path.endsWith('/runs'));
  assert.equal(run.body.idempotency_key, 'recording-http');
  assert.equal(run.body.originated_at, '2026-10-16T00:00:00.000Z');
  assert.equal(run.body.source_message_id, 'recording-http');
  assert.deepEqual(run.body.message.content, [{ type: 'audio', attachment_id: 'att-http', mime_type: 'audio/webm', semantic_role: 'voice_message' }]);
  assert.equal(run.body.delivery_policy.targets[0].enabled, true);
  assert.ok(received.every(call => call.headers['x-hashi-auth-scheme'] === 'hashi-shared-hmac-v1'));
  const edit = await fetch(`${origin}/api/hashi/connections/voice-test`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: false }) });
  assert.equal(edit.ok, true);
  const rejected = await fetch(`${origin}/api/chat`, { method: 'POST', body: makeVoiceForm(item) });
  assert.equal((await rejected.json()).accepted, false); assert.ok(received.length >= 7);
});


test('long recording stays one upload and one complete confirmation', async () => {
  const req = recording();
  req.files[0].buffer = Buffer.alloc(9 * 1024 * 1024);
  const prepared = prepareVoiceUpload(req.body, req.files, connection, 'WB');
  assert.equal(prepared.audioFile.size, req.files[0].buffer.length);
  const text = 'meeting '.repeat(6000) + 'end';
  const { gateway } = sessionGateway({ events: [{
    run_id: 'run-voice', kind: 'voice.input.transcript_pending_confirmation',
    detail: { transcript_id: 'voice-pending', text },
  }] });
  const result = await readVoiceTranscript(gateway, connection, prepared, { run_id: 'run-voice' });
  assert.equal(result.confirmation.transcript, text);
});
