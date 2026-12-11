import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import {
  CHAT_UNREAD_SCHEMA_VERSION,
  createUnreadScopeToken,
  unreadSummary,
} from '../shared/chat_unread_contract.js';
import {
  ChatUnreadStore,
  ChatUnreadStoreError,
  createChatUnreadRouter,
} from './chat_unread_store.js';

const scope = createUnreadScopeToken({
  connectionId: 'hashi1',
  agentId: 'zhaojun',
  sessionId: 'session-a',
  contextGeneration: 1,
});
function ledger({ received = 1, read = 0, baseline = 0, baselineId = 'baseline-a', fingerprint = '0123456789abcdef' } = {}) {
  return {
    version: CHAT_UNREAD_SCHEMA_VERSION,
    initialized: true,
    baselineId,
    entries: {
      'answer-a': {
        channel: 'answer',
        receivedRevision: received,
        readRevision: read,
        baselineRevision: baseline,
        fingerprint,
        fingerprints: {},
      },
    },
    gaps: {},
  };
}
function request(candidate, knownRevision = 0) {
  return {
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: [{ scope_token: scope, known_revision: knownRevision, ...(candidate ? { ledger: candidate } : {}) }],
  };
}
function endpointBoundScope(endpointFingerprint) {
  return JSON.stringify([
    'workbench-chat-unread-scope/v2',
    '',
    'hashi1',
    endpointFingerprint,
    'zhaojun',
    'session-a',
    1,
  ]);
}
function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workbench-unread-store-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, store: new ChatUnreadStore({ stateDir: root, ...options }) };
}

function writeStateFile(pathname, payload) {
  fs.mkdirSync(path.dirname(pathname), { recursive: true });
  fs.writeFileSync(pathname, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

test('service persists monotonic received/read watermarks and publishes one invalidation per commit', (t) => {
  const changes = [];
  const { root, store } = fixture(t, { now: () => '2026-09-13T00:00:00.000Z', onChange: (event) => changes.push(event) });
  const first = store.sync(request(ledger()));
  assert.equal(first.committed, true);
  assert.equal(unreadSummary(first.scopes[0].ledger).count, 1);
  assert.equal(first.revision, 1);

  const restarted = new ChatUnreadStore({ stateDir: root, now: () => '2026-09-13T00:00:01.000Z' });
  const restored = restarted.sync(request(null, 0));
  assert.equal(restored.scopes[0].revision, 1);
  assert.equal(unreadSummary(restored.scopes[0].ledger).count, 1);

  const read = store.sync(request(ledger({ read: 1 }), 1));
  assert.equal(read.revision, 2);
  assert.equal(unreadSummary(read.scopes[0].ledger).count, 0);

  const staleNewer = store.sync(request(ledger({ received: 2 }), 1));
  assert.equal(staleNewer.scopes[0].ledger.entries['answer-a'].receivedRevision, 2);
  assert.equal(staleNewer.scopes[0].ledger.entries['answer-a'].readRevision, 1);
  assert.equal(unreadSummary(staleNewer.scopes[0].ledger).count, 1);
  assert.deepEqual(changes, [
    { revision: 1, changed_scope_count: 1 },
    { revision: 2, changed_scope_count: 1 },
    { revision: 3, changed_scope_count: 1 },
  ]);
  const scopeFiles = fs.readdirSync(store.scopeDir).map((name) => path.join(store.scopeDir, name));
  assert.equal(scopeFiles.length, 1);
  assert.doesNotMatch(fs.readFileSync(scopeFiles[0], 'utf8'), /token|message body|https?:\/\//iu);
  if (process.platform !== 'win32') assert.equal(fs.statSync(scopeFiles[0]).mode & 0o777, 0o600);
});

test('pull-only sync never deep-clones the full durable state', () => {
  const source = fs.readFileSync(new URL('./chat_unread_store.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /structuredClone\(current\)/u);
  assert.match(source, /let state = current/u);
  assert.match(source, /scopes: \{ \.\.\.current\.scopes \}/u);
});

test('failed publication never advances memory and a retry commits exactly once', (t) => {
  let failNext = true;
  let writes = 0;
  const { root, store } = fixture(t, {
    writeScope(pathname, payload) {
      writes += 1;
      if (failNext) {
        failNext = false;
        throw Object.assign(new Error('synthetic disk failure'), { code: 'ENOSPC' });
      }
      writeStateFile(pathname, payload);
    },
  });

  assert.throws(() => store.sync(request(ledger())), /synthetic disk failure/u);
  assert.equal(store.state, null);

  const retried = store.sync(request(ledger()));
  assert.equal(retried.committed, true);
  assert.equal(retried.revision, 1);
  assert.equal(writes, 2);

  const duplicate = store.sync(request(ledger(), 1));
  assert.equal(duplicate.committed, true);
  assert.equal(duplicate.revision, 1);
  assert.equal(writes, 2, 'an acknowledged duplicate performs no second write');

  const restarted = new ChatUnreadStore({ stateDir: root });
  const restored = restarted.sync(request(null, 0));
  assert.equal(restored.revision, 1);
  assert.equal(unreadSummary(restored.scopes[0].ledger).count, 1);
});

test('a group commit persists every scope or none, and a retry commits them together', (t) => {
  const secondScope = createUnreadScopeToken({
    connectionId: 'hashi1',
    agentId: 'arale',
    sessionId: 'session-b',
    contextGeneration: 1,
  });
  let writes = 0;
  const { root, store } = fixture(t, {
    writeScope(pathname, payload) {
      writes += 1;
      if (writes === 2) throw Object.assign(new Error('synthetic second-scope failure'), { code: 'ENOSPC' });
      writeStateFile(pathname, payload);
    },
  });
  const batch = {
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: [
      { scope_token: scope, known_revision: 0, ledger: ledger({ received: 4, read: 3 }) },
      { scope_token: secondScope, known_revision: 0, ledger: ledger({ fingerprint: 'fedcba9876543210' }) },
    ],
  };

  assert.throws(() => store.sync(batch), /synthetic second-scope failure/u);
  assert.equal(store.state, null);
  const untouched = new ChatUnreadStore({ stateDir: root }).sync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: [
      { scope_token: scope, known_revision: 0 },
      { scope_token: secondScope, known_revision: 0 },
    ],
  });
  assert.equal(untouched.revision, 0, 'the first member of the group was never published');
  assert.deepEqual(untouched.scopes, [], 'no scope record survived the failed group commit');

  const recovered = store.sync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: [
      {
        scope_token: scope,
        known_revision: 0,
        ledger: ledger({ received: 2, read: 1 }),
      },
      {
        scope_token: secondScope,
        known_revision: 0,
        ledger: ledger({ received: 2, read: 1, fingerprint: 'fedcba9876543210' }),
      },
    ],
  });
  assert.equal(recovered.committed, true);
  assert.equal(recovered.revision, 2);
  assert.equal(writes, 4, 'the retry stages both members of the group again');
  assert.deepEqual(recovered.scopes.map((item) => item.scope_token), [scope, secondScope]);
  assert.equal(recovered.scopes[0].ledger.entries['answer-a'].receivedRevision, 2,
    'the abandoned attempt left no watermark behind');
  assert.equal(recovered.scopes[0].ledger.entries['answer-a'].readRevision, 1);

  const sameProcess = store.sync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: [
      { scope_token: scope, known_revision: 0 },
      { scope_token: secondScope, known_revision: 0 },
    ],
  });
  assert.equal(sameProcess.revision, 2);
  assert.deepEqual(sameProcess.scopes.map((item) => item.scope_token), [scope, secondScope]);
  assert.equal(sameProcess.scopes[0].ledger.entries['answer-a'].receivedRevision, 2);
  assert.equal(sameProcess.scopes[0].ledger.entries['answer-a'].readRevision, 1);

  const restarted = new ChatUnreadStore({ stateDir: root }).sync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: [
      { scope_token: scope, known_revision: 0 },
      { scope_token: secondScope, known_revision: 0 },
    ],
  });
  assert.equal(restarted.revision, 2);
  assert.deepEqual(restarted.scopes.map((item) => unreadSummary(item.ledger).count), [1, 1]);
});

