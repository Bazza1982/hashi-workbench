import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import express from 'express';

import debugLogging from '../debug_log.cjs';
import diskHygiene from './disk_hygiene.js';
import { createHttpObservability } from './http_observability.js';
import { createChatUnreadRouter } from './chat_unread_store.js';
import { createCallProxy } from './call_proxy.js';
import {
  verboseLogsEnabled,
  shouldRecordUpstreamCompletion,
  shouldRecordServerRequestCompletion,
  shouldPersistUiTelemetryEvent,
} from './log_diet.js';

const DAY = 24 * 60 * 60 * 1000;

function withEnv(t, key, value) {
  const previous = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
}

function memoryLog({ contentLogging = false } = {}) {
  const rows = [];
  return {
    rows,
    contentLogging,
    record(event, details = {}, options = {}) {
      rows.push({ event, details, options });
      return rows.at(-1);
    },
  };
}

test('the verbose switch is off by default and turns on with HASHI_WORKBENCH_VERBOSE_LOGS=1', () => {
  assert.equal(verboseLogsEnabled({}), false);
  assert.equal(verboseLogsEnabled({ HASHI_WORKBENCH_VERBOSE_LOGS: '0' }), false);
  assert.equal(verboseLogsEnabled({ HASHI_WORKBENCH_VERBOSE_LOGS: '1' }), true);
  assert.equal(verboseLogsEnabled({ HASHI_WORKBENCH_VERBOSE_LOGS: 'true' }), true);
});

test('outbound log diet keeps healthy fast GET out and records failures, writes and slow calls', async (t) => {
  withEnv(t, 'HASHI_WORKBENCH_VERBOSE_LOGS', '0');
  const fastResponse = () => new Response('{"ok":true}', {
    status: 200, headers: { 'content-type': 'application/json' },
  });

  const quiet = memoryLog();
  const quietFetch = createHttpObservability({ debugLog: quiet }).observedFetch(async () => fastResponse());
  await quietFetch('https://hashi.test/workbench/v1/status');
  assert.equal(quiet.rows.filter((row) => row.event === 'upstream.request.completed').length, 0,
    'a healthy fast GET 200 is routine and stays out of the journal');

  const loud = memoryLog();
  const scenarios = [
    ['status 500', async () => new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } }), {}],
    ['status 404', async () => new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } }), {}],
    ['write request', async () => fastResponse(), { method: 'POST' }],
  ];
  for (const [label, respond, init] of scenarios) {
    loud.rows.length = 0;
    const observedFetch = createHttpObservability({ debugLog: loud }).observedFetch(respond);
    await observedFetch('https://hashi.test/workbench/v1/things', init);
    assert.equal(loud.rows.filter((row) => row.event === 'upstream.request.completed').length, 1, label);
  }

  // A slow GET 200 keeps its row. Advance the clock between the observer's
  // start and completion readings instead of sleeping a real second.
  loud.rows.length = 0;
  const realHrtime = process.hrtime.bigint;
  let readings = 0;
  process.hrtime.bigint = () => {
    readings += 1;
    return readings > 1 ? realHrtime() + 2_000_000_000n : realHrtime();
  };
  try {
    const observedFetch = createHttpObservability({ debugLog: loud }).observedFetch(async () => fastResponse());
    await observedFetch('https://hashi.test/workbench/v1/slow');
  } finally {
    process.hrtime.bigint = realHrtime;
  }
  const slow = loud.rows.find((row) => row.event === 'upstream.request.completed');
  assert.ok(slow, 'a slow GET 200 keeps its completion row');
  assert.ok(slow.details.duration_ms >= 1000);

  loud.rows.length = 0;
  const failingFetch = createHttpObservability({ debugLog: loud }).observedFetch(async () => {
    throw new TypeError('fetch failed');
  });
  await assert.rejects(failingFetch('https://hashi.test/workbench/v1/status'), /fetch failed/);
  assert.ok(loud.rows.some((row) => row.event === 'upstream.request.failed'),
    'failed upstream calls are still recorded in full');
});

