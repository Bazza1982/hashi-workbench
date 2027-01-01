import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

import debugLogging from '../debug_log.cjs';
import { createChatUnreadRouter } from './chat_unread_store.js';

// Windows reports a file held by an indexer, virus scanner or a rotation in
// another process as EBUSY/EPERM. These tests replace node:fs instead of
// guessing at timing so the recovery and the honest failure paths are both
// deterministic.
function sharingViolation() {
  return Object.assign(new Error('EBUSY: resource busy or locked, open log file'), { code: 'EBUSY' });
}

function scratchDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-log-recovery-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function readRows(filePath) {
  if (!fs.existsSync(filePath)) return [];
  return fs.readFileSync(filePath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

// Writer recovery cases use arbitrary info events and expect all of them on
// disk; the default UI telemetry log diet is covered separately in log_diet.test.js.
function withVerboseLogs(t) {
  const previous = process.env.HASHI_WORKBENCH_VERBOSE_LOGS;
  process.env.HASHI_WORKBENCH_VERBOSE_LOGS = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.HASHI_WORKBENCH_VERBOSE_LOGS;
    else process.env.HASHI_WORKBENCH_VERBOSE_LOGS = previous;
  });
}

function quietErrors() {
  const messages = [];
  const original = console.error;
  console.error = (...args) => messages.push(args.map(String).join(' '));
  return { messages, restore() { console.error = original; } };
}

async function waitFor(predicate, label, timeoutMs = 4000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

// The writer retries a failed append on a timer it deliberately unrefs
// (debug_log.cjs `scheduleRetry`), so a pending `recordAsync` can only advance
// when that timer fires. An unref'd timer owns no handle: awaiting such a promise
// hands the event loop nothing to wait for, node drains it, the test runner
// declares the file failed with "Promise resolution is still pending but the
// event loop has already resolved" and cancels every case in it (Node 22 on
// Linux, which is what CI runs). Holding one ref'd handle for exactly as long as
// the awaited work is in flight is what makes the await a real wait. The same
// helper, for the same reason, lives in server/minato/minato_pit_remediation.test.js.
async function keepLoopAlive(work) {
  const hold = setInterval(() => {}, 1000);
  try {
    return await (typeof work === 'function' ? work() : work);
  } finally {
    clearInterval(hold);
  }
}

test('a transient Windows sharing violation is retried instead of losing the batch', async (t) => {
  const directory = scratchDirectory(t);
  const filePath = path.join(directory, 'telemetry.jsonl');
  const errors = quietErrors();
  const realAppendFile = fs.appendFile;
  let attempts = 0;
  fs.appendFile = function patched(target, payload, encoding, callback) {
    attempts += 1;
    if (attempts <= 2) {
      setImmediate(() => callback(sharingViolation()));
      return;
    }
    return realAppendFile.call(fs, target, payload, encoding, callback);
  };
  t.after(() => { fs.appendFile = realAppendFile; errors.restore(); });

  const logger = debugLogging.createWorkbenchDebugLogger('telemetry-retry-test', {
    filePath, batchSize: 8, retryDelayMs: 1, maximumWriteRetries: 4,
  });
  await keepLoopAlive(() => logger.recordAsync('ui.retry.event', { marker: 'kept' }));

  assert.equal(attempts, 3, 'the batch is attempted again after each sharing violation');
  const rows = readRows(filePath);
  assert.equal(rows.length, 1, 'the deferred record is written exactly once');
  assert.equal(rows[0].event, 'ui.retry.event');
  assert.equal(rows[0].details.marker, 'kept');
  const health = logger.health();
  assert.equal(health.write_retries, 2);
  assert.equal(health.recovered_writes, 1);
  assert.equal(health.write_failures, 0);
  assert.equal(health.dropped, 0);
  assert.ok(errors.messages.some((message) => message.includes('log write recovered')));
});

test('a lock that outlasts the retry budget fails honestly and writing resumes after release', async (t) => {
  const directory = scratchDirectory(t);
  const filePath = path.join(directory, 'telemetry.jsonl');
  const errors = quietErrors();
  const realAppendFile = fs.appendFile;
  let locked = true;
  fs.appendFile = function patched(target, payload, encoding, callback) {
    setImmediate(() => callback(locked ? sharingViolation() : null));
  };
  t.after(() => { fs.appendFile = realAppendFile; errors.restore(); });

  const logger = debugLogging.createWorkbenchDebugLogger('telemetry-lock-test', {
    filePath, batchSize: 8, retryDelayMs: 1, maximumWriteRetries: 2,
  });
  await keepLoopAlive(() => assert.rejects(() => logger.recordAsync('ui.locked.event', { marker: 'locked' })));

  const lockedHealth = logger.health();
  assert.equal(lockedHealth.write_failures, 1);
  assert.equal(lockedHealth.last_write_code, 'EBUSY');
  assert.equal(lockedHealth.write_retries, 2);
  assert.equal(lockedHealth.queue_depth, 0, 'a rejected batch does not stay queued as if it succeeded');
  assert.equal(readRows(filePath).length, 0, 'a failed batch is never reported as persisted');

  locked = false;
  fs.appendFile = function released(target, payload, encoding, callback) {
    return realAppendFile.call(fs, target, payload, encoding, callback);
  };
  await keepLoopAlive(() => logger.recordAsync('ui.after.release', { marker: 'released' }));

  const rows = readRows(filePath);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].event, 'ui.after.release');
  assert.equal(logger.health().write_failures, 1);
});

