import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import debugLogging from '../debug_log.cjs';
import {
  MAX_LIMIT,
  REDACTED,
  createLanLogsRouter,
  listSources,
  parseSince,
  queryLanLogs,
  redactRecord,
  resolveSource,
  scrubText,
} from './lan_logs_api.js';

const NOW = Date.parse('2026-12-02T10:00:00.000Z');

function record(overrides = {}) {
  return {
    schema_version: 3,
    event_id: '11111111-1111-4111-8111-111111111111',
    run_id: '22222222-2222-4222-8222-222222222222',
    sequence: 1,
    at: '2026-12-02T09:59:00.000Z',
    component: 'workbench-server',
    severity: 'info',
    event: 'http.request.completed',
    correlation_id: '33333333-3333-4333-8333-333333333333',
    pid: 4242,
    details: {
      method: 'GET',
      path: '/api/chat/messages',
      status: 200,
      duration_ms: 12.5,
    },
    ...overrides,
  };
}

async function seedTempRoot(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lan-logs-'));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

async function writeJsonl(dir, name, records) {
  await fs.writeFile(
    path.join(dir, name),
    `${records.map((item) => JSON.stringify(item)).join('\n')}\n`,
    'utf8',
  );
}

test('redaction replaces private message text and credentials, and keeps diagnostics', () => {
  const input = {
    at: '2026-12-02T09:59:00.000Z',
    severity: 'error',
    event: 'chat.send.failed',
    correlation_id: 'corr-1',
    pid: 99,
    details: {
      method: 'POST',
      path: '/api/chat/send',
      status: 502,
      duration_ms: 1834.25,
      request_id: 'req-9',
      session_id: 'ses-9',
      message: '老板 my private chat body',
      prompt: 'what is my bank balance',
      text: 'literal user text',
      caption: '我的银行余额是 987654',
      content: 'chat content',
      body: '{"text":"hello"}',
      api_key: 'sk-live-abcdefghijklmnop',
      Authorization: 'Bearer abcdef0123456789',
      cookie: 'session=deadbeef',
      client_secret: 'shhh',
      error_message: 'upstream refused',
      error_code: 'ECONNREFUSED',
      stack: 'Error: upstream refused\n    at send (/srv/chat.js:120:9)',
      line: 120,
      file: '/srv/chat.js',
    },
  };
  const output = redactRecord(input);

  for (const key of ['message', 'prompt', 'text', 'caption', 'content', 'body', 'api_key', 'Authorization', 'cookie', 'client_secret']) {
    assert.equal(output.details[key], REDACTED, `${key} must be redacted`);
  }
  // The redacted record still names what was dropped.
  assert.equal(Object.hasOwn(output.details, 'message'), true);

  assert.equal(output.details.error_message, 'upstream refused');
  assert.equal(output.details.error_code, 'ECONNREFUSED');
  assert.equal(output.details.stack, input.details.stack);
  assert.equal(output.details.status, 502);
  assert.equal(output.details.path, '/api/chat/send');
  assert.equal(output.details.method, 'POST');
  assert.equal(output.details.duration_ms, 1834.25);
  assert.equal(output.details.request_id, 'req-9');
  assert.equal(output.details.session_id, 'ses-9');
  assert.equal(output.details.line, 120);
  assert.equal(output.details.file, '/srv/chat.js');
  assert.equal(output.at, input.at);
  assert.equal(output.severity, 'error');
  assert.equal(output.event, 'chat.send.failed');
  assert.equal(output.correlation_id, 'corr-1');
  assert.equal(output.pid, 99);

  // Nested containers are walked, not copied wholesale.
  const nested = redactRecord({ details: { payload: { user_message: 'hi', token: 'abc' } } });
  assert.equal(nested.details.payload, REDACTED);
  // The input object is untouched.
  assert.equal(input.details.message, '老板 my private chat body');
});

test('scrubText removes credential shapes pasted into free text', () => {
  assert.equal(
    scrubText('GET /x?access_token=abc123&next=1'),
    'GET /x?access_token=[REDACTED]&next=1',
  );
  assert.match(scrubText('Authorization: Bearer abcdefgh12345678'), /Bearer \[REDACTED\]/u);
  assert.match(scrubText('key sk-abcdefghijklmnopqrst'), /\[REDACTED_API_KEY\]/u);
  // Ordinary paths and stacks survive.
  assert.equal(scrubText('at send (/srv/chat.js:120:9)'), 'at send (/srv/chat.js:120:9)');
});

test('source whitelist rejects traversal, absolute paths and unknown names', async (t) => {
  const dir = await seedTempRoot(t);
  await writeJsonl(dir, 'workbench-server.jsonl', [record()]);
  const sources = await listSources(dir);

  assert.equal(resolveSource(sources, 'workbench-server').name, 'workbench-server');
  assert.equal(resolveSource(sources, 'workbench-server.jsonl').name, 'workbench-server');

  for (const bad of ['../etc/passwd', '..\\windows\\system32', '/etc/passwd', 'C:\\secrets', 'sub/other']) {
    assert.throws(() => resolveSource(sources, bad), /invalid_source/u, bad);
  }
  assert.throws(() => resolveSource(sources, 'nope'), /unknown_source/u);
});

test('source listing exposes only top-level .jsonl files in the observability root', async (t) => {
  const dir = await seedTempRoot(t);
  await writeJsonl(dir, 'workbench-server.jsonl', [record()]);
  await writeJsonl(dir, 'workbench-electron.jsonl', [record()]);
  await fs.writeFile(path.join(dir, 'workbench-server.jsonl.1'), '{"at":"2026-12-01T00:00:00.000Z"}\n');
  await fs.writeFile(path.join(dir, 'notes.txt'), 'not a log');
  await fs.mkdir(path.join(dir, 'nested'));
  await writeJsonl(path.join(dir, 'nested'), 'hidden.jsonl', [record()]);

  const sources = await listSources(dir);
  assert.deepEqual(sources.map((source) => source.name), ['workbench-electron', 'workbench-server']);
  assert.ok(sources.every((source) => source.bytes > 0));
});

test('query filters by level, since and limit, and reports truncation', async (t) => {
  const dir = await seedTempRoot(t);
  await writeJsonl(dir, 'workbench-server.jsonl', [
    record({ sequence: 1, at: '2026-12-02T09:00:00.000Z', severity: 'info' }),
    record({ sequence: 2, at: '2026-12-02T09:10:00.000Z', severity: 'warning' }),
    record({ sequence: 3, at: '2026-12-02T09:20:00.000Z', severity: 'error' }),
    record({ sequence: 4, at: '2026-12-02T09:30:00.000Z', severity: 'error' }),
  ]);
  const sources = await listSources(dir);

  const errors = await queryLanLogs(sources, { level: 'error', now: NOW });
  assert.equal(errors.entries.length, 2);
  assert.deepEqual(errors.entries.map((entry) => entry.sequence), [4, 3]);

  const warnings = await queryLanLogs(sources, { level: 'warn', now: NOW });
  assert.deepEqual(warnings.entries.map((entry) => entry.sequence), [2]);

  const recent = await queryLanLogs(sources, { since: '50', now: NOW });
  assert.deepEqual(recent.entries.map((entry) => entry.sequence), [4, 3, 2]);

  const limited = await queryLanLogs(sources, { limit: 2, now: NOW });
  assert.equal(limited.entries.length, 2);
  assert.equal(limited.truncated, true);
  assert.equal(limited.scanned.matched, 4);

  const all = await queryLanLogs(sources, { now: NOW });
  assert.equal(all.truncated, false);

  await assert.rejects(() => queryLanLogs(sources, { level: 'nope' }), /invalid_level/u);
  await assert.rejects(() => queryLanLogs(sources, { since: 'yesterday' }), /invalid_since/u);
  await assert.rejects(() => queryLanLogs(sources, { limit: 0 }), /invalid_limit/u);
});

test('query output is redacted end to end, never the raw line', async (t) => {
  const dir = await seedTempRoot(t);
  await writeJsonl(dir, 'workbench-server.jsonl', [
    record({
      severity: 'error',
      details: {
        method: 'POST',
        path: '/api/chat/send',
        status: 500,
        duration_ms: 42,
        message: 'private user words',
        api_key: 'sk-live-abcdefghijklmnop',
        stack: 'Error: boom\n    at handler (/srv/app.js:9:3)',
      },
    }),
  ]);
  const sources = await listSources(dir);
  const payload = await queryLanLogs(sources, { now: NOW });
  const text = JSON.stringify(payload);
  assert.equal(text.includes('private user words'), false);
  assert.equal(text.includes('sk-live-abcdefghijklmnop'), false);
  assert.equal(payload.entries[0].details.message, REDACTED);
  assert.equal(payload.entries[0].details.api_key, REDACTED);
  assert.equal(payload.entries[0].details.stack, 'Error: boom\n    at handler (/srv/app.js:9:3)');
  assert.equal(payload.entries[0].details.status, 500);
  assert.equal(payload.entries[0].log_source, 'workbench-server');
  assert.equal(payload.scanned.limit, 200);
  assert.ok(MAX_LIMIT >= 200);
});

test('an attachment chat turn is redacted even when content logging stored its caption', async (t) => {
  const dir = await seedTempRoot(t);
  // Build the record the way the server writes it: the real logger, content
  // capture switched on, and the same content object `chat.outbound.prepared`
  // passes for a multipart send (`server/index.js`). Nothing is hand-shaped, so
  // this test keeps tracking the live structure instead of a stale copy of it.
  const previousRuntime = process.env.HASHI_WORKBENCH_DEBUG_RUNTIME;
  const previousContent = process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING;
  process.env.HASHI_WORKBENCH_DEBUG_RUNTIME = '1';
  process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING = '1';
  t.after(() => {
    if (previousRuntime === undefined) delete process.env.HASHI_WORKBENCH_DEBUG_RUNTIME;
    else process.env.HASHI_WORKBENCH_DEBUG_RUNTIME = previousRuntime;
    if (previousContent === undefined) delete process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING;
    else process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING = previousContent;
  });

  const filePath = path.join(dir, 'workbench-server.jsonl');
  const logger = debugLogging.createWorkbenchDebugLogger('workbench-server', { filePath });
  assert.equal(logger.contentLogging, true);
  logger.record('chat.outbound.prepared', {
    agent_id: 'kasumi',
    text_characters: 34,
    status: 502,
    duration_ms: 187.4,
    method: 'POST',
    path: '/api/chat/send',
    request_id: 'req-7',
  }, {
    correlationId: 'corr-7',
    content: {
      text: 'private words sent with a picture',
      caption: '我的银行余额是 987654',
      media_type: 'image/png',
    },
  });
  await logger.flush();

  // Content logging really did write the caption to disk. Without this the
  // assertions below could pass just because nothing was captured.
  const raw = await fs.readFile(filePath, 'utf8');
  assert.equal(raw.includes('我的银行余额是 987654'), true);

  const sources = await listSources(dir);
  const payload = await queryLanLogs(sources, { now: NOW });
  const serialised = JSON.stringify(payload);
  assert.equal(serialised.includes('我的银行余额是 987654'), false);
  assert.equal(serialised.includes('private words sent with a picture'), false);

  const entry = payload.entries[0];
  assert.equal(entry.event, 'chat.outbound.prepared');
  assert.equal(entry.debug_content.text, REDACTED);
  assert.equal(entry.debug_content.caption, REDACTED);
  // Diagnostics carried alongside the captured content survive untouched.
  assert.equal(entry.debug_content.media_type, 'image/png');
  assert.equal(entry.details.status, 502);
  assert.equal(entry.details.duration_ms, 187.4);
  assert.equal(entry.details.method, 'POST');
  assert.equal(entry.details.path, '/api/chat/send');
  assert.equal(entry.details.request_id, 'req-7');
  assert.equal(entry.correlation_id, 'corr-7');
  assert.equal(typeof entry.pid, 'number');
  assert.ok(entry.at);

  // And the same record over the wire, through the real router a LAN client
  // talks to: the response body must not carry the caption either.
  const origin = await startApp(t, { rootDir: dir, clientScope: () => 'lan' });
  const response = await fetch(`${origin}/api/diagnostics/lan-logs`);
  assert.equal(response.status, 200);
  const wire = await response.text();
  assert.equal(wire.includes('我的银行余额是 987654'), false);
  const body = JSON.parse(wire);
  assert.equal(body.entries[0].debug_content.caption, REDACTED);
  assert.equal(body.entries[0].debug_content.text, REDACTED);
  assert.equal(body.entries[0].debug_content.media_type, 'image/png');
  assert.equal(body.entries[0].details.status, 502);
});

test('parseSince accepts ISO, epochs and minutes', () => {
  assert.equal(parseSince('', NOW), null);
  assert.equal(parseSince('60', NOW), NOW - 60 * 60_000);
  assert.equal(parseSince('2026-12-02T09:00:00.000Z', NOW), Date.parse('2026-12-02T09:00:00.000Z'));
  assert.equal(parseSince(String(NOW), NOW), NOW);
  assert.ok(Number.isNaN(parseSince('not-a-date', NOW)));
});

async function startApp(t, { clientScope, rootDir, instanceId = 'WB-TEST' }) {
  const app = express();
  app.use('/api/diagnostics', createLanLogsRouter({ rootDir, clientScope, instanceId, now: () => NOW }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address();
  return `http://127.0.0.1:${port}`;
}

test('loopback may read; public is refused; a forwarded request is refused', async (t) => {
  const dir = await seedTempRoot(t);
  await writeJsonl(dir, 'workbench-server.jsonl', [
    record({ severity: 'error', details: { method: 'GET', path: '/x', status: 500, duration_ms: 3 } }),
  ]);

  const openOrigin = await startApp(t, { rootDir: dir });
  const ok = await fetch(`${openOrigin}/api/diagnostics/lan-logs`);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.ok, true);
  assert.equal(body.instance_id, 'WB-TEST');
  assert.equal(body.client_scope, 'loopback');
  assert.equal(body.path, '/api/diagnostics/lan-logs');
  assert.equal(body.entries.length, 1);
  assert.equal(body.entries[0].details.status, 500);
  assert.deepEqual(body.sources.map((source) => source.name), ['workbench-server']);

  // HEAD is allowed too (read-only contract).
  const head = await fetch(`${openOrigin}/api/diagnostics/lan-logs`, { method: 'HEAD' });
  assert.equal(head.status, 200);

  const proxied = await fetch(`${openOrigin}/api/diagnostics/lan-logs`, {
    headers: { 'X-Forwarded-For': '203.0.113.9' },
  });
  assert.equal(proxied.status, 403);
  assert.equal((await proxied.json()).error, 'proxy_not_allowed');

  const publicOrigin = await startApp(t, { rootDir: dir, clientScope: () => 'public' });
  const refused = await fetch(`${publicOrigin}/api/diagnostics/lan-logs`);
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).error, 'lan_required');

  const unknownOrigin = await startApp(t, { rootDir: dir, clientScope: () => 'unknown' });
  const unknown = await fetch(`${unknownOrigin}/api/diagnostics/lan-logs`);
  assert.equal(unknown.status, 403);
  assert.equal((await unknown.json()).error, 'lan_required');
});