test('a publication failure puts back the records it already renamed', (t) => {
  const secondScope = createUnreadScopeToken({
    connectionId: 'hashi1',
    agentId: 'arale',
    sessionId: 'session-b',
    contextGeneration: 1,
  });
  let failing = false;
  let renames = 0;
  const { root, store } = fixture(t, {
    renameFile(from, to) {
      if (failing) {
        renames += 1;
        if (renames === 2) throw Object.assign(new Error('synthetic publish failure'), { code: 'EPERM' });
      }
      fs.renameSync(from, to);
    },
  });
  const group = (read) => ({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: [
      { scope_token: scope, known_revision: 0, ledger: ledger({ received: 2, read }) },
      { scope_token: secondScope, known_revision: 0, ledger: ledger({ received: 2, read, fingerprint: 'fedcba9876543210' }) },
    ],
  });
  const seeded = store.sync(group(0));
  assert.equal(seeded.revision, 2);

  failing = true;
  renames = 0;
  assert.throws(() => store.sync(group(2)), /synthetic publish failure/u);
  assert.equal(store.state, null);

  const restarted = new ChatUnreadStore({ stateDir: root }).sync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: [
      { scope_token: scope, known_revision: 0 },
      { scope_token: secondScope, known_revision: 0 },
    ],
  });
  assert.equal(restarted.revision, 2, 'the restored record keeps the revision it was published with');
  assert.deepEqual(restarted.scopes.map((item) => unreadSummary(item.ledger).count), [1, 1],
    'both members keep their unread: the first one was put back');
});

test('a write path that is down stops a group before any record is replaced', (t) => {
  const secondScope = createUnreadScopeToken({
    connectionId: 'hashi1',
    agentId: 'arale',
    sessionId: 'session-b',
    contextGeneration: 1,
  });
  let failing = false;
  const { root, store } = fixture(t, {
    writeScopeFile(pathname, text) {
      // The copy of the record that is about to be replaced travels this path
      // too, so a write path that is down refuses the group before the first
      // record changes hands instead of halfway through replacing them.
      if (failing) throw Object.assign(new Error('synthetic write failure'), { code: 'EIO' });
      fs.writeFileSync(pathname, text, 'utf8');
    },
  });
  const group = (read) => ({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: [
      { scope_token: scope, known_revision: 0, ledger: ledger({ received: 1, read }) },
      { scope_token: secondScope, known_revision: 0, ledger: ledger({ received: 1, read, fingerprint: 'fedcba9876543210' }) },
    ],
  });
  store.sync(group(0));

  failing = true;
  let failure;
  try { store.sync(group(1)); } catch (error) { failure = error; }
  assert.match(failure?.message || '', /synthetic write failure/u);
  assert.equal(failure?.durableScopes, undefined, 'nothing is claimed durable');
  assert.equal(failure?.unverifiedScopes, undefined, 'nothing is left in doubt');

  const restarted = new ChatUnreadStore({ stateDir: root }).sync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: [
      { scope_token: scope, known_revision: 0 },
      { scope_token: secondScope, known_revision: 0 },
    ],
  });
  assert.deepEqual(restarted.scopes.map((item) => unreadSummary(item.ledger).count), [1, 1],
    'both records still carry the unread they had before the failed group');
});

test('a 129-scope group stays entirely unread when publication and rollback fail', (t) => {
  const tokens = Array.from({ length: 129 }, (_, index) => createUnreadScopeToken({
    connectionId: 'hashi1',
    agentId: 'arale',
    sessionId: 'rollback-failure-' + index,
    contextGeneration: 1,
  }));
  const batches = [tokens.slice(0, 128), tokens.slice(128)];
  let failing = false;
  let renames = 0;
  let publishedFile;
  const changes = [];
  const options = {
    renameFile(from, to) {
      if (failing) {
        renames += 1;
        if (renames === 1) publishedFile = to;
        if (renames > 1) throw Object.assign(new Error('synthetic rename failure'), { code: 'EBUSY' });
      }
      fs.renameSync(from, to);
    },
    onChange(event) { changes.push(event); },
  };
  const { root, store } = fixture(t, options);
  const group = (batch, read) => ({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: batch.map((token) => ({
      scope_token: token,
      known_revision: 0,
      ...(read === undefined ? {} : { ledger: ledger({ read }) }),
    })),
  });
  const readBack = (reader) => batches.flatMap((batch) => reader.sync(group(batch)).scopes);
  const counts = (rows) => rows.map((row) => unreadSummary(row.ledger).count);
  const prepare = (writer) => {
    const id = writer.beginCommit().logical_commit.id;
    for (const batch of batches) writer.stageCommit(id, group(batch, 1));
    return id;
  };

  for (const batch of batches) store.sync(group(batch, 0));
  const baseline = readBack(store);
  assert.deepEqual(counts(baseline), new Array(129).fill(1));
  const id = prepare(store);

  failing = true;
  let failure;
  try { store.publishCommit(id); } catch (error) { failure = error; }
  assert.ok(failure);
  assert.equal(JSON.parse(fs.readFileSync(publishedFile, 'utf8')).record.ledger.entries['answer-a'].readRevision, 1,
    'one replacement really reached disk and could not be rolled back');
  assert.deepEqual(readBack(store), baseline, 'every scope keeps its prior unread and revision');
  const reopened = new ChatUnreadStore({ stateDir: root, ...options });
  assert.deepEqual(readBack(reopened), baseline, 'reopening exposes the same saved state while the lock remains');
  assert.equal(failure.durableScopes, undefined);
  assert.equal(failure.unverifiedScopes, undefined);
  assert.equal(changes.length, 2, 'the failed commit never publishes an invalidation');

  assert.throws(() => reopened.publishCommit(prepare(reopened)), { status: 503 });
  assert.deepEqual(readBack(reopened), baseline, 'a new write cannot overwrite an unfinished rollback');

  failing = false;
  assert.deepEqual(counts(reopened.publishCommit(prepare(reopened)).scopes), new Array(129).fill(0));
  assert.deepEqual(counts(readBack(new ChatUnreadStore({ stateDir: root }))), new Array(129).fill(0));
  assert.deepEqual(changes.at(-1), { revision: 258, changed_scope_count: 129 });
});

