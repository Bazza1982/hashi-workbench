import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import { HashiConnectionRegistry } from './hashi_connections.js';
import {
  SharedTokenStore,
  SharedTokenStoreError,
  maskSharedToken,
  normalizeSharedToken,
  resolveSharedTokenPath,
  sharedTokenFingerprint,
  sharedTokenIssue,
} from './hashi_shared_token.js';
import { createHashiSharedTokenRouter } from './hashi_shared_token_routes.js';

const VALID = 'AbCdEf0123456789_-AbCdEf0123456789_-AbCdEf0123456789_-AbCdEf0123';

function tmpDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function quietStore(t, dir, options = {}) {
  return new SharedTokenStore({
    stateDir: dir,
    platform: options.platform || 'linux',
    tightenAcl: options.tightenAcl || (async () => true),
    env: options.env || {},
  });
}

test('token validation trims safe pastes and rejects embedded whitespace', () => {
  assert.equal(normalizeSharedToken(`  ${VALID}\n`), VALID);
  assert.equal(sharedTokenIssue(`  ${VALID}\n`), '');
  assert.equal(sharedTokenIssue(''), 'missing');
  assert.equal(sharedTokenIssue('short'), 'too_short');
  assert.equal(sharedTokenIssue(`ab cd${'x'.repeat(20)}`), 'contains_whitespace_or_control');
  assert.equal(sharedTokenIssue(`${'x'.repeat(513)}`), 'too_long');
  assert.equal(sharedTokenIssue(`abc${'\u0007'}defghijklmnopqrst`), 'contains_whitespace_or_control');
});

test('masked form and fingerprint never reveal the credential middle', () => {
  const masked = maskSharedToken(VALID);
  assert.ok(masked.endsWith(VALID.slice(-4)));
  assert.ok(!masked.includes(VALID.slice(4, 40)));
  const fingerprint = sharedTokenFingerprint(VALID);
  assert.match(fingerprint, /^[0-9a-f]{12}$/);
  assert.notEqual(fingerprint, sharedTokenFingerprint(`${VALID}x`));
});

test('private store saves, reads and clears without exposing the value', async (t) => {
  const dir = tmpDir(t, 'wb-token-store-');
  const store = quietStore(t, dir);
  await store.save(`  ${VALID}\n`);
  assert.equal(store.read().token, VALID);
  const described = store.describe();
  assert.equal(described.source, 'workbench');
  assert.equal(described.configured, true);
  assert.equal(described.masked, maskSharedToken(VALID));
  assert.ok(!JSON.stringify(described).includes(VALID));

  await store.clear();
  assert.equal(store.read().token, '');
  assert.equal(store.describe().source, 'missing');
  assert.equal(store.describe().configured, false);
});

test('the credential lives in its own directory and only that directory is hardened', async (t) => {
  const dir = tmpDir(t, 'wb-token-acl-');
  const hardened = [];
  const store = new SharedTokenStore({
    stateDir: dir, platform: 'win32', env: {}, tightenAcl: async ({ dir: target }) => { hardened.push(target); return true; },
  });
  const unrelated = path.join(dir, 'connections.json');
  fs.writeFileSync(unrelated, '{"untouched":true}', 'utf8');

  await store.save(VALID);

  assert.deepEqual(hardened, [path.join(dir, 'shared-token')]);
  assert.equal(fs.existsSync(resolveSharedTokenPath(dir)), true);
  assert.equal(path.dirname(resolveSharedTokenPath(dir)), hardened[0]);
  // The general state directory and unrelated application files are untouched.
  assert.equal(fs.readFileSync(unrelated, 'utf8'), '{"untouched":true}');
});

test('ACL failure fails closed and writes nothing', async (t) => {
  const dir = tmpDir(t, 'wb-token-acl-');
  const store = new SharedTokenStore({
    stateDir: dir, platform: 'win32', tightenAcl: async () => false, env: {},
  });
  await assert.rejects(() => store.save(VALID), (error) => error.code === 'shared_token_acl_failed');
  assert.equal(fs.existsSync(resolveSharedTokenPath(dir)), false);
});

test('resolution prefers environment, then Workbench, then inherited secrets', async (t) => {
  const dir = tmpDir(t, 'wb-token-order-');
  const secrets = path.join(dir, 'inherit.json');
  fs.writeFileSync(secrets, JSON.stringify({ hashi_remote_shared_token: 'inherited-token-0123456789' }), 'utf8');
  const env = { HASHI_SECRETS_FILE: secrets };
  const store = quietStore(t, dir, { env });

  assert.equal(store.describe().source, 'inherited');
  assert.equal(store.describe().configured, true);

  await store.save(VALID);
  assert.equal(store.describe().source, 'workbench');

  const locked = quietStore(t, tmpDir(t, 'wb-token-env-'), { env: { ...env, HASHI_REMOTE_SHARED_TOKEN: VALID } });
  assert.equal(locked.describe().source, 'environment');
  assert.equal(locked.describe().env_locked, true);
});