test('a durable record never renames the live file while an asynchronous append is in flight', async (t) => {
  const directory = scratchDirectory(t);
  const filePath = path.join(directory, 'telemetry.jsonl');
  fs.writeFileSync(filePath, `${JSON.stringify({ event: 'existing' })}\n`, 'utf8');
  const errors = quietErrors();
  const realAppendFile = fs.appendFile;
  let held = null;
  fs.appendFile = function capture(target, payload, encoding, callback) {
    held = { target, payload, encoding, callback };
  };
  t.after(() => { fs.appendFile = realAppendFile; errors.restore(); });

  const logger = debugLogging.createWorkbenchDebugLogger('telemetry-rotation-race-test', {
    filePath, batchSize: 8, maximumBytes: 1024 * 1024,
  });
  const inFlight = logger.recordAsync('ui.held.event', {});
  await waitFor(() => held !== null, 'the asynchronous append to be in flight');
  assert.equal(logger.health().writing, true);

  // Grow the live file past the rotation threshold while the append still holds it.
  fs.appendFileSync(filePath,
    `${JSON.stringify({ event: 'padding', pad: 'x'.repeat(1024 * 1024 + 2048) })}\n`, 'utf8');
  const renameCalls = [];
  const realRenameSync = fs.renameSync;
  fs.renameSync = function patchedRename(...args) {
    renameCalls.push(args[1]);
    return realRenameSync.apply(fs, args);
  };
  t.after(() => { fs.renameSync = realRenameSync; });

  const durable = logger.record('ui.durable.event', {}, { severity: 'critical' });
  assert.equal(durable, null,
    'an urgent record is not appended while an asynchronous append owns the file');
  assert.deepEqual(renameCalls, [], 'the live file is not renamed under an open handle');
  assert.equal(fs.existsSync(`${filePath}.1`), false);
  assert.ok(!readRows(filePath).some((row) => row.event === 'ui.durable.event'),
    'nothing is written past bytes the asynchronous append still owns');

  const resolved = held;
  fs.appendFile = realAppendFile;
  realAppendFile.call(fs, resolved.target, resolved.payload, resolved.encoding, resolved.callback);
  await keepLoopAlive(() => inFlight);
  await keepLoopAlive(() => logger.flush());

  const events = readRows(filePath).map((row) => row.event);
  assert.ok(events.includes('existing'));
  assert.ok(events.includes('ui.durable.event'));
  assert.ok(events.includes('ui.held.event'));
});

// A failed append does not mean the bytes are absent: node reports the failure of
// the call, not how much the operating system accepted. These two tests pin the
// two shapes of that failure: a record cut in half, and a batch that landed whole
// before the error was raised.
function payloadOf(payload) {
  return Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
}