test('a restore that really landed is not reported as durable', (t) => {
  const secondScope = createUnreadScopeToken({
    connectionId: 'hashi1',
    agentId: 'arale',
    sessionId: 'session-b',
    contextGeneration: 1,
  });
  let failing = false;
  let renames = 0;
  let rollbackReportsFailure = false;
  const { root, store } = fixture(t, {
    renameFile(from, to) {
      if (failing) {
        renames += 1;
        if (renames === 2) throw Object.assign(new Error('synthetic publish failure'), { code: 'EPERM' });
        if (renames === 3) {
          // The rollback lands, and only then reports a failure. The error
          // message is wrong; the file is right.
          fs.renameSync(from, to);
          if (rollbackReportsFailure) {
            throw Object.assign(new Error('synthetic rollback report'), { code: 'EPERM' });
          }
          return;
        }
      }
      fs.renameSync(from, to);
    },
  });
  const group = (read) => ({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: [
      { scope_token: scope, known_revision: 0, ledger: ledger({ received: 2, read }) },
      { scope_token: secondScope, known_revision: 0, ledger: ledger({ received: 2, read, fingerprint: 'fedcba9876543210' }) },
    ],
  });
  store.sync(group(0));

  failing = true;
  renames = 0;
  rollbackReportsFailure = true;
  let failure;
  try { store.sync(group(2)); } catch (error) { failure = error; }
  assert.match(failure?.message || '', /synthetic publish failure/u);
  assert.equal(failure?.durableScopes, undefined,
    'a record that was put back is not reported as durable');

  const restarted = new ChatUnreadStore({ stateDir: root }).sync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: [
      { scope_token: scope, known_revision: 0 },
      { scope_token: secondScope, known_revision: 0 },
    ],
  });
  assert.deepEqual(restarted.scopes.map((item) => unreadSummary(item.ledger).count), [1, 1],
    'both records still carry the unread the rollback put back');
});

test('a failed read during rollback still exposes the saved state', (t) => {
  const secondScope = createUnreadScopeToken({
    connectionId: 'hashi1',
    agentId: 'arale',
    sessionId: 'session-b',
    contextGeneration: 1,
  });
  let renames = 0;
  let publishedFile;
  const { root, store } = fixture(t, {
    renameFile(from, to) {
      renames += 1;
      if (renames === 3) publishedFile = to;
      if (renames === 4) throw Object.assign(new Error('synthetic publish failure'), { code: 'EPERM' });
      fs.renameSync(from, to);
    },
    readScopeFile(pathname) {
      if (renames >= 4 && pathname === publishedFile) {
        throw Object.assign(new Error('synthetic read failure'), { code: 'EIO' });
      }
      try { return fs.readFileSync(pathname, 'utf8'); }
      catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
    },
  });
  const group = (read) => ({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: [scope, secondScope].map((token) => ({
      scope_token: token,
      known_revision: 0,
      ...(read === undefined ? {} : { ledger: ledger({ read }) }),
    })),
  });
  const seeded = store.sync(group(0));
  assert.throws(() => store.sync(group(1)), /synthetic publish failure/u);
  assert.deepEqual(new ChatUnreadStore({ stateDir: root }).sync(group()).scopes, seeded.scopes);
});

test('a large group that cannot publish leaves every record as it was', (t) => {
  const tokens = Array.from({ length: 129 }, (_, index) => createUnreadScopeToken({
    connectionId: 'hashi1',
    agentId: 'arale',
    sessionId: `session-large-${index}`,
    contextGeneration: 1,
  }));
  let failing = false;
  let renames = 0;
  const { root, store } = fixture(t, {
    renameFile(from, to) {
      if (failing) {
        renames += 1;
        if (renames === 65) throw Object.assign(new Error('synthetic publish failure'), { code: 'EPERM' });
      }
      fs.renameSync(from, to);
    },
  });
  const staged = (batch) => batch.map((token, index) => ({
    scope_token: token,
    known_revision: 0,
    ledger: ledger({ received: 1, read: 1, fingerprint: index % 2 ? 'fedcba9876543210' : '0123456789abcdef' }),
  }));
  const open = store.handleSync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    logical_commit: { phase: 'begin' },
  });
  const id = open.logical_commit.id;
  for (let offset = 0; offset < tokens.length; offset += 128) {
    store.handleSync({
      schema_version: CHAT_UNREAD_SCHEMA_VERSION,
      logical_commit: { phase: 'stage', id },
      scopes: staged(tokens.slice(offset, offset + 128)),
    });
  }

  failing = true;
  renames = 0;
  let failure;
  try {
    store.handleSync({
      schema_version: CHAT_UNREAD_SCHEMA_VERSION,
      logical_commit: { phase: 'publish', id },
    });
  } catch (error) { failure = error; }
  assert.match(failure?.message || '', /synthetic publish failure/u);
  assert.equal(failure?.durableScopes, undefined,
    'a group whose rollback landed claims nothing as durable');

  // A group that fails is a group that never happened: reading the records back
  // from disk, in the same request sizes the roster uses, shows no watermark.
  const fresh = new ChatUnreadStore({ stateDir: root });
  // A non-zero baseline makes the service answer for a record it does not hold,
  // so "no record" is visible instead of silent.
  const readBack = (batch) => fresh.sync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: batch.map((token) => ({ scope_token: token, known_revision: 1 })),
  }).scopes;
  const records = [...readBack(tokens.slice(0, 128)), ...readBack(tokens.slice(128))];
  assert.deepEqual(records.map((item) => item.revision), new Array(129).fill(0),
    'not one member of the failed group kept a new revision');
  assert.deepEqual(records.map((item) => item.ledger), new Array(129).fill(null),
    'not one member of the failed group kept a ledger');
});

