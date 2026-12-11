import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  cachedLocalHostIdentity,
  refreshLocalHostIdentity,
  __resetHostIdentityCacheForTest,
} from './local_host_identity.js';

const guidProof = guid => ({ guid, session: 2 });
const hashOf = guid => createHash('sha256').update(`hashi-physical-host-v1\nwindows\n${guid}`).digest('hex');

test('concurrent identity refreshes coalesce into one OS query', async () => {
  __resetHostIdentityCacheForTest();
  let spawns = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const spawn = async () => { spawns++; await gate; return guidProof('coalesce-guid'); };
  const first = refreshLocalHostIdentity({ refreshSession: true, spawn, platform: 'win32' });
  const second = refreshLocalHostIdentity({ refreshSession: true, spawn, platform: 'win32' });
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(spawns, 1, 'concurrent callers share exactly one in-flight OS query');
  assert.equal(a.physical_host_id, hashOf('coalesce-guid'));
  assert.equal(b.physical_host_id, a.physical_host_id);
  assert.equal(a.interactive_session_id, '2');
});

test('a successful refresh is cached for the verification interval and force bypasses it', async () => {
  __resetHostIdentityCacheForTest();
  let spawns = 0;
  const spawn = async () => { spawns++; return guidProof('interval-guid'); };
  const first = await refreshLocalHostIdentity({ refreshSession: true, spawn, platform: 'win32' });
  assert.equal(spawns, 1);
  const cached = await refreshLocalHostIdentity({ refreshSession: true, spawn, platform: 'win32' });
  assert.equal(spawns, 1, 'repeated refresh inside the cache interval must not re-spawn');
  assert.equal(cached.physical_host_id, first.physical_host_id);
  assert.equal(cached.interactive_session_id, '2');
  await refreshLocalHostIdentity({ refreshSession: true, force: true, spawn, platform: 'win32' });
  assert.equal(spawns, 2, 'forced refresh bypasses the cache interval');
});

test('a failed query falls back to the last known identity without throwing', async () => {
  __resetHostIdentityCacheForTest();
  let fail = false;
  const spawn = async () => { if (fail) throw new Error('simulated timeout'); return guidProof('fallback-guid'); };
  const ok = await refreshLocalHostIdentity({ refreshSession: true, spawn, platform: 'win32' });
  fail = true;
  const fallback = await refreshLocalHostIdentity({ refreshSession: true, force: true, spawn, platform: 'win32' });
  assert.equal(fallback.physical_host_id, ok.physical_host_id, 'transient failure keeps the last known identity');
  assert.equal(fallback.interactive_session_id, '2');
});

test('a failed query with no cache reports unknown identity without throwing', async () => {
  __resetHostIdentityCacheForTest();
  const spawn = async () => { throw new Error('simulated timeout'); };
  const result = await refreshLocalHostIdentity({ refreshSession: true, spawn, platform: 'win32' });
  assert.equal(result.physical_host_id, '');
  assert.equal(result.interactive_session_id, '');
});

test('cached-only reads never spawn a process', async () => {
  __resetHostIdentityCacheForTest();
  let spawns = 0;
  const spawn = async () => { spawns++; return guidProof('cached-guid'); };
  const read = await refreshLocalHostIdentity({ refreshSession: false, spawn, platform: 'win32' });
  assert.equal(spawns, 0);
  assert.equal(typeof read.physical_host_id, 'string');
  await refreshLocalHostIdentity({ refreshSession: true, spawn, platform: 'win32' });
  assert.equal(spawns, 1);
  const populated = cachedLocalHostIdentity({ platform: 'win32' });
  assert.equal(populated.physical_host_id, hashOf('cached-guid'));
  assert.equal(populated.interactive_session_id, '2');
});

test('the OS query is executed asynchronously with a bounded timeout', async () => {
  __resetHostIdentityCacheForTest();
  let captured;
  const spawn = async (script, timeoutMs, argv) => {
    captured = { script, timeoutMs, argv };
    return guidProof('argv-guid');
  };
  await refreshLocalHostIdentity({ refreshSession: true, spawn, platform: 'win32' });
  assert.ok(captured.script.includes('WTSGetActiveConsoleSessionId'));
  assert.equal(captured.timeoutMs, 5000);
  assert.deepEqual(captured.argv.slice(0, 2), ['-NoProfile', '-NonInteractive']);
});
