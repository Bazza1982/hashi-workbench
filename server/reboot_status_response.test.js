import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { readRebootStatusBody, rebootStatusUnavailableBody } from './reboot_status_response.js';
import { HashiConnectionRegistry, HashiGatewayClient } from './hashi_connections.js';

function fixture(t, env = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workbench-reboot-status-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return new HashiConnectionRegistry({ env, configPath: path.join(root, 'connections.json'), stateDir: root });
}

test('a restart-window body is reported as unreadable instead of throwing', async () => {
  for (const body of ['', '   ', '<html>502 Bad Gateway</html>', '[1,2,3]', 'null', '"text"']) {
    const response = new Response(body, {
      status: 502,
      headers: { 'Content-Type': body.startsWith('<') ? 'text/html' : 'text/plain' },
    });
    const result = await readRebootStatusBody(response);
    assert.equal(result.readable, false, `body ${JSON.stringify(body)} must not parse as a reboot status`);
    assert.equal(result.payload, null);
  }
});

test('a real reboot status still reads through', async () => {
  const payload = { ok: true, operations: [{ operation_id: 'op-1', status: 'running' }] };
  const result = await readRebootStatusBody(Response.json(payload));
  assert.equal(result.readable, true);
  assert.deepEqual(result.payload, payload);
});

test('the unavailable answer is a controlled 503 payload, not an internal error', () => {
  const body = rebootStatusUnavailableBody();
  assert.equal(body.ok, false);
  assert.equal(body.error_code, 'reboot_status_unavailable');
  assert.doesNotMatch(JSON.stringify(body), /stack|internal|TypeError/iu);
});

test('a refused connection travels as 503 so the route answers 503 instead of 500', async (t) => {
  const registry = fixture(t, { HASHI_REMOTE_SHARED_TOKEN: 'synthetic-reboot-status-token' });
  // Nothing listens on this port: the Remote is down or mid-restart.
  registry.create({ id: 'hashi8', display_name: 'HASHI8', remote_url: 'http://127.0.0.1:9' });
  const client = new HashiGatewayClient({ registry });
  await assert.rejects(client.request('/api/runtime/reboot/operations', {}, 'hashi8'), (error) => {
    assert.equal(error.code, 'hashi_gateway_unreachable');
    assert.equal(error.status, 503);
    // The route maps this status straight through to the caller.
    assert.notEqual(error.status, 500);
    return true;
  });
});