test('HASHI_WORKBENCH_VERBOSE_LOGS=1 restores the full outbound record', async (t) => {
  withEnv(t, 'HASHI_WORKBENCH_VERBOSE_LOGS', '1');
  const log = memoryLog();
  const observedFetch = createHttpObservability({ debugLog: log }).observedFetch(async () => new Response('{"ok":true}', {
    status: 200, headers: { 'content-type': 'application/json' },
  }));
  await observedFetch('https://hashi.test/workbench/v1/status');
  assert.equal(log.rows.filter((row) => row.event === 'upstream.request.completed').length, 1);
});

test('outbound completion predicate draws the line at non-2xx, slow and write requests', () => {
  const base = { method: 'GET', status: 200, durationMs: 12, verbose: false };
  assert.equal(shouldRecordUpstreamCompletion(base), false);
  assert.equal(shouldRecordUpstreamCompletion({ ...base, status: 400 }), true);
  assert.equal(shouldRecordUpstreamCompletion({ ...base, durationMs: 1000 }), true);
  assert.equal(shouldRecordUpstreamCompletion({ ...base, method: 'POST' }), true);
  assert.equal(shouldRecordUpstreamCompletion({ ...base, method: 'PUT' }), true);
  assert.equal(shouldRecordUpstreamCompletion({ ...base, method: 'PATCH' }), true);
  assert.equal(shouldRecordUpstreamCompletion({ ...base, method: 'DELETE' }), true);
  assert.equal(shouldRecordUpstreamCompletion({ ...base, verbose: true }), true);
});

test('UI telemetry log diet persists warnings, errors and key faults while silencing routine info', async (t) => {
  withEnv(t, 'HASHI_WORKBENCH_VERBOSE_LOGS', undefined);
  const rows = [];
  const debugLog = {
    diagnosticMetadata() { return {}; },
    async recordAsync(event, details, options) { rows.push({ event, details, options }); return { event }; },
    record() {},
    health() { return { queue_depth: 0, write_failures: 0 }; },
  };
  const app = express();
  app.use(express.json());
  app.use('/api/chat/unread-state', createChatUnreadRouter({
    store: { sync() { return { schema_version: 2, revision: 0, scopes: [] }; } }, debugLog,
  }));
  const server = http.createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const events = [
    { event: 'chat_scroll.scrolled', page: '/' },
    { event: 'refresh.poll_completed_summary', page: '/' },
    { event: 'draft.sync.completed', page: '/' },
    { event: 'sse.client.close', page: '/' },
    { event: 'network.fetch_failed', page: '/' },
    { event: 'performance.long_task', page: '/', duration_ms: 340 },
    { event: 'error.javascript', page: '/', severity: 'error' },
    { event: 'call.transport.degraded', page: '/' },
  ];
  const post = () => fetch(`${origin}/api/chat/unread-state/telemetry`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ schema_version: 2, renderer_session_id: 'renderer-1', events }),
  });

  const response = await post();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.persisted, true);
  assert.equal(body.accepted_count, events.length);
  assert.equal(body.persisted_count, 5);
  assert.equal(body.filtered_count, 3);
  const persisted = rows.map((row) => row.event);
  assert.deepEqual(persisted.sort(), [
    'ui.call.transport.degraded',
    'ui.error.javascript',
    'ui.network.fetch_failed',
    'ui.performance.long_task',
    'ui.sse.client.close',
  ]);
  for (const routine of ['ui.chat_scroll.scrolled', 'ui.refresh.poll_completed_summary', 'ui.draft.sync.completed']) {
    assert.equal(persisted.includes(routine), false, `${routine} is routine info and stays out`);
  }

  withEnv(t, 'HASHI_WORKBENCH_VERBOSE_LOGS', '1');
  rows.length = 0;
  const verboseResponse = await post();
  assert.equal(verboseResponse.status, 200);
  const verboseBody = await verboseResponse.json();
  assert.equal(verboseBody.persisted_count, events.length);
  assert.equal(verboseBody.filtered_count, 0);
  assert.equal(rows.length, events.length, 'verbose logging restores every UI telemetry row');
});