test('a record cut in half is completed at the confirmed offset instead of written twice', async (t) => {
  const directory = scratchDirectory(t);
  const filePath = path.join(directory, 'telemetry.jsonl');
  const errors = quietErrors();
  const realAppendFile = fs.appendFile;
  const attempts = [];
  fs.appendFile = function patched(target, payload, encoding, callback) {
    const full = payloadOf(payload);
    attempts.push(full.length);
    if (attempts.length === 1) {
      // Land a third of the batch - inside the first record - then fail the call.
      const cut = Math.floor(full.length / 3);
      fs.appendFileSync(target, full.subarray(0, cut));
      setImmediate(() => callback(sharingViolation()));
      return undefined;
    }
    return realAppendFile.call(fs, target, payload, encoding, callback);
  };
  t.after(() => { fs.appendFile = realAppendFile; errors.restore(); });

  const logger = debugLogging.createWorkbenchDebugLogger('telemetry-partial-test', {
    filePath, batchSize: 8, retryDelayMs: 1, maximumWriteRetries: 4,
  });
  const first = logger.recordAsync('ui.first.event', { marker: 'first' });
  const second = logger.recordAsync('ui.second.event', { marker: 'second' });
  await keepLoopAlive(() => Promise.all([first, second]));

  assert.equal(attempts.length, 2, 'the batch is not appended again from the start');
  assert.ok(attempts[1] < attempts[0], 'the retry carries only the bytes that were missing');
  const rows = readRows(filePath);
  assert.deepEqual(rows.map((row) => row.event), ['ui.first.event', 'ui.second.event'],
    'each record is on disk exactly once and no torn line is left behind');
  assert.equal(rows[0].details.marker, 'first');
  assert.equal(rows[1].details.marker, 'second');
  const health = logger.health();
  assert.equal(health.write_retries, 1);
  assert.equal(health.recovered_writes, 1);
  assert.equal(health.write_failures, 0);
  assert.equal(health.pending_bytes, 0);
  assert.equal(health.partial_records_left, 0);
});

test('a batch that landed before the error is confirmed, not appended a second time', async (t) => {
  const directory = scratchDirectory(t);
  const filePath = path.join(directory, 'telemetry.jsonl');
  const errors = quietErrors();
  const realAppendFile = fs.appendFile;
  const attempts = [];
  fs.appendFile = function patched(target, payload, encoding, callback) {
    const full = payloadOf(payload);
    attempts.push(full.length);
    // Write the whole batch, then raise the sharing violation on the way out.
    fs.appendFileSync(target, full);
    setImmediate(() => callback(sharingViolation()));
    return undefined;
  };
  t.after(() => { fs.appendFile = realAppendFile; errors.restore(); });

  const logger = debugLogging.createWorkbenchDebugLogger('telemetry-landed-test', {
    filePath, batchSize: 8, retryDelayMs: 1, maximumWriteRetries: 4,
  });
  await keepLoopAlive(() => Promise.all([
    logger.recordAsync('ui.first.event', { marker: 'first' }),
    logger.recordAsync('ui.second.event', { marker: 'second' }),
  ]));

  assert.equal(attempts.length, 1, 'the batch is offered to the file once');
  const rows = readRows(filePath);
  assert.deepEqual(rows.map((row) => row.event), ['ui.first.event', 'ui.second.event'],
    'a record that is already on disk is not appended a second time');
  const health = logger.health();
  assert.equal(health.write_failures, 0);
  assert.equal(health.pending_bytes, 0);
});

test('an abandoned batch is rolled back instead of leaving a torn record', async (t) => {
  const directory = scratchDirectory(t);
  const filePath = path.join(directory, 'telemetry.jsonl');
  const errors = quietErrors();
  const realAppendFile = fs.appendFile;
  let attempts = 0;
  fs.appendFile = function patched(target, payload, encoding, callback) {
    attempts += 1;
    const full = payloadOf(payload);
    if (attempts === 1) {
      fs.appendFileSync(target, full.subarray(0, Math.floor(full.length / 3)));
    }
    setImmediate(() => callback(sharingViolation()));
    return undefined;
  };
  t.after(() => { fs.appendFile = realAppendFile; errors.restore(); });

  const logger = debugLogging.createWorkbenchDebugLogger('telemetry-abandoned-test', {
    filePath, batchSize: 8, retryDelayMs: 1, maximumWriteRetries: 2,
  });
  await keepLoopAlive(() => assert.rejects(() => logger.recordAsync('ui.abandoned.event', { marker: 'abandoned' })));

  assert.equal(fs.existsSync(filePath) ? fs.statSync(filePath).size : 0, 0,
    'the half-written prefix is removed rather than left as an unreadable line');
  assert.deepEqual(readRows(filePath), []);
  const health = logger.health();
  assert.equal(health.write_failures, 1);
  assert.equal(health.rolled_back_writes, 1);
  assert.equal(health.pending_bytes, 0);
});

