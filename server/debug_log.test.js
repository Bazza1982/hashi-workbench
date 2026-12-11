import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import debugLogging from '../debug_log.cjs';

function withDebugEnv(callback) {
  const previousDebug = process.env.HASHI_WORKBENCH_DEBUG_RUNTIME;
  const previousContent = process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING;
  process.env.HASHI_WORKBENCH_DEBUG_RUNTIME = '1';
  process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING = '1';
  return Promise.resolve().then(callback).finally(() => {
    if (previousDebug === undefined) delete process.env.HASHI_WORKBENCH_DEBUG_RUNTIME;
    else process.env.HASHI_WORKBENCH_DEBUG_RUNTIME = previousDebug;
    if (previousContent === undefined) delete process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING;
    else process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING = previousContent;
  });
}

test('Workbench logger records debug content but always redacts credentials and real binary values', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workbench-log-'));
  const filePath = path.join(root, 'workbench.jsonl');
  try {
    await withDebugEnv(async () => {
      const logger = debugLogging.createWorkbenchDebugLogger('workbench-test', { filePath });
      logger.record('chat.requested', { ok: true }, {
        content: {
          prompt: 'full test prompt',
          token: 'secret-token-value',
          sharedToken: 'another-secret-token',
          apiKey: 'api-secret-value',
          sdp_answer: 'v=0\r\na=candidate:TURN-PRIVATE',
          file_data: Buffer.from('binary'),
          bytes: 4096,
          json_payload: JSON.stringify({ password: 'inside-json', sdp: 'v=0\\r\\na=ice-pwd:TURN-SECRET', safe: 'yes' }),
        },
      });
      await logger.flush();
      const row = JSON.parse(fs.readFileSync(filePath, 'utf8').trim());
      assert.equal(row.debug_content.prompt, 'full test prompt');
      assert.equal(row.debug_content.token, '[REDACTED]');
      assert.equal(row.debug_content.sharedToken, '[REDACTED]');
      assert.equal(row.debug_content.apiKey, '[REDACTED]');
      assert.equal(row.debug_content.sdp_answer, '[REDACTED]');
      assert.equal(row.debug_content.file_data.binary_redacted, true);
      assert.equal(row.debug_content.bytes, 4096, 'numeric byte counts are diagnostic metrics, not binary bodies');
      assert.match(row.debug_content.json_payload, /\[REDACTED\]/);
      assert.doesNotMatch(row.debug_content.json_payload, /inside-json/);
      assert.doesNotMatch(row.debug_content.json_payload, /TURN-SECRET/);
      assert.equal(row.schema_version, 3);
      assert.equal(logger.health().write_failures, 0);
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('safe serializer preserves Error and Headers diagnostics without leaking authorization', () => {
  const headers = new Headers({ authorization: 'Bearer abcdefghijklmnop', 'x-test': 'ok' });
  const error = Object.assign(new Error('boom'), { code: 'E_TEST', status: 502 });
  const safe = debugLogging.safe({ headers, error });
  assert.equal(safe.headers.authorization, '[REDACTED]');
  assert.equal(safe.headers['x-test'], 'ok');
  assert.equal(safe.error.name, 'Error');
  assert.equal(safe.error.message, 'boom');
  assert.equal(safe.error.code, 'E_TEST');
  assert.equal(safe.error.status, 502);
  assert.match(safe.error.stack, /boom/);
});

test('UI diagnostic metadata survives when full content logging is disabled', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workbench-ui-log-'));
  const filePath = path.join(root, 'workbench.jsonl');
  const previousDebug = process.env.HASHI_WORKBENCH_DEBUG_RUNTIME;
  const previousContent = process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING;
  process.env.HASHI_WORKBENCH_DEBUG_RUNTIME = '0';
  process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING = '0';
  try {
    const logger = debugLogging.createWorkbenchDebugLogger('workbench-test', { filePath });
    logger.record('ui.error.javascript', { page: '/' }, {
      correlationId: 'corr-1',
      content: {
        event_id: 'ui-1', interaction_id: 'interaction-1', trace_id: 'trace-1',
        exception_type: 'TypeError', error_message: 'safe diagnostic failure', stack: 'private stack',
        line: 17, column: 4, duration_ms: 42, accessible_label: 'Send',
        operation: 'pull', outcome: 'ok', sync_scheduled: true,
        text: 'do not promote this user text',
      },
    });
    await logger.flush();
    const row = JSON.parse(fs.readFileSync(filePath, 'utf8').trim());
    assert.equal(row.debug_content, undefined);
    assert.equal(row.severity, 'error');
    assert.equal(row.diagnostics.event_id, 'ui-1');
    assert.equal(row.diagnostics.interaction_id, 'interaction-1');
    assert.equal(row.diagnostics.trace_id, 'trace-1');
    assert.equal(row.diagnostics.exception_type, 'TypeError');
    assert.equal(row.diagnostics.error_message, 'safe diagnostic failure');
    assert.equal(row.diagnostics.line, 17);
    assert.equal(row.diagnostics.column, 4);
    assert.equal(row.diagnostics.duration_ms, 42);
    assert.equal(row.diagnostics.accessible_label, 'Send');
    assert.equal(row.diagnostics.operation, 'pull');
    assert.equal(row.diagnostics.outcome, 'ok');
    assert.equal(row.diagnostics.sync_scheduled, true);
    assert.equal(row.diagnostics.text, undefined);
    assert.equal(row.diagnostics.stack, undefined);
  } finally {
    if (previousDebug === undefined) delete process.env.HASHI_WORKBENCH_DEBUG_RUNTIME;
    else process.env.HASHI_WORKBENCH_DEBUG_RUNTIME = previousDebug;
    if (previousContent === undefined) delete process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING;
    else process.env.HASHI_WORKBENCH_DEBUG_CONTENT_LOGGING = previousContent;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('component loggers inherit the active server request trace when explicit IDs are absent', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workbench-context-log-'));
  const filePath = path.join(root, 'workbench.jsonl');
  const symbol = Symbol.for('hashi.workbench.observability.context');
  const previous = globalThis[symbol];
  globalThis[symbol] = () => ({
    correlationId: 'corr-inherited',
    traceId: 'trace-inherited',
    spanId: 'span-inherited',
    parentSpanId: 'parent-inherited',
    interactionId: 'interaction-inherited',
  });
  try {
    const logger = debugLogging.createWorkbenchDebugLogger('workbench-test', { filePath });
    logger.record('domain.operation.completed', { ok: true });
    await logger.flush();
    const row = JSON.parse(fs.readFileSync(filePath, 'utf8').trim());
    assert.equal(row.correlation_id, 'corr-inherited');
    assert.equal(row.trace_id, 'trace-inherited');
    assert.equal(row.span_id, 'span-inherited');
    assert.equal(row.parent_span_id, 'parent-inherited');
    assert.equal(row.interaction_id, 'interaction-inherited');
  } finally {
    if (previous === undefined) delete globalThis[symbol];
    else globalThis[symbol] = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('critical records are durable synchronously while ordinary records drain through the queue', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workbench-durable-log-'));
  const filePath = path.join(root, 'workbench.jsonl');
  try {
    const logger = debugLogging.createWorkbenchDebugLogger('workbench-test', { filePath });
    logger.record('ordinary.event', { sequence: 1 });
    logger.record('process.fatal', { sequence: 2 }, { severity: 'critical' });
    assert.ok(fs.existsSync(filePath), 'critical event is present without waiting for async drain');
    await logger.flush();
    const rows = fs.readFileSync(filePath, 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(rows.length, 2);
    assert.deepEqual(new Set(rows.map((row) => row.details.sequence)), new Set([1, 2]));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('ordinary log rotation drains asynchronously and preserves the backup chain', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workbench-rotate-log-'));
  const filePath = path.join(root, 'workbench.jsonl');
  try {
    const logger = debugLogging.createWorkbenchDebugLogger('workbench-test', {
      filePath, maximumBytes: 1024 * 1024, backups: 2,
    });
    for (let sequence = 0; sequence < 36; sequence += 1) {
      logger.record('ordinary.large_event', { sequence, payload: 'x'.repeat(30_000) });
    }
    await logger.flush();
    logger.record('ordinary.after_rotation', { sequence: 37 });
    await logger.flush();
    assert.ok(fs.existsSync(`${filePath}.1`));
    assert.ok(fs.statSync(`${filePath}.1`).size >= 1024 * 1024);
    assert.match(fs.readFileSync(filePath, 'utf8'), /ordinary\.after_rotation/);
    assert.equal(logger.health().write_failures, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