test('UI telemetry filter predicate keeps explicit severities and key fault events', () => {
  const options = { verbose: false };
  assert.equal(shouldPersistUiTelemetryEvent('chat_scroll.scrolled', undefined, options), false);
  assert.equal(shouldPersistUiTelemetryEvent('refresh.poll_completed_summary', 'info', options), false);
  assert.equal(shouldPersistUiTelemetryEvent('draft.sync.completed', 'info', options), false);
  assert.equal(shouldPersistUiTelemetryEvent('interaction.click', 'warning', options), true);
  assert.equal(shouldPersistUiTelemetryEvent('error.javascript', 'error', options), true);
  assert.equal(shouldPersistUiTelemetryEvent('sse.client.close', 'info', options), true);
  assert.equal(shouldPersistUiTelemetryEvent('network.fetch_failed', 'info', options), true);
  assert.equal(shouldPersistUiTelemetryEvent('performance.long_task', 'info', options), true);
  assert.equal(shouldPersistUiTelemetryEvent('chat_scroll.scrolled', undefined, { verbose: true }), true);
});

test('the server request log diet silences only healthy fast calls to fixed-cadence poll routes', (t) => {
  withEnv(t, 'HASHI_WORKBENCH_VERBOSE_LOGS', undefined);
  const silent = [
    '/api/conversation-previews',
    '/api/transcript/lily/poll',
    '/api/chat/ingress-confirmations',
    '/api/frontend/sessions/session-1/feed',
    '/api/frontend/sessions/session-1',
    '/api/chat/unread-state/sync',
    '/api/roster/v1/sync',
  ];
  for (const requestPath of silent) {
    assert.equal(shouldRecordServerRequestCompletion({
      method: 'GET', requestPath, status: 200, durationMs: 15,
    }), false, requestPath);
  }
  assert.equal(shouldRecordServerRequestCompletion({
    method: 'GET', requestPath: '/api/config', status: 200, durationMs: 15,
  }), true, 'unrelated routes keep their completion row');
  assert.equal(shouldRecordServerRequestCompletion({
    method: 'GET', requestPath: '/api/conversation-previews', status: 404, durationMs: 15,
  }), true, 'non-2xx keeps its row');
  assert.equal(shouldRecordServerRequestCompletion({
    method: 'GET', requestPath: '/api/conversation-previews', status: 200, durationMs: 1200,
  }), true, 'slow calls keep their row');
  assert.equal(shouldRecordServerRequestCompletion({
    method: 'POST', requestPath: '/api/conversation-previews', status: 200, durationMs: 15,
  }), true, 'write methods keep their row');
  assert.equal(shouldRecordServerRequestCompletion({
    method: 'GET', requestPath: '/api/conversation-previews', status: 200, durationMs: 15,
    completionEvent: 'closed',
  }), true, 'an early close is not a healthy completion');
  assert.equal(shouldRecordServerRequestCompletion({
    method: 'GET', requestPath: '/api/conversation-previews', status: 200, durationMs: 15, verbose: true,
  }), true);

  const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.js'), 'utf8');
  assert.match(server, /shouldRecordServerRequestCompletion\(/, 'the server request middleware applies the diet');
});

test('call proxy folds the four upstream process rows into the outcome unless verbose', async (t) => {
  withEnv(t, 'HASHI_WORKBENCH_VERBOSE_LOGS', undefined);
  const connection = { id: 'local', enabled: true };
  const buildProxy = (rows) => createCallProxy({
    enabled: true,
    debugLog: { record(event, details, options) { rows.push({ event, details, options }); } },
    registry: { get: () => connection, active: () => connection },
    connectionKeyFor: () => 'k1',
    gateway: {
      fromInstance: 'wb',
      request: async () => new Response(JSON.stringify({ ok: true }), {
        status: 200, headers: { 'content-type': 'application/json' },
      }),
    },
  });
  const request = {
    headers: { 'content-type': 'application/json' },
    hashiCorrelationId: 'corr-call',
    body: {
      operation: 'start', connection_id: 'local', connection_key: 'k1',
      client_id: 'client', agent_id: 'agent', session_id: 'session', context_generation: 1,
      generation: 'g1', call_id: 'call-1',
    },
  };
  const reply = () => ({ status(n) { this.statusCode = n; return this; }, set() { return this; }, json(body) { this.body = body; return this; } });

  const quietRows = [];
  const quietReply = reply();
  await buildProxy(quietRows)(request, quietReply);
  assert.equal(quietReply.statusCode, 200);
  assert.ok(quietRows.some((row) => row.event === 'call.proxy.completed'));
  for (const processEvent of [
    'call.proxy.upstream_started', 'call.proxy.upstream_headers',
    'call.proxy.upstream_body_started', 'call.proxy.upstream_body_completed',
  ]) {
    assert.equal(quietRows.some((row) => row.event === processEvent), false, processEvent);
  }

  withEnv(t, 'HASHI_WORKBENCH_VERBOSE_LOGS', '1');
  const verboseRows = [];
  await buildProxy(verboseRows)(request, reply());
  for (const processEvent of [
    'call.proxy.upstream_started', 'call.proxy.upstream_headers',
    'call.proxy.upstream_body_started', 'call.proxy.upstream_body_completed',
  ]) {
    assert.ok(verboseRows.some((row) => row.event === processEvent), processEvent);
  }
});

test('disk hygiene reclaims expired stall traces and protects the write grace window', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-stall-hygiene-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const logs = path.join(root, 'logs');
  fs.mkdirSync(logs, { recursive: true });
  const now = Date.now();
  const write = (name, ageMs) => {
    const filePath = path.join(logs, name);
    fs.writeFileSync(filePath, name);
    const modified = new Date(now - ageMs);
    fs.utimesSync(filePath, modified, modified);
    return filePath;
  };
  const expired = write('workbench-stall-2026-11-01T00-00-00Z.etl', 20 * DAY);
  const recent = write('workbench-stall-2026-12-27T00-00-00Z.etl', 2 * DAY);
  const fresh = write('workbench-stall-2026-12-29T00-00-00Z.etl', 0);
  const unrelated = write('other-trace-2026-11-01.etl', 20 * DAY);
  const otherExtension = write('workbench-stall-2026-11-01.etl.txt', 20 * DAY);

  const removed = diskHygiene.sweepStallTraces(logs, { now });

  assert.deepEqual(removed, [expired], 'only the expired workbench-stall trace is removed');
  assert.equal(fs.existsSync(recent), true, 'a trace inside the retention window survives');
  assert.equal(fs.existsSync(fresh), true, 'a trace inside the write grace window survives');
  assert.equal(fs.existsSync(unrelated), true, 'an unrelated .etl file is never matched');
  assert.equal(fs.existsSync(otherExtension), true, 'only workbench-stall-*.etl files are matched');

  // Even a trace nominally past its age is spared while it is inside the grace window.
  const graceDir = path.join(root, 'grace');
  fs.mkdirSync(graceDir, { recursive: true });
  const graceTrace = path.join(graceDir, 'workbench-stall-just-written.etl');
  fs.writeFileSync(graceTrace, 'still being written');
  const graceSpared = diskHygiene.sweepStallTraces(graceDir, { now, maxAgeMs: 1 });
  assert.deepEqual(graceSpared, []);
  assert.equal(fs.existsSync(graceTrace), true);

  const secondExpired = write('workbench-stall-2026-10-01T00-00-00Z.etl', 30 * DAY);
  const swept = diskHygiene.sweepWorkbenchDisk({
    directories: { diagnostics: path.join(root, 'diagnostics'), logs },
    now,
  });
  assert.ok(swept.stallTraces.includes(secondExpired), 'the disk sweep wires stall traces in');
  assert.equal(fs.existsSync(recent), true, 'the disk sweep still keeps traces inside retention');
});

test('the log writer default rotation is 10 MiB by four backups and stays env-overridable', () => {
  assert.equal(debugLogging.LOG_MAX_BYTES_DEFAULT, 10 * 1024 * 1024);
  assert.equal(debugLogging.LOG_BACKUPS_DEFAULT, 4);
  const source = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'debug_log.cjs'), 'utf8');
  assert.match(source, /HASHI_WORKBENCH_LOG_MAX_BYTES/);
  assert.match(source, /HASHI_WORKBENCH_LOG_BACKUPS/);
});