// An urgent record used to be appended straight onto the file even when a failed
// append had already left half a record there: the two lines merged into one
// unreadable record, the urgent one was lost with it, and the caller was told the
// write succeeded. The residue is completed first now.
test('an urgent record completes a half-written record instead of being merged into it', async (t) => {
  const directory = scratchDirectory(t);
  const filePath = path.join(directory, 'telemetry.jsonl');
  const errors = quietErrors();
  const realAppendFile = fs.appendFile;
  let attempts = 0;
  fs.appendFile = function patched(target, payload, encoding, callback) {
    attempts += 1;
    if (attempts === 1) {
      // Land 12 bytes - inside the first record - and report EAGAIN, which is the
      // error Node raises for a call that is not guaranteed to have written nothing.
      fs.appendFileSync(target, payloadOf(payload).subarray(0, 12));
      setImmediate(() => callback(Object.assign(
        new Error('EAGAIN: resource temporarily unavailable, write log file'), { code: 'EAGAIN' })));
      return undefined;
    }
    return realAppendFile.call(fs, target, payload, encoding, callback);
  };
  t.after(() => { fs.appendFile = realAppendFile; errors.restore(); });

  const logger = debugLogging.createWorkbenchDebugLogger('telemetry-urgent-test', {
    filePath, batchSize: 8, retryDelayMs: 400, maximumWriteRetries: 4,
  });
  const ordinary = logger.recordAsync('ui.ordinary.event', { marker: 'ordinary' });
  await waitFor(() => logger.health().pending_bytes > 0, 'the partial append to be tracked');

  const durable = logger.record('ui.critical.event', { marker: 'critical' }, { severity: 'critical' });
  assert.ok(durable, 'the urgent record is confirmed only after the residue is complete');
  await keepLoopAlive(() => ordinary);

  const rows = readRows(filePath);
  assert.deepEqual(rows.map((row) => row.event), ['ui.ordinary.event', 'ui.critical.event'],
    'both records are readable and each is on disk once');
  assert.equal(rows[0].details.marker, 'ordinary');
  assert.equal(rows[1].details.marker, 'critical');
  const health = logger.health();
  assert.equal(health.pending_bytes, 0);
  assert.equal(health.partial_records_left, 0);
});

// The retry loop for an unreadable starting offset used to skip the budget check
// entirely, so a caller waited on a retry that was never allowed to end.
test('an unreadable file size spends the retry budget instead of waiting forever', async (t) => {
  const directory = scratchDirectory(t);
  const filePath = path.join(directory, 'telemetry.jsonl');
  const errors = quietErrors();
  const realStatSync = fs.statSync;
  let unreadable = true;
  fs.statSync = function patched(target, ...rest) {
    if (unreadable) {
      throw Object.assign(new Error('EACCES: permission denied, stat log file'), { code: 'EACCES' });
    }
    return realStatSync.call(fs, target, ...rest);
  };
  t.after(() => { fs.statSync = realStatSync; errors.restore(); });

  const logger = debugLogging.createWorkbenchDebugLogger('telemetry-unreadable-size-test', {
    filePath, batchSize: 8, retryDelayMs: 1, maximumWriteRetries: 2,
  });
  await keepLoopAlive(() => assert.rejects(() => logger.recordAsync('ui.unmeasurable.event', { marker: 'x' }),
    /observability_log_not_measurable/));

  const health = logger.health();
  assert.equal(health.write_failures, 1);
  assert.equal(health.last_write_code, 'EACCES', 'the real cause is reported, not a generic one');
  assert.equal(health.write_retries, 2, 'the retry budget is the one every other failure spends');
  assert.equal(health.queue_depth, 0, 'the caller is settled instead of waiting on an endless retry');

  unreadable = false;
  await keepLoopAlive(() => logger.recordAsync('ui.measurable.event', { marker: 'after' }));
  assert.deepEqual(readRows(filePath).map((row) => row.event), ['ui.measurable.event']);
});

