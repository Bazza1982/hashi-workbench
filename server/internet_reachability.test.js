import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import { createInternetReachabilityProbe, probeHttpUrl } from './internet_reachability.js';

test('internet reachability probe starts optimistic and ignores a single transient failure', async () => {
  const outcomes = [false, true];
  let calls = 0;
  const probe = createInternetReachabilityProbe({
    enabled: true,
    probe: async () => {
      calls += 1;
      return outcomes.shift() ?? true;
    },
  });

  assert.equal(probe.isReachable(), true);
  const result = await probe.checkNow();
  assert.equal(result, true);
  assert.equal(probe.isReachable(), true);
  assert.equal(calls, 2, 'single failure should retry once before flipping false');
});

test('internet reachability probe flips false after consecutive failures and recovers on success', async () => {
  const outcomes = [false, false, true];
  let calls = 0;
  const probe = createInternetReachabilityProbe({
    enabled: true,
    probe: async () => {
      calls += 1;
      return outcomes.shift() ?? true;
    },
  });

  assert.equal(await probe.checkNow(), false);
  assert.equal(probe.isReachable(), false);
  assert.equal(calls, 2);

  assert.equal(await probe.checkNow(), true);
  assert.equal(probe.isReachable(), true);
  assert.equal(calls, 3);
});

test('internet reachability probe stays reachable when disabled', async () => {
  let calls = 0;
  const probe = createInternetReachabilityProbe({
    enabled: false,
    probe: async () => {
      calls += 1;
      return false;
    },
  });

  assert.equal(probe.isReachable(), true);
  assert.equal(await probe.checkNow(), true);
  probe.start();
  probe.stop();
  assert.equal(calls, 0);
});

test('probeHttpUrl succeeds against a reachable HTTP endpoint and fails on unreachable port', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(204);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const ok = await probeHttpUrl(`http://127.0.0.1:${port}/`, 1000);
    assert.equal(ok, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  const unreachable = await probeHttpUrl(`http://127.0.0.1:${port}/`, 500);
  assert.equal(unreachable, false);
});
