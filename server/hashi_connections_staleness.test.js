// A saved remote that has not answered for a week is forgotten, but nothing
// that is still in use may be aged out: the active connection, a row that has
// just been saved, and a legacy record with no liveness memory of its own all
// have to survive. Removal by hand is separate from ignoring an instance.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { HashiConnectionRegistry, HashiGatewayClient, STALE_CONNECTION_MS } from './hashi_connections.js';
import { HashiAutoDiscovery } from './hashi_auto_discovery.js';

const DAY = 24 * 60 * 60 * 1000;

function fixture(t, env = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workbench-stale-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const configPath = path.join(root, 'connections.json');
  return {
    root,
    configPath,
    registry: new HashiConnectionRegistry({ env, configPath, stateDir: root }),
  };
}

function seed(configPath, { active = 'alpha', connections }) {
  fs.writeFileSync(configPath, `${JSON.stringify({
    schema_version: 1,
    active_connection: active,
    connections,
  }, null, 2)}\n`, 'utf8');
}

const row = (id, extra = {}) => ({
  id,
  display_name: id.toUpperCase(),
  remote_url: `http://127.0.0.1:${8766 + id.length}`,
  enabled: true,
  ...extra,
});

test('a remote that has been unreachable for over a week is forgotten', t => {
  const { configPath, registry } = fixture(t);
  const old = new Date(Date.now() - 8 * DAY).toISOString();
  const fresh = new Date(Date.now() - 2 * DAY).toISOString();
  seed(configPath, {
    active: 'alpha',
    connections: [row('alpha', { last_seen_at: old }), row('beta', { last_seen_at: fresh })],
  });
  assert.deepEqual(registry.pruneStale(), []);
  const ids = registry.list().map((connection) => connection.id);
  assert.deepEqual(ids, ['alpha', 'beta'], 'the active connection is never dropped');
});

test('a week-old saved remote that is not active is dropped', t => {
  const { configPath, registry } = fixture(t);
  const old = new Date(Date.now() - 8 * DAY).toISOString();
  const fresh = new Date(Date.now() - 2 * DAY).toISOString();
  seed(configPath, {
    active: 'alpha',
    connections: [row('alpha', { last_seen_at: fresh }), row('beta', { last_seen_at: old })],
  });
  assert.deepEqual(registry.pruneStale(), ['beta']);
  assert.deepEqual(registry.list().map((connection) => connection.id), ['alpha']);
  assert.equal(registry.active()?.id, 'alpha');
});

test('a record with no liveness memory is not aged out on first read', t => {
  const { configPath, registry } = fixture(t);
  // A record written by an older build: no last_seen_at, no first_seen_at.
  seed(configPath, { active: 'alpha', connections: [row('alpha'), row('legacy')] });
  assert.deepEqual(registry.pruneStale(), []);
  assert.deepEqual(registry.list().map((connection) => connection.id), ['alpha', 'legacy']);
  const legacy = registry.list().find((connection) => connection.id === 'legacy');
  assert.ok(legacy.first_seen_at, 'an observation baseline is established');
});

test('an old updated_at is what a legacy record ages from', t => {
  const { configPath, registry } = fixture(t);
  const old = new Date(Date.now() - 30 * DAY).toISOString();
  seed(configPath, {
    active: 'alpha',
    connections: [row('alpha'), row('legacy', { updated_at: old })],
  });
  assert.deepEqual(registry.pruneStale(), ['legacy']);
});

test('a remote that answers is remembered, so it stops counting as stale', t => {
  const { configPath, registry } = fixture(t);
  const old = new Date(Date.now() - 30 * DAY).toISOString();
  seed(configPath, {
    active: 'alpha',
    connections: [row('alpha'), row('beta', { last_seen_at: old })],
  });
  registry.touchSeen('beta', new Date().toISOString());
  assert.equal(registry.list().find((connection) => connection.id === 'beta').last_seen_at.slice(0, 10), new Date().toISOString().slice(0, 10));
  assert.deepEqual(registry.pruneStale(), []);
  assert.deepEqual(registry.list().map((connection) => connection.id), ['alpha', 'beta']);
});