test('a partly persisted telemetry batch reports the count that reached the file', async (t) => {
  withVerboseLogs(t);
  const reports = [];
  const debugLog = {
    diagnosticMetadata() { return {}; },
    recordAsync(event) {
      if (event === 'ui.kept.event') return Promise.resolve({ event });
      return Promise.reject(sharingViolation());
    },
    record() { return {}; },
    health() { return { write_failures: 1, last_write_code: 'EBUSY' }; },
    reportWriteFailure(details) {
      reports.push(details);
      return { write_failures: 1, last_write_code: 'EBUSY' };
    },
  };
  const app = express();
  app.use(express.json());
  app.use('/api/chat/unread-state', createChatUnreadRouter({
    store: { sync() { return { schema_version: 2, revision: 0, scopes: [] }; } },
    debugLog,
  }));
  const server = http.createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const response = await fetch(`${origin}/api/chat/unread-state/telemetry`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ events: [{ event: 'kept.event' }, { event: 'lost.event' }] }),
  });

  assert.equal(response.status, 503, 'one unconfirmed record makes the batch not persisted');
  const body = await response.json();
  assert.equal(body.persisted, false);
  assert.equal(body.accepted_count, 2);
  assert.equal(body.persisted_count, 1, 'the response reports only the records that are on disk');
  assert.equal(reports.length, 1);
  assert.equal(reports[0].persisted_count, 1);
});

test('the telemetry endpoint answers 200 only when both records are on disk, once each', async (t) => {
  withVerboseLogs(t);
  const directory = scratchDirectory(t);
  const filePath = path.join(directory, 'telemetry.jsonl');
  const errors = quietErrors();
  const realAppendFile = fs.appendFile;
  const attempts = [];
  fs.appendFile = function patched(target, payload, encoding, callback) {
    const full = payloadOf(payload);
    if (String(target).endsWith('telemetry.jsonl')) {
      attempts.push(full.length);
      if (attempts.length === 1) {
        // Cut the batch inside the first record, then report a sharing violation.
        fs.appendFileSync(target, full.subarray(0, Math.floor(full.length / 3)));
        setImmediate(() => callback(sharingViolation()));
        return undefined;
      }
    }
    return realAppendFile.call(fs, target, payload, encoding, callback);
  };
  t.after(() => { fs.appendFile = realAppendFile; errors.restore(); });

  const logger = debugLogging.createWorkbenchDebugLogger('workbench-ui-telemetry', {
    filePath, batchSize: 8, retryDelayMs: 1, maximumWriteRetries: 4,
  });
  const app = express();
  app.use(express.json());
  app.use('/api/chat/unread-state', createChatUnreadRouter({
    store: { sync() { return { schema_version: 2, revision: 0, scopes: [] }; } },
    debugLog: logger,
  }));
  const server = http.createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const response = await fetch(`${origin}/api/chat/unread-state/telemetry`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ events: [{ event: 'chat.poll.tick' }, { event: 'chat.poll.tick' }] }),
  });

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.persisted, true);
  assert.equal(body.persisted_count, 2);
  const rows = readRows(filePath);
  assert.equal(rows.length, 2, 'two accepted events mean two lines, not three or a torn one');
  assert.equal(new Set(rows.map((row) => row.event_id)).size, 2);
  assert.equal(attempts.length, 2);
});

// A rollback can itself fail - the same lock that broke the append holds the
// truncate. The file then still ends inside a record. The next batch used to be
// appended after those bytes and answered 200 while the file held one unreadable
// line; the tail is now repaired (or the write fails) before anything is appended.
test('a tail that could not be rolled back is repaired before the next write is confirmed', async (t) => {
  const directory = scratchDirectory(t);
  const filePath = path.join(directory, 'telemetry.jsonl');
  const errors = quietErrors();
  const realAppendFile = fs.appendFile;
  const realTruncateSync = fs.truncateSync;
  let attempts = 0;
  let repairBlocked = true;
  fs.appendFile = function patched(target, payload, encoding, callback) {
    attempts += 1;
    if (attempts === 1) {
      const full = payloadOf(payload);
      fs.appendFileSync(target, full.subarray(0, Math.floor(full.length / 3)));
      setImmediate(() => callback(sharingViolation()));
      return undefined;
    }
    return realAppendFile.call(fs, target, payload, encoding, callback);
  };
  fs.truncateSync = function patchedTruncate(target, length) {
    if (repairBlocked && String(target) === String(filePath)) throw sharingViolation();
    return realTruncateSync.call(fs, target, length);
  };
  t.after(() => {
    fs.appendFile = realAppendFile;
    fs.truncateSync = realTruncateSync;
    errors.restore();
  });

  const logger = debugLogging.createWorkbenchDebugLogger('telemetry-torn-tail-test', {
    filePath, batchSize: 8, retryDelayMs: 1, maximumWriteRetries: 0,
  });
  await keepLoopAlive(() => assert.rejects(() => logger.recordAsync('ui.abandoned.event', { marker: 'abandoned' })));
  assert.equal(logger.health().partial_records_left, 1,
    'a tail that could not be rolled back is tracked, not reported as clean');
  assert.throws(() => readRows(filePath),
    'the file really does end inside a record before the repair');

  repairBlocked = false;
  await keepLoopAlive(() => logger.recordAsync('ui.next.event', { marker: 'next' }));

  assert.deepEqual(readRows(filePath).map((row) => row.event), ['ui.next.event'],
    'the unreadable tail is removed instead of being merged into the next record');
  const health = logger.health();
  assert.equal(health.torn_tails_repaired, 1);
  assert.equal(health.pending_bytes, 0);
  assert.equal(health.write_failures, 1);
  assert.ok(errors.messages.some((message) => message.includes('unreadable log tail removed')));
});