test('a scope update does not rewrite a large legacy snapshot and survives restart', (t) => {
  const { root, store } = fixture(t, { now: () => '2026-09-13T00:00:00.000Z' });
  const original = {
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    revision: 1,
    scopes: {
      [scope]: {
        revision: 1,
        updated_at: '2026-09-12T23:59:00.000Z',
        ledger: ledger(),
      },
    },
  };
  writeStateFile(store.filePath, original);
  const before = fs.readFileSync(store.filePath);

  const committed = store.sync(request(ledger({ read: 1 }), 1));

  assert.equal(unreadSummary(committed.scopes[0].ledger).count, 0);
  assert.deepEqual(fs.readFileSync(store.filePath), before);
  assert.equal(fs.readdirSync(store.scopeDir).filter((name) => name.endsWith('.json')).length, 1);

  const restarted = new ChatUnreadStore({ stateDir: root });
  const restored = restarted.sync(request(null, 0));
  assert.equal(restored.revision, 2);
  assert.equal(unreadSummary(restored.scopes[0].ledger).count, 0);
});

test('service merges endpoint aliases for one instance into its canonical unread scope', (t) => {
  const { store } = fixture(t, { now: () => '2026-09-28T06:00:00.000Z' });
  fs.mkdirSync(path.dirname(store.filePath), { recursive: true });
  fs.writeFileSync(store.filePath, `${JSON.stringify({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    revision: 2,
    scopes: {
      [endpointBoundScope('1111111111111111')]: {
        revision: 1,
        updated_at: '2026-09-28T04:00:00.000Z',
        ledger: ledger({ received: 2, read: 2 }),
      },
      [endpointBoundScope('2222222222222222')]: {
        revision: 2,
        updated_at: '2026-09-28T05:00:00.000Z',
        ledger: ledger({ received: 3, read: 0 }),
      },
    },
  }, null, 2)}\n`);

  const restored = store.sync(request(null, 0));
  assert.equal(restored.scopes.length, 1);
  assert.equal(restored.scopes[0].scope_token, scope);
  assert.equal(restored.scopes[0].ledger.entries['answer-a'].receivedRevision, 3);
  assert.equal(restored.scopes[0].ledger.entries['answer-a'].readRevision, 3);
  assert.equal(unreadSummary(restored.scopes[0].ledger).count, 0);

  const saved = JSON.parse(fs.readFileSync(store.filePath, 'utf8'));
  assert.deepEqual(Object.keys(saved.scopes), [scope]);
  assert.ok(saved.revision > 2);
  assert.equal(fs.existsSync(`${store.filePath}.legacy-v2`), true);

  const legacyScope = endpointBoundScope('3333333333333333');
  assert.throws(() => store.sync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: [{ scope_token: legacyScope, known_revision: 0 }],
  }), (error) => error instanceof ChatUnreadStoreError && error.code === 'chat_unread_scope_invalid');
});

test('scope migration keeps a changed visible version unread across revision domains', (t) => {
  const { store } = fixture(t, { now: () => '2026-09-28T06:00:00.000Z' });
  fs.mkdirSync(path.dirname(store.filePath), { recursive: true });
  fs.writeFileSync(store.filePath, `${JSON.stringify({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    revision: 2,
    scopes: {
      [endpointBoundScope('1111111111111111')]: {
        revision: 1,
        updated_at: '2026-09-28T04:00:00.000Z',
        ledger: ledger({
          received: 500,
          read: 500,
          fingerprint: '0123456789abcdef',
        }),
      },
      [endpointBoundScope('2222222222222222')]: {
        revision: 2,
        updated_at: '2026-09-28T05:00:00.000Z',
        ledger: ledger({
          received: 2,
          read: 0,
          fingerprint: 'fedcba9876543210',
        }),
      },
    },
  }, null, 2)}\n`);

  const restored = store.sync(request(null, 0));
  const migrated = restored.scopes[0].ledger;
  assert.equal(migrated.entries['answer-a'].receivedRevision, 2);
  assert.equal(unreadSummary(migrated).count, 1);
  assert.deepEqual(migrated.entries['answer-a'].fingerprints.fedcba9876543210, {
    read: false,
    baseline: false,
  });
  assert.equal(migrated.gaps.version_order_unknown, true);

  const advanced = store.sync(request(ledger({
    received: 3,
    fingerprint: 'aaaaaaaaaaaaaaaa',
  }), restored.scopes[0].revision));
  assert.equal(advanced.scopes[0].ledger.entries['answer-a'].fingerprint, 'aaaaaaaaaaaaaaaa');
  assert.equal(unreadSummary(advanced.scopes[0].ledger).count, 1);
});

test('service rejects malformed scopes, ledgers and corrupt durable state without replacing it', (t) => {
  const { store } = fixture(t);
  assert.throws(() => store.sync({ schema_version: 1, scopes: [{ scope_token: 'origin-bound', ledger: ledger() }] }),
    (error) => error instanceof ChatUnreadStoreError && error.code === 'chat_unread_scope_invalid');
  assert.throws(() => store.sync(request({ version: 99 })),
    (error) => error instanceof ChatUnreadStoreError && error.code === 'chat_unread_ledger_invalid');
  fs.mkdirSync(path.dirname(store.filePath), { recursive: true });
  fs.writeFileSync(store.filePath, '{broken');
  assert.throws(() => store.load(),
    (error) => error instanceof ChatUnreadStoreError && error.code === 'chat_unread_state_unreadable');
  assert.equal(fs.readFileSync(store.filePath, 'utf8'), '{broken');
});

test('HTTP sync route returns only requested Workbench metadata and classified errors', async (t) => {
  const { store } = fixture(t);
  const app = express();
  app.use(express.json());
  app.use('/api/chat/unread-state', createChatUnreadRouter({ store }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const response = await fetch(`${base}/api/chat/unread-state/sync`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request(ledger())),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(unreadSummary((await response.json()).scopes[0].ledger).count, 1);

  const rejected = await fetch(`${base}/api/chat/unread-state/sync`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ schema_version: 9, scopes: [] }),
  });
  assert.equal(rejected.status, 400);
  assert.equal((await rejected.json()).error_code, 'chat_unread_request_invalid');
});