test('LAN clients get the same read-only view as loopback', async (t) => {
  const dir = await seedTempRoot(t);
  await writeJsonl(dir, 'workbench-server.jsonl', [
    record({ severity: 'warning', details: { method: 'GET', path: '/y', status: 404, duration_ms: 1 } }),
  ]);
  const origin = await startApp(t, { rootDir: dir, clientScope: () => 'lan' });
  const response = await fetch(`${origin}/api/diagnostics/lan-logs?level=warn&limit=5`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.client_scope, 'lan');
  assert.equal(body.entries.length, 1);
  assert.equal(body.scanned.limit, 5);
});

test('bad query parameters answer with a stable error code, not a stack', async (t) => {
  const dir = await seedTempRoot(t);
  await writeJsonl(dir, 'workbench-server.jsonl', [record()]);
  const origin = await startApp(t, { rootDir: dir });

  const unknown = await fetch(`${origin}/api/diagnostics/lan-logs?source=..%2F..%2Fetc%2Fpasswd`);
  assert.equal(unknown.status, 400);
  const unknownBody = await unknown.json();
  assert.equal(unknownBody.error, 'invalid_source');
  assert.equal(JSON.stringify(unknownBody).includes('root:'), false);

  const missing = await fetch(`${origin}/api/diagnostics/lan-logs?source=not-a-log`);
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).error, 'unknown_source');

  const badLevel = await fetch(`${origin}/api/diagnostics/lan-logs?level=loud`);
  assert.equal(badLevel.status, 400);
  assert.equal((await badLevel.json()).error, 'invalid_level');
});