test('touching a connection that is not saved changes nothing', t => {
  const { registry } = fixture(t);
  assert.equal(registry.touchSeen('ghost'), null);
  assert.deepEqual(registry.list(), []);
});

test('the week is a week, not a day', () => {
  assert.equal(STALE_CONNECTION_MS, 7 * 24 * 60 * 60 * 1000);
});

test('removing by hand deletes the record instead of disabling it', t => {
  const { configPath, registry } = fixture(t);
  seed(configPath, { active: 'alpha', connections: [row('alpha'), row('beta')] });
  const removed = registry.remove('beta');
  assert.equal(removed.id, 'beta');
  assert.deepEqual(registry.list().map((connection) => connection.id), ['alpha']);
  assert.equal(registry.list().some((connection) => connection.id === 'beta'), false);
  assert.throws(() => registry.remove('beta'), /not found|hashi_connection_not_found/u);
});

test('the baseline a legacy row got on its first read is written down, not just held', t => {
  const { configPath } = fixture(t);
  seed(configPath, { active: 'alpha', connections: [row('alpha'), row('legacy')] });
  const first = new HashiConnectionRegistry({ env: {}, configPath, stateDir: path.dirname(configPath) });
  const baseline = first.list().find((connection) => connection.id === 'legacy').first_seen_at;
  assert.ok(baseline, 'the first read establishes a baseline');
  const onDisk = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    .connections.find((connection) => connection.id === 'legacy');
  assert.equal(onDisk.first_seen_at, baseline, 'the baseline is persisted, not only kept in memory');
});

test('a legacy row ages from the stored baseline even after the file is reopened', t => {
  const { configPath } = fixture(t);
  const eightDaysAgo = new Date(Date.now() - 8 * DAY).toISOString();
  seed(configPath, {
    active: 'alpha',
    connections: [row('alpha'), row('legacy', { first_seen_at: eightDaysAgo })],
  });
  // A second process reading the same file must age from what is on disk; an
  // in-memory-only baseline would be re-dated to now on every read.
  const reopened = new HashiConnectionRegistry({ env: {}, configPath, stateDir: path.dirname(configPath) });
  assert.deepEqual(reopened.pruneStale(), ['legacy']);
  assert.equal(reopened.list().some((connection) => connection.id === 'legacy'), false);
});

test('a probe that reaches an instance keeps it alive when it is not selected', async t => {
  const { configPath, registry } = fixture(t, { HASHI_REMOTE_SHARED_TOKEN: 'shared-token' });
  const old = new Date(Date.now() - 8 * DAY).toISOString();
  seed(configPath, {
    active: 'alpha',
    connections: [row('alpha'), row('beta', { last_seen_at: old })],
  });
  const client = new HashiGatewayClient({
    registry,
    fetchImpl: async () => new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  });
  const probe = await client.probe('beta');
  assert.equal(probe.online, true);
  assert.equal(probe.reachable, true);
  const remembered = registry.list().find((connection) => connection.id === 'beta').last_seen_at;
  assert.ok(Date.parse(remembered) > Date.now() - 60 * 1000, 'the answer moved the timestamp');
  assert.deepEqual(registry.pruneStale(), [], 'an instance that answers is never forgotten');
});

test('a live gateway observation refreshes liveness for a saved instance', () => {
  const seen = [];
  const registry = { touchSeen: (id) => { seen.push(id); } };
  const discovery = new HashiAutoDiscovery({ registry });
  discovery.observeGatewayLiveness('Beta', 'http://127.0.0.1:8766', {
    hashiStatus: 'active',
    workbenchOnline: true,
  });
  assert.deepEqual(seen, ['beta']);
});
