import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createPermissionPromptRouter } from './permission_prompt_routes.js';

test('discovery is read-only, preserves exact scope, rejects malformed queries and uses existing connection guard', async () => {
  const seen = [];
  const app = express();
  app.use('/api', createPermissionPromptRouter({
    connectionForRequest(req) {
      if (req.headers['x-workbench-connection-id'] !== 'hashi3') throw Object.assign(new Error(), { status: 409 });
      return { id: 'hashi3' };
    },
    bridgeForConnection(connection) {
      return async (target, options) => { seen.push({ connection, target, options });
        return new Response(JSON.stringify({ ok: true, requests: [] })); };
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/permission-requests/ses-a`;
  try {
    const response = await fetch(base + '?agent_id=agent-a&context_generation=1', {
      headers: { 'X-Workbench-Connection-Id': 'hashi3' } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.equal(seen[0].target, '/api/v1/sessions/ses-a/permission-requests?agent_id=agent-a&context_generation=1');
    assert.equal(seen[0].options.method, 'GET');
    assert.equal((await fetch(base + '?agent_id=agent-a&context_generation=2')).status, 409);
    assert.equal((await fetch(base + '?agent_id=agent-a&context_generation=0', {
      headers: { 'X-Workbench-Connection-Id': 'hashi3' } })).status, 400);
    assert.equal(seen.length, 1);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