test('HTTP sync route reports the records a broken group commit left durable', async (t) => {
  const app = express();
  app.use(express.json());
  app.use('/api/chat/unread-state', createChatUnreadRouter({
    store: {
      sync() {
        const error = new ChatUnreadStoreError(
          'chat_unread_commit_partial', 'Workbench unread state changed only in part.', 503,
        );
        error.durableScopes = [{ scope_token: scope, revision: 7, ledger: ledger({ read: 1 }) }];
        throw error;
      },
    },
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/api/chat/unread-state/sync`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request(ledger({ read: 1 }))) },
  );
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error_code, 'chat_unread_commit_partial');
  assert.deepEqual(body.durable_scopes.map((row) => row.scope_token), [scope]);
  assert.equal(unreadSummary(body.durable_scopes[0].ledger).count, 0, 'the durable record is reported as read');
});

test('HTTP sync route names the records whose fate the service could not establish', async (t) => {
  const app = express();
  app.use(express.json());
  app.use('/api/chat/unread-state', createChatUnreadRouter({
    store: {
      sync() {
        const error = new ChatUnreadStoreError(
          'chat_unread_commit_partial', 'Workbench unread state changed only in part.', 503,
        );
        error.durableScopes = [];
        error.unverifiedScopes = [scope];
        throw error;
      },
    },
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/api/chat/unread-state/sync`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request(ledger({ read: 1 }))) },
  );
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.deepEqual(body.unverified_scopes, [scope],
    'the page is told which records it must not present as unchanged');
  assert.deepEqual(body.durable_scopes, [], 'nothing is claimed as durable');
});

test('HTTP sync route does not expose unexpected local error details', async (t) => {
  const app = express();
  app.use(express.json());
  app.use('/api/chat/unread-state', createChatUnreadRouter({
    store: {
      sync() {
        throw new Error('EACCES: private path C:\\Users\\owner\\unread-state.json');
      },
    },
  }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/api/chat/unread-state/sync`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ schema_version: 1, scopes: [] }),
    },
  );

  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), {
    ok: false,
    error_code: 'chat_unread_sync_failed',
    error: 'Workbench unread sync failed.',
  });
});

function scopeList(count, prefix = 'agent') {
  return Array.from({ length: count }, (unused, index) => createUnreadScopeToken({
    connectionId: 'hashi1',
    agentId: 'zhaojun',
    sessionId: `${prefix}-${index}`,
    contextGeneration: 1,
  }));
}

function readAll(stateDir, tokens) {
  const store = new ChatUnreadStore({ stateDir });
  const rows = [];
  for (let offset = 0; offset < tokens.length; offset += 128) {
    rows.push(...store.sync({
      schema_version: CHAT_UNREAD_SCHEMA_VERSION,
      scopes: tokens.slice(offset, offset + 128).map((token) => ({ scope_token: token, known_revision: 0 })),
    }).scopes);
  }
  return rows;
}

function stageRequest(tokens) {
  return {
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: tokens.map((token) => ({ scope_token: token, known_revision: 0, ledger: ledger({ received: 3, read: 2 }) })),
  };
}

test('a logical commit writes nothing until it is published and then commits every scope', (t) => {
  const { root, store } = fixture(t);
  const tokens = scopeList(200);
  const { logical_commit: { id } } = store.beginCommit();
  for (let offset = 0; offset < tokens.length; offset += 128) {
    store.stageCommit(id, stageRequest(tokens.slice(offset, offset + 128)));
  }
  const before = new ChatUnreadStore({ stateDir: root }).sync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: tokens.slice(0, 5).map((token) => ({ scope_token: token, known_revision: 0 })),
  });
  assert.deepEqual(before.scopes, [], 'staging alone writes nothing to disk');

  const published = store.publishCommit(id);
  assert.equal(published.committed, true);
  assert.equal(published.scopes.length, 200);

  const after = readAll(root, tokens);
  assert.equal(after.length, 200, 'every scope of the commit is durable');
  for (const row of after) assert.equal(unreadSummary(row.ledger).count, 1);
});

test('a logical commit is refused whole when another writer changed one of its scopes', (t) => {
  const { root, store } = fixture(t);
  const tokens = scopeList(3);
  const { logical_commit: { id } } = store.beginCommit();
  store.stageCommit(id, stageRequest(tokens));
  // A different client clears the first scope while the commit is staged.
  store.sync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: [{ scope_token: tokens[0], known_revision: 0, ledger: ledger({ received: 3, read: 3 }) }],
  });

  assert.throws(() => store.publishCommit(id), (error) => error instanceof ChatUnreadStoreError
    && error.code === 'chat_unread_commit_conflict' && error.status === 409);

  const after = new ChatUnreadStore({ stateDir: root }).sync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: tokens.map((token) => ({ scope_token: token, known_revision: 0 })),
  });
  assert.deepEqual(after.scopes.map((row) => row.scope_token), [tokens[0]],
    'only the other writer\'s change is on disk; the refused commit wrote nothing');
  assert.equal(unreadSummary(after.scopes[0].ledger).count, 0);
});

test('an abandoned commit leaves no trace and cannot be published afterwards', (t) => {
  const { root, store } = fixture(t);
  const tokens = scopeList(2);
  const { logical_commit: { id } } = store.beginCommit();
  store.stageCommit(id, stageRequest(tokens));
  assert.deepEqual(store.abortCommit(id), {
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    committed: false,
    aborted: true,
  });
  assert.throws(() => store.publishCommit(id), (error) => error instanceof ChatUnreadStoreError
    && error.code === 'chat_unread_commit_unknown');
  const after = new ChatUnreadStore({ stateDir: root }).sync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: tokens.map((token) => ({ scope_token: token, known_revision: 0 })),
  });
  assert.deepEqual(after.scopes, []);
});

test('HTTP sync route runs a commit through begin, stage and publish', async (t) => {
  const { root, store } = fixture(t);
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/chat/unread-state', createChatUnreadRouter({ store }));
  const listener = await new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
  t.after(() => new Promise((resolve) => listener.close(resolve)));
  const base = `http://127.0.0.1:${listener.address().port}/api/chat/unread-state/sync`;
  const post = async (body) => {
    const response = await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };

  const tokens = scopeList(130);
  const begin = await post({ schema_version: CHAT_UNREAD_SCHEMA_VERSION, logical_commit: { phase: 'begin' } });
  assert.equal(begin.status, 200);
  const id = begin.body.logical_commit.id;
  for (let offset = 0; offset < tokens.length; offset += 128) {
    const staged = await post({
      schema_version: CHAT_UNREAD_SCHEMA_VERSION,
      logical_commit: { phase: 'stage', id },
      ...stageRequest(tokens.slice(offset, offset + 128)),
    });
    assert.equal(staged.status, 200);
    assert.equal(staged.body.staged, true);
  }
  const published = await post({ schema_version: CHAT_UNREAD_SCHEMA_VERSION, logical_commit: { phase: 'publish', id } });
  assert.equal(published.status, 200);
  assert.equal(published.body.committed, true);
  assert.equal(published.body.scopes.length, 130);

  assert.equal(readAll(root, tokens).length, 130);
});

test('a shard for one scope never retires the snapshot that still holds another', (t) => {
  const { root, store } = fixture(t, { now: () => '2026-09-13T00:00:00.000Z' });
  const otherScope = createUnreadScopeToken({
    connectionId: 'hashi1',
    agentId: 'zhaojun',
    sessionId: 'session-b',
    contextGeneration: 1,
  });
  writeStateFile(store.filePath, {
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    revision: 2,
    scopes: {
      [scope]: {
        revision: 1,
        updated_at: '2026-09-12T23:59:00.000Z',
        ledger: ledger(),
      },
      [otherScope]: {
        revision: 2,
        updated_at: '2026-09-12T23:59:30.000Z',
        ledger: ledger({ baselineId: 'baseline-b', fingerprint: 'fedcba9876543210' }),
      },
    },
  });

  // Only one of the two scopes is written again, so exactly one shard appears.
  store.sync(request(ledger({ read: 1 }), 1));
  assert.equal(fs.readdirSync(store.scopeDir).filter((name) => name.endsWith('.json')).length, 1);
  assert.equal(fs.existsSync(store.filePath), true,
    'the snapshot still owns a scope that has no shard');

  const restarted = new ChatUnreadStore({ stateDir: root });
  const restored = restarted.sync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: [
      // known_revision 0 makes the store return the whole record; a matching
      // revision is answered with "unchanged" and no ledger (see sync()).
      { scope_token: scope, known_revision: 0 },
      { scope_token: otherScope, known_revision: 0 },
    ],
  });
  assert.equal(fs.existsSync(store.filePath), true,
    'the snapshot survives while a scope still has no shard of its own');
  const byBaseline = new Map(restored.scopes.map((entry) => [entry.ledger.baselineId, unreadSummary(entry.ledger).count]));
  assert.equal(byBaseline.get('baseline-a'), 0, 'the rewritten scope is read from its shard');
  assert.equal(byBaseline.get('baseline-b'), 1,
    'the scope that was never written again survives the restart with its unread count');

  // Writing the second scope too completes the migration.
  restarted.sync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: [{
      scope_token: otherScope,
      known_revision: 2,
      ledger: ledger({ received: 2, read: 0, baselineId: 'baseline-b', fingerprint: 'fedcba9876543210' }),
    }],
  });

  const third = new ChatUnreadStore({ stateDir: root });
  third.sync(request(null, 0));
  assert.equal(fs.existsSync(store.filePath), false,
    'the snapshot is retired only once every scope it held has a shard at the same or a later revision');
  assert.equal(fs.existsSync(`${store.filePath}.legacy-v2`), true, 'one archived copy is kept');
});

