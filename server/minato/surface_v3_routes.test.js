import assert from 'node:assert/strict';
import test from 'node:test';

import express from 'express';

import { createMinatoSurfaceV3Router } from './surface_v3_routes.js';

async function withServer(service, run) {
  const app = express();
  app.use('/api/minato/surface/v3', createMinatoSurfaceV3Router({ service }));
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  try {
    return await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test('the surface route carries the workspace frame the console asks for', async () => {
  const seen = [];
  const service = { getManifest: async (args) => { seen.push(args); return { ok: true }; } };
  await withServer(service, async (base) => {
    const scoped = await fetch(`${base}/api/minato/surface/v3?scope=workspace`);
    assert.equal(scoped.status, 200);
    assert.equal(seen[0].scope, 'workspace');
    assert.equal(seen[0].project, '', 'a workspace read carries no project, not an empty one');

    const projectScoped = await fetch(`${base}/api/minato/surface/v3?project=HASHI`);
    assert.equal(projectScoped.status, 200);
    assert.equal(seen[1].project, 'HASHI');
    assert.equal(seen[1].scope, '');

    // A scope the surface cannot honour is refused instead of silently becoming
    // "whatever project happens to be the only one".
    const invalid = await fetch(`${base}/api/minato/surface/v3?scope=everything`);
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { error: { code: 'MINATO_SCOPE_INVALID' } });
    assert.equal(seen.length, 2, 'an unknown scope never reaches the surface service');
  });
});