test('a corrupt private store is reported instead of silently falling through', async (t) => {
  const dir = tmpDir(t, 'wb-token-bad-');
  fs.mkdirSync(path.dirname(resolveSharedTokenPath(dir)), { recursive: true });
  fs.writeFileSync(resolveSharedTokenPath(dir), '{not json', 'utf8');
  const store = quietStore(t, dir);
  assert.equal(store.describe().source, 'invalid');
  assert.equal(store.describe().configured, false);
  assert.throws(() => store.read(), (error) => error instanceof SharedTokenStoreError && error.code === 'shared_token_store_invalid');
});

async function serve(t, { env = {}, probes = {} } = {}) {
  const dir = tmpDir(t, 'wb-token-route-');
  const store = quietStore(t, dir, { env });
  const registry = new HashiConnectionRegistry({ env, stateDir: dir, sharedTokenStore: store });
  registry.save({
    schema_version: 1,
    active_connection: 'a',
    connections: [
      { id: 'a', name: 'HASHI4', enabled: true, remote_url: 'http://127.0.0.1:18804' },
      { id: 'b', name: 'HASHI9', enabled: true, remote_url: 'http://127.0.0.1:18899' },
    ],
  });
  const probed = [];
  const gateway = {
    probe: async (id) => {
      probed.push(id);
      return probes[id] || { online: true, reachable: true, authenticated: false, status: 401, failure_layer: 'remote_authentication' };
    },
  };
  const app = express();
  app.use('/api/hashi/shared-token', createHashiSharedTokenRouter({ registry, gateway }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/hashi/shared-token`;
  return {
    store,
    probed,
    call: (route = '', options = {}) => fetch(base + route, {
      ...options,
      headers: { Accept: 'application/json', ...(options.headers || {}) },
    }),
  };
}

test('GET reports only the masked state', async (t) => {
  const { call } = await serve(t);
  const body = await (await call()).json();
  assert.equal(body.ok, true);
  assert.equal(body.token.configured, false);
  assert.equal(body.token.masked, '');
});

test('POST saves the token and proves it against every enabled connection', async (t) => {
  const { call } = await serve(t, {
    probes: {
      a: { online: true, reachable: true, authenticated: true, status: 200 },
      b: { online: false, reachable: false, authenticated: false, status: 0, failure_layer: 'transport' },
    },
  });
  const response = await call('', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: `  ${VALID}  ` }),
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.token.source, 'workbench');
  assert.equal(body.token.masked, maskSharedToken(VALID));
  assert.ok(!JSON.stringify(body).includes(VALID), 'the plaintext must never come back');
  assert.equal(body.trimmed, true);
  assert.deepEqual(body.verification.summary, {
    total: 2, authenticated: 1, authentication_failed: 0, transport_failed: 1, credential_missing: 0, failed: 0,
  });
  assert.deepEqual(body.verification.connections.map((probe) => probe.outcome), ['authenticated', 'transport_failed']);
  assert.deepEqual(body.verification.credential, { configured: true, source: 'workbench' });
});

test('POST reports an authentication failure separately from a transport failure', async (t) => {
  const { call } = await serve(t);
  const body = await (await call('', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: VALID }),
  })).json();
  assert.equal(body.verification.summary.authentication_failed, 2);
  assert.equal(body.verification.summary.transport_failed, 0);
});

test('a missing credential is reported without pretending the network was tried', async (t) => {
  const { call, probed } = await serve(t, {
    probes: { a: { online: false, reachable: false, status: 0, failure_layer: 'credential', requested: false,
      error_code: 'hashi_shared_token_missing' } },
  });
  const body = await (await call('', { method: 'DELETE' })).json();
  assert.equal(body.verification.summary.credential_missing, 2);
  assert.equal(body.verification.summary.transport_failed, 0);
  assert.equal(body.verification.summary.authentication_failed, 0);
  assert.deepEqual(body.verification.connections.map((probe) => probe.requested), [false, false]);
  assert.deepEqual(body.verification.credential, { configured: false, source: 'missing' });
  assert.deepEqual(probed, [], 'no connection may be dialled when there is no credential');
});

test('POST rejects malformed input without touching the store', async (t) => {
  const { call, store } = await serve(t);
  const response = await call('', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'has space inside 1234567890' }),
  });
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.error_code, 'shared_token_invalid');
  assert.equal(body.detail, 'contains_whitespace_or_control');
  assert.equal(store.read().token, '');
});

test('an environment override disables save and clear with a readable reason', async (t) => {
  const { call } = await serve(t, { env: { HASHI_REMOTE_SHARED_TOKEN: VALID } });
  const post = await call('', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: VALID }),
  });
  assert.equal(post.status, 409);
  assert.equal((await post.json()).error_code, 'shared_token_env_locked');
  const del = await call('', { method: 'DELETE' });
  assert.equal(del.status, 409);
});

test('DELETE clears the private value and reports that no credential is left', async (t) => {
  const { call, store, probed } = await serve(t);
  await store.save(VALID);
  const body = await (await call('', { method: 'DELETE' })).json();
  assert.equal(body.ok, true);
  assert.equal(body.token.configured, false);
  assert.equal(store.read().token, '');
  assert.equal(body.inherited, false);
  assert.equal(body.credential_source, 'missing');
  assert.equal(body.verification.summary.credential_missing, 2);
  assert.deepEqual(probed, []);
});

test('DELETE reports the inherited credential it falls back to', async (t) => {
  const dir = tmpDir(t, 'wb-token-inherit-');
  const secrets = path.join(dir, 'inherit.json');
  fs.writeFileSync(secrets, JSON.stringify({ hashi_remote_shared_token: 'inherited-token-0123456789' }), 'utf8');
  const { call, store, probed } = await serve(t, { env: { HASHI_SECRETS_FILE: secrets } });
  await store.save(VALID);

  const body = await (await call('', { method: 'DELETE' })).json();

  assert.equal(body.inherited, true);
  assert.equal(body.credential_source, 'inherited');
  assert.equal(body.token.configured, true);
  assert.deepEqual(probed.sort(), ['a', 'b'], 'the inherited credential is what connections are then verified with');
  assert.deepEqual(body.verification.credential, { configured: true, source: 'inherited' });
});

// A clear that times out on the way back is confirmed by reading the state it
// produced. Both states a clear can leave behind must still name the clear,
// otherwise the read-back can never be told apart from a read that came before
// the write, and the panel is stuck on "unconfirmed" for a clear that landed.
test('a clear that falls back to an inherited credential echoes the clear write id', async (t) => {
  const dir = tmpDir(t, 'wb-token-clear-inherit-');
  const secrets = path.join(dir, 'inherit.json');
  fs.writeFileSync(secrets, JSON.stringify({ hashi_remote_shared_token: 'inherited-token-0123456789' }), 'utf8');
  const { call, store } = await serve(t, { env: { HASHI_SECRETS_FILE: secrets } });
  await store.save(VALID);

  const writeId = 'clear-write-0123456789abcdef';
  const cleared = await (await call('', { method: 'DELETE', headers: { 'x-write-id': writeId } })).json();
  assert.equal(cleared.token.source, 'inherited');
  assert.equal(cleared.token.write_id, writeId, 'the clear response names the write that emptied the store');

  const readBack = await (await call()).json();
  assert.equal(readBack.token.source, 'inherited');
  assert.equal(readBack.token.write_id, writeId, 'a later read still proves which write produced this state');

  // The id names the latest write, not the latest clear: a save supersedes it.
  const saved = await (await call('', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-write-id': 'save-write-0123456789abcdef' },
    body: JSON.stringify({ token: VALID }),
  })).json();
  assert.equal(saved.token.source, 'workbench');
  assert.equal(saved.token.write_id, 'save-write-0123456789abcdef');
  const afterSave = await (await call()).json();
  assert.equal(afterSave.token.write_id, 'save-write-0123456789abcdef');
});

test('a clear that leaves no credential echoes the clear write id', async (t) => {
  const { call, store } = await serve(t);
  await store.save(VALID);

  const writeId = 'clear-write-fedcba9876543210';
  const cleared = await (await call('', { method: 'DELETE', headers: { 'x-write-id': writeId } })).json();
  assert.equal(cleared.credential_source, 'missing');
  assert.equal(cleared.token.configured, false);
  assert.equal(cleared.token.write_id, writeId);

  const readBack = await (await call()).json();
  assert.equal(readBack.token.source, 'missing');
  assert.equal(readBack.token.configured, false);
  assert.equal(readBack.token.write_id, writeId, 'a clear that leaves nothing still proves itself on the next read');
});