test('an authoritative scope directory retires the legacy snapshot instead of parsing it again', (t) => {
  const { root, store } = fixture(t, { now: () => '2026-09-13T00:00:00.000Z' });
  writeStateFile(store.filePath, {
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    revision: 1,
    scopes: {
      [scope]: {
        revision: 1,
        updated_at: '2026-09-12T23:59:00.000Z',
        ledger: ledger(),
      },
    },
  });
  store.sync(request(ledger({ read: 1 }), 1));
  assert.equal(fs.readdirSync(store.scopeDir).filter((name) => name.endsWith('.json')).length, 1);

  const restarted = new ChatUnreadStore({ stateDir: root });
  const restored = restarted.sync(request(null, 0));
  assert.equal(restored.revision, 2);
  assert.equal(unreadSummary(restored.scopes[0].ledger).count, 0,
    'the scope record stays authoritative');
  assert.equal(fs.existsSync(store.filePath), false,
    'once the scope directory is authoritative the pre-scope snapshot is retired');
  assert.equal(fs.existsSync(`${store.filePath}.legacy-v2`), true,
    'one archived copy of the pre-scope snapshot is kept');
});

// ---- Round 3: expired migration copies are reclaimed at load ----

test('expired migration copies are reclaimed, fresh ones are kept', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-reap-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  // A healthy live snapshot first: reaping only happens once the live state
  // loads and validates, so the fixture has to be readable state.
  const store = new ChatUnreadStore({ stateDir: root });
  store.sync(request(ledger(), 0));
  const live = store.load();
  const statePath = store.filePath;
  assert.ok(fs.existsSync(store.scopeDir), 'the store wrote its scope directory before the copies were seeded');

  const ancient = (Date.now() - 45 * 24 * 60 * 60 * 1000) / 1000;
  const fresh = Date.now() / 1000;

  const expiredArchive = `${statePath}.legacy-v2`;
  const expiredIdentity = `${statePath}.pre-instance-identity-20260928.json`;
  const freshArchive = `${statePath}.pre-instance-identity-fresh.json`;
  const invalidArchive = `${statePath}.pre-instance-identity-invalid.json`;
  const unrelated = path.join(root, 'workbench-diagnostics-keep.zip');
  for (const file of [expiredArchive, expiredIdentity, freshArchive]) writeStateFile(file, live);
  fs.writeFileSync(invalidArchive, '{ "scopes": ');
  fs.utimesSync(invalidArchive, ancient, ancient);
  fs.writeFileSync(unrelated, 'x');
  fs.utimesSync(expiredArchive, ancient, ancient);
  fs.utimesSync(expiredIdentity, ancient, ancient);
  fs.utimesSync(freshArchive, fresh, fresh);

  // Reaping happens only after the live state came back readable (round 3).
  new ChatUnreadStore({ stateDir: root }).load();

  assert.equal(fs.existsSync(expiredArchive), false, 'a .legacy-v2 past the retention window is reclaimed');
  assert.equal(fs.existsSync(expiredIdentity), false, 'an old .pre-instance-identity-* copy is reclaimed');
  assert.ok(fs.existsSync(freshArchive), 'a copy still inside the retention window is kept');
  assert.ok(fs.existsSync(invalidArchive), 'a copy that fails validation is kept');
  assert.ok(fs.existsSync(unrelated), 'files this store does not own are never touched');
  assert.ok(fs.existsSync(`${statePath}.d`), 'the live scope records are never touched');
});