// A critical record is produced by a crash handler, and the process is gone right
// after it. With an asynchronous append holding the file the record used to be
// queued in memory only, so the crash left nothing behind. It now also leaves
// through an outlet that does not need the event loop, the lock or the rotation.
test('a crash during an asynchronous append still emits the structured critical record', async (t) => {
  const directory = scratchDirectory(t);
  const filePath = path.join(directory, 'telemetry.jsonl');
  const scriptPath = path.join(directory, 'crash_emergency.cjs');
  const loggerPath = fileURLToPath(new URL('../debug_log.cjs', import.meta.url));
  fs.writeFileSync(scriptPath, [
    "const fs = require('node:fs');",
    "const { createWorkbenchDebugLogger } = require(process.argv[3]);",
    "const filePath = process.argv[2];",
    '// An append that never calls back: the writer owns the file when the process dies.',
    'fs.appendFile = function held() { return undefined; };',
    "const logger = createWorkbenchDebugLogger('crash-emergency-outlet-test', { filePath, batchSize: 8 });",
    "logger.recordAsync('ui.inflight.event', { marker: 'inflight' }).catch(() => {});",
    'setTimeout(() => {',
    "  const confirmed = logger.record('process.uncaught_exception', {",
    "    exception_type: 'Error', error: 'boom',",
    "  }, { severity: 'critical' });",
    "  process.exit(confirmed ? 0 : 1);",
    '}, 40);',
    '',
  ].join('\n'), 'utf8');

  const child = spawnSync(process.execPath, [scriptPath, filePath, loggerPath], {
    encoding: 'utf8', timeout: 20000,
  });
  assert.notEqual(child.status, 0, 'the child dies the way a crash exits');

  const emergencyLine = child.stderr.split('\n')
    .find((line) => line.includes('emergency record'));
  assert.ok(emergencyLine, `the record survives the crash on stderr, got: ${child.stderr}`);
  const payload = JSON.parse(emergencyLine.slice(emergencyLine.indexOf('{')));
  assert.equal(payload.event, 'process.uncaught_exception');
  assert.equal(payload.severity, 'critical');
  assert.equal(payload.emergency, true);
  assert.equal(payload.emergency_outlet, 'stderr');
  assert.equal(payload.details.error, 'boom');
});

test('a failed telemetry write reports the writer state instead of writing into the failing file', async (t) => {
  withVerboseLogs(t);
  const durable = [];
  const reports = [];
  const debugLog = {
    diagnosticMetadata() { return {}; },
    async recordAsync() { throw sharingViolation(); },
    record(event, details, options) { durable.push({ event, details, options }); return {}; },
    health() { return { write_failures: 4, last_write_code: 'EBUSY' }; },
    reportWriteFailure(details) {
      reports.push(details);
      return { write_failures: 4, last_write_code: 'EBUSY', last_write_error: 'EBUSY: resource busy' };
    },
  };
  const app = express();
  app.use(express.json());
  app.use('/api/chat/unread-state', createChatUnreadRouter({
    store: { sync() { return { schema_version: 2, revision: 0, scopes: [] }; } },
    debugLog,
  }));
  const server = http.createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const response = await fetch(`${origin}/api/chat/unread-state/telemetry`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ events: [{ event: 'chat.poll.tick' }] }),
  });

  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.persisted, false);
  assert.equal(body.error_code, 'ui_telemetry_persist_failed');
  assert.equal(body.writer.last_write_code, 'EBUSY');
  assert.equal(reports.length, 1, 'the failure summary goes to the writer outlet');
  assert.equal(reports[0].accepted_count, 1);
  assert.deepEqual(durable, [], 'no durable record is attempted in the file that just failed');
});
