import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import { once } from 'node:events';

import { createHttpObservability } from './http_observability.js';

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

// These cases exercise the legacy full-volume evidence path; the default log
// diet keeps healthy fast GET rows out unless verbose logging is on.
function withVerboseLogs(t) {
  const previous = process.env.HASHI_WORKBENCH_VERBOSE_LOGS;
  process.env.HASHI_WORKBENCH_VERBOSE_LOGS = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.HASHI_WORKBENCH_VERBOSE_LOGS;
    else process.env.HASHI_WORKBENCH_VERBOSE_LOGS = previous;
  });
}

test('express JSON bootstrap records receipt and parse latency before downstream work and preserves trace context', async (t) => {
  const log = memoryLog();
  const observed = createHttpObservability({ debugLog: log });
  let outboundHeaders = null;
  const outboundFetch = observed.observedFetch(async (_input, init) => {
    outboundHeaders = new Headers(init.headers);
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json', 'content-length': '2' }),
      clone() { return { text: async () => '{}' }; },
    };
  });
  const restore = observed.patchExpressJson(express);
  t.after(restore);
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.post('/probe', async (req, res) => {
    const context = observed.context();
    await outboundFetch('https://hashi.test/workbench/v1/status');
    res.json({
      ok: true,
      correlation_id: context?.correlationId,
      trace_id: context?.traceId,
      value: req.body.value,
    });
  });
  const server = http.createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/probe`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-hashi-correlation-id': 'corr-test',
      'x-hashi-trace-id': 'trace-test',
      'x-hashi-interaction-id': 'interaction-test',
    },
    body: JSON.stringify({ value: 42 }),
  });
  const body = await response.json();
  assert.equal(body.value, 42);
  assert.equal(body.correlation_id, 'corr-test');
  assert.equal(body.trace_id, 'trace-test');
  assert.equal(response.headers.get('x-hashi-correlation-id'), 'corr-test');
  assert.equal(outboundHeaders.get('x-hashi-correlation-id'), 'corr-test');
  assert.equal(outboundHeaders.get('x-hashi-trace-id'), 'trace-test');
  assert.equal(outboundHeaders.get('x-hashi-interaction-id'), 'interaction-test');
  assert.ok(outboundHeaders.get('x-hashi-span-id'));
  assert.ok(log.rows.some((row) => row.event === 'http.ingress.received'));
  const parsed = log.rows.find((row) => row.event === 'http.ingress.parsed');
  assert.ok(parsed);
  assert.ok(parsed.details.parse_duration_ms >= 0);
  assert.equal(parsed.options.correlationId, 'corr-test');
});

test('outbound observer never clones response bodies when content logging is disabled', async (t) => {
  withVerboseLogs(t);
  const log = memoryLog({ contentLogging: false });
  let cloned = false;
  let observedHeaders = null;
  const fakeResponse = {
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json', 'content-length': '120' }),
    clone() { cloned = true; throw new Error('clone must not be called'); },
  };
  const observed = createHttpObservability({ debugLog: log });
  const fetchImpl = observed.observedFetch(async (_input, init) => {
    observedHeaders = new Headers(init.headers);
    return fakeResponse;
  });
  assert.equal(await fetchImpl('https://hashi.test/api/health'), fakeResponse);
  assert.equal(cloned, false);
  assert.ok(observedHeaders.get('x-hashi-correlation-id'));
  assert.ok(observedHeaders.get('x-hashi-trace-id'));
  assert.ok(observedHeaders.get('x-hashi-span-id'));
  const completed = log.rows.find((row) => row.event === 'upstream.request.completed');
  assert.equal(completed.details.body_capture, 'disabled');
  assert.ok(completed.details.duration_ms >= 0);
});

test('outbound observer does not consume streaming or unknown-length responses even when content logging is enabled', async () => {
  const log = memoryLog({ contentLogging: true });
  for (const headers of [
    new Headers({ 'content-type': 'text/event-stream', 'content-length': '50' }),
    new Headers({ 'content-type': 'application/json' }),
    new Headers({ 'content-type': 'application/json', 'content-length': '2000000' }),
  ]) {
    let cloned = false;
    const response = {
      ok: true,
      status: 200,
      headers,
      clone() { cloned = true; throw new Error('must not consume'); },
    };
    const observed = createHttpObservability({ debugLog: log });
    const fetchImpl = observed.observedFetch(async () => response);
    assert.equal(await fetchImpl('https://hashi.test/stream'), response);
    assert.equal(cloned, false);
  }
});

test('live voice upstream bodies and responses are never captured by opt-in content logging', async () => {
  const log = memoryLog({ contentLogging: true });
  let cloned = false;
  const response = {
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json', 'content-length': '120' }),
    clone() { cloned = true; throw new Error('private response must not be cloned'); },
  };
  const fetchImpl = createHttpObservability({ debugLog: log }).observedFetch(async () => response);
  await fetchImpl('https://hashi.test/api/v1/live-voice/calls', {
    method: 'POST',
    body: JSON.stringify({ sdp: 'v=0\\r\\na=candidate:TURN-PRIVATE', transcript: 'private words' }),
  });
  assert.equal(cloned, false);
  const started = log.rows.find((row) => row.event === 'upstream.request.started');
  const completed = log.rows.find((row) => row.event === 'upstream.request.completed');
  assert.equal(started.options.content, undefined);
  assert.equal(completed.options.content, undefined);
  assert.equal(completed.details.body_capture, 'skipped_private');
});

test('content logging enforces actual bytes even when upstream declares a smaller body', async (t) => {
  withVerboseLogs(t);
  const log = memoryLog({ contentLogging: true });
  const response = new Response('x'.repeat(1_048_577), {
    headers: { 'content-type': 'text/plain', 'content-length': '2' },
  });
  const fetchImpl = createHttpObservability({ debugLog: log }).observedFetch(async () => response);
  assert.equal(await fetchImpl('https://hashi.test/status'), response);
  const completed = log.rows.find((row) => row.event === 'upstream.request.completed');
  assert.equal(completed.options.content, undefined);
  assert.equal(completed.details.body_capture, 'failed');
  assert.equal((await response.text()).length, 1_048_577, 'logging must preserve the caller body');
});

test('outbound failure records safe nested socket facts without copying the cause message',async()=>{
  const log=memoryLog();
  const cause=Object.assign(Error('private host and port'),{code:'ECONNRESET',errno:-4077,syscall:'read'});
  const fetchImpl=createHttpObservability({debugLog:log}).observedFetch(async()=>{
    throw new TypeError('fetch failed',{cause});
  });
  await assert.rejects(fetchImpl('http://127.0.0.1/private?token=SECRET_QUERY'),/fetch failed/);
  const failed=log.rows.find(row=>row.event==='upstream.request.failed');
  assert.equal(failed.details.cause_type,'Error');
  assert.equal(failed.details.cause_code,'ECONNRESET');
  assert.equal(failed.details.cause_errno,-4077);
  assert.equal(failed.details.cause_syscall,'read');
  assert.ok(!JSON.stringify(failed.details).includes('private host'));
  assert.ok(!JSON.stringify(log.rows).includes('SECRET_QUERY'));
});

test('undici idle-socket recycling is classified as retryable transport noise', async () => {
  const log = memoryLog();
  const cause = Object.assign(Error('other side closed'), { code: 'UND_ERR_SOCKET' });
  const fetchImpl = createHttpObservability({ debugLog: log }).observedFetch(async () => {
    throw new TypeError('fetch failed', { cause });
  });
  await assert.rejects(fetchImpl('http://127.0.0.1/workbench/v1/status'), /fetch failed/);
  const failed = log.rows.find((row) => row.event === 'upstream.request.failed');
  assert.equal(failed.details.cause_code, 'UND_ERR_SOCKET');
  assert.equal(failed.details.transport_class, 'socket_recycled_without_response');
  assert.equal(failed.details.retryable_transport, true);
  assert.equal(failed.options.severity, 'warning');
});