test('a corrupt live state leaves the last readable migration copy in place', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-corrupt-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const statePath = path.join(root, 'chat-unread-state.json');
  fs.writeFileSync(statePath, '{"revision": 2, "scopes": ');  // truncated snapshot

  const archive = `${statePath}.legacy-v2`;
  fs.writeFileSync(archive, JSON.stringify({ revision: 2, scopes: {} }));
  const ancient = (Date.now() - 45 * 24 * 60 * 60 * 1000) / 1000;
  fs.utimesSync(archive, ancient, ancient);

  assert.throws(
    () => new ChatUnreadStore({ stateDir: root }).load(),
    (error) => error.code === 'chat_unread_state_unreadable',
    'a snapshot that cannot be parsed is reported, not repaired',
  );
  assert.ok(fs.existsSync(archive), 'the recovery copy survives a load that could not read the live state');
});

test('a shard that cannot be read keeps the migration copies', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-corrupt-shard-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  new ChatUnreadStore({ stateDir: root }).sync(request(ledger(), 0));
  const statePath = path.join(root, 'chat-unread-state.json');
  const scopeDir = `${statePath}.d`;
  const shards = fs.readdirSync(scopeDir).filter((name) => name.endsWith('.json'));
  assert.equal(shards.length, 1, 'the store wrote one shard before it was damaged');
  fs.writeFileSync(path.join(scopeDir, shards[0]), '{"schema": ');

  const archive = `${statePath}.legacy-v2`;
  fs.writeFileSync(archive, JSON.stringify({ revision: 2, scopes: {} }));
  const ancient = (Date.now() - 45 * 24 * 60 * 60 * 1000) / 1000;
  fs.utimesSync(archive, ancient, ancient);

  const reloaded = new ChatUnreadStore({ stateDir: root });
  reloaded.load();
  assert.equal(reloaded.corruptScopeFiles.size, 1, 'the unreadable shard is reported');
  assert.ok(fs.existsSync(archive), 'a copy that may hold the only readable unread state survives');
});

test('an empty live state keeps the migration copies it cannot replace', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-empty-live-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const statePath = path.join(root, 'chat-unread-state.json');
  const archive = `${statePath}.legacy-v2`;
  fs.writeFileSync(archive, JSON.stringify({ revision: 2, scopes: {} }));
  const ancient = (Date.now() - 45 * 24 * 60 * 60 * 1000) / 1000;
  fs.utimesSync(archive, ancient, ancient);

  const store = new ChatUnreadStore({ stateDir: root });
  store.load();
  assert.deepEqual(store.state.scopes, {}, 'the live store holds no records at all');
  assert.ok(fs.existsSync(archive), 'the only readable copy is kept while nothing supersedes it');
});

test('healthy scope records still reclaim expired migration copies', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-healthy-shard-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  new ChatUnreadStore({ stateDir: root }).sync(request(ledger(), 0));
  const statePath = path.join(root, 'chat-unread-state.json');
  // The shard alone has to be enough: this is the shape left behind once the
  // snapshot has been retired after a full migration.
  fs.rmSync(statePath, { force: true });

  const archive = `${statePath}.legacy-v2`;
  writeStateFile(archive, { schema_version: CHAT_UNREAD_SCHEMA_VERSION, revision: 1, scopes: {} });
  const ancient = (Date.now() - 45 * 24 * 60 * 60 * 1000) / 1000;
  fs.utimesSync(archive, ancient, ancient);

  const reloaded = new ChatUnreadStore({ stateDir: root });
  const state = reloaded.load();
  assert.equal(Object.keys(state.scopes).length, 1, 'the shard still supplies the unread state');
  assert.equal(fs.existsSync(archive), false, 'a copy the live shards fully supersede is reclaimed');
});

test('a copy that still holds a scope the live shards lost is never reclaimed', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-kept-copy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const scopeB = createUnreadScopeToken({ agentId: 'zhaojun', sessionId: 'session-b', contextGeneration: 1 });
  const store = new ChatUnreadStore({ stateDir: root });
  store.sync(request(ledger()));
  store.sync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: [{
      scope_token: scopeB,
      known_revision: 0,
      ledger: ledger({ baselineId: 'baseline-b', fingerprint: 'fedcba9876543210' }),
    }],
  });
  const live = store.load();
  const statePath = path.join(root, 'chat-unread-state.json');
  const archive = `${statePath}.legacy-v2`;
  writeStateFile(archive, {
    schema_version: CHAT_UNREAD_SCHEMA_VERSION, revision: live.revision,
    scopes: { [scopeB]: live.scopes[scopeB] },
  });
  const ancient = (Date.now() - 45 * 24 * 60 * 60 * 1000) / 1000;
  fs.utimesSync(archive, ancient, ancient);

  // Storage lost that scope's shard: the aged copy is the only readable source
  // left for it, so "some live record exists" must not license deleting it.
  const shardDir = `${statePath}.d`;
  const shardB = fs.readdirSync(shardDir)
    .map((name) => path.join(shardDir, name))
    .find((file) => {
      try {
        return JSON.parse(fs.readFileSync(file, 'utf8')).scope === scopeB;
      } catch {
        return false;
      }
    });
  assert.ok(shardB, 'the fixture wrote a shard for the lost scope');
  fs.rmSync(shardB, { force: true });
  const reloaded = new ChatUnreadStore({ stateDir: root });
  const state = reloaded.load();
  assert.equal(Object.prototype.hasOwnProperty.call(state.scopes, scopeB), false,
    'the live state really has no record for the lost scope');
  assert.equal(fs.existsSync(archive), true, 'the copy that still holds the lost scope is kept');
  const kept = JSON.parse(fs.readFileSync(archive, 'utf8'));
  assert.equal(unreadSummary(kept.scopes[scopeB].ledger).count, 1,
    'the kept copy still restores the unread it holds');
  assert.equal(Object.keys(state.scopes).length, 1, 'the surviving shard still loads');
});

test('a copy the live shards fully cover is still reclaimed', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-unread-covered-copy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const scopeB = createUnreadScopeToken({ agentId: 'zhaojun', sessionId: 'session-b', contextGeneration: 1 });
  const store = new ChatUnreadStore({ stateDir: root });
  store.sync(request(ledger()));
  store.sync({
    schema_version: CHAT_UNREAD_SCHEMA_VERSION,
    scopes: [{
      scope_token: scopeB,
      known_revision: 0,
      ledger: ledger({ baselineId: 'baseline-b', fingerprint: 'fedcba9876543210' }),
    }],
  });
  const live = store.load();
  const statePath = path.join(root, 'chat-unread-state.json');
  const archive = `${statePath}.legacy-v2`;
  writeStateFile(archive, {
    schema_version: CHAT_UNREAD_SCHEMA_VERSION, revision: live.revision,
    scopes: { [scopeB]: live.scopes[scopeB] },
  });
  const ancient = (Date.now() - 45 * 24 * 60 * 60 * 1000) / 1000;
  fs.utimesSync(archive, ancient, ancient);

  const reloaded = new ChatUnreadStore({ stateDir: root });
  const state = reloaded.load();
  assert.equal(Object.keys(state.scopes).length, 2, 'both shards still load');
  assert.equal(fs.existsSync(archive), false,
    'a copy every surviving shard covers is still reclaimed');
});


for (const advanceRevision of [false, true]) {
  const revision = advanceRevision ? 'higher' : 'reused';
  test(`a rebuilt shard with a ${revision} revision cannot replace different unread data`, (t) => {
    const { root, store } = fixture(t);
    const other = createUnreadScopeToken({ agentId: 'zhaojun', sessionId: 'session-b', contextGeneration: 1 });
    const syncOther = (target, candidate) => target.sync({
      schema_version: CHAT_UNREAD_SCHEMA_VERSION,
      scopes: [{ scope_token: other, known_revision: 0, ...(candidate && { ledger: candidate }) }],
    }).scopes[0];

    store.sync(request(ledger()));
    const original = syncOther(store, ledger());
    const archive = `${store.filePath}.legacy-v2`;
    writeStateFile(archive, {
      schema_version: CHAT_UNREAD_SCHEMA_VERSION, revision: original.revision,
      scopes: { [other]: store.load().scopes[other] },
    });
    const old = (Date.now() - 45 * 24 * 60 * 60 * 1000) / 1000;
    fs.utimesSync(archive, old, old);

    const pathnames = fs.readdirSync(store.scopeDir).map((name) => path.join(store.scopeDir, name));
    const missing = pathnames.find((pathname) => JSON.parse(fs.readFileSync(pathname, 'utf8')).scope === other);
    assert.ok(missing);
    fs.unlinkSync(missing);
    const rebuiltLedger = ledger();
    rebuiltLedger.entries = { 'answer-rebuilt': rebuiltLedger.entries['answer-a'] };
    const rebuiltStore = new ChatUnreadStore({ stateDir: root });
    const rebuilt = syncOther(rebuiltStore, rebuiltLedger);
    assert.equal(rebuilt.revision, original.revision);
    if (advanceRevision) {
      rebuiltLedger.entries['answer-rebuilt'].receivedRevision += 1;
      assert.equal(syncOther(rebuiltStore, rebuiltLedger).revision, original.revision + 1);
    }

    const live = syncOther(new ChatUnreadStore({ stateDir: root }));
    assert.deepEqual(Object.keys(live.ledger.entries), ['answer-rebuilt']);
    assert.equal(unreadSummary(live.ledger).count, 1);
    assert.ok(fs.existsSync(archive), 'the original entry is absent from the rebuilt scope');
    const restored = JSON.parse(fs.readFileSync(archive, 'utf8')).scopes[other].ledger;
    assert.deepEqual(Object.keys(restored.entries), ['answer-a']);
    assert.equal(unreadSummary(restored).count, 1);
  });
}

test('a copy that fails one read is kept until a successful load proves coverage', (t) => {
  const { root, store } = fixture(t);
  store.sync(request(ledger()));
  const archive = `${store.filePath}.legacy-v2`;
  writeStateFile(archive, store.load());
  const old = (Date.now() - 45 * 24 * 60 * 60 * 1000) / 1000;
  fs.utimesSync(archive, old, old);

  const read = fs.readFileSync;
  const injected = t.mock.method(fs, 'readFileSync', (pathname, ...options) => {
    if (pathname === archive) throw Object.assign(new Error('temporary read failure'), { code: 'EIO' });
    return read(pathname, ...options);
  });
  const restored = new ChatUnreadStore({ stateDir: root }).sync(request(null));
  injected.mock.restore();
  assert.equal(unreadSummary(restored.scopes[0].ledger).count, 1);
  assert.ok(fs.existsSync(archive), 'an unsuccessful read is not evidence of a redundant copy');

  new ChatUnreadStore({ stateDir: root }).load();
  assert.equal(fs.existsSync(archive), false, 'the next load can prove coverage and reclaim the copy');
});


for (const archiveMatches of [false, true]) {
  const expected = archiveMatches ? 'allows retirement' : 'keeps the current snapshot';
  test(`an existing unread archive ${expected} according to its actual coverage`, (t) => {
    const { root, store } = fixture(t);
    store.sync(request(ledger()));
    const other = createUnreadScopeToken({
      agentId: 'zhaojun', sessionId: 'session-b', contextGeneration: 1,
    });
    store.sync({
      schema_version: CHAT_UNREAD_SCHEMA_VERSION,
      scopes: [{ scope_token: other, known_revision: 0, ledger: ledger() }],
    });
    const live = store.load();
    const shard = live.scopes[scope];
    const archive = `${store.filePath}.legacy-v2`;
    const stateWithEntry = (name) => {
      const savedLedger = ledger();
      savedLedger.entries = { [name]: savedLedger.entries['answer-a'] };
      return {
        schema_version: CHAT_UNREAD_SCHEMA_VERSION,
        revision: shard.revision,
        scopes: {
          [scope]: { revision: shard.revision, updated_at: shard.updated_at, ledger: savedLedger },
        },
      };
    };
    const snapshot = stateWithEntry('answer-live-snapshot');
    snapshot.revision = live.revision;
    snapshot.scopes[other] = live.scopes[other];
    const savedArchive = stateWithEntry(archiveMatches ? 'answer-live-snapshot' : 'answer-old-archive');
    writeStateFile(store.filePath, snapshot);
    writeStateFile(archive, savedArchive);

    const active = new ChatUnreadStore({ stateDir: root }).sync(request(null));
    assert.deepEqual(Object.keys(active.scopes[0].ledger.entries), ['answer-a']);
    assert.equal(unreadSummary(active.scopes[0].ledger).count, 1);
    assert.equal(fs.existsSync(store.filePath), !archiveMatches);
    assert.deepEqual(JSON.parse(fs.readFileSync(archive, 'utf8')), savedArchive);
    if (!archiveMatches) {
      const retained = JSON.parse(fs.readFileSync(store.filePath, 'utf8'));
      assert.deepEqual(retained, snapshot);
      assert.equal(unreadSummary(retained.scopes[scope].ledger).count, 1);
    }
  });
}
