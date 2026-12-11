import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { CanvasStore } from '../../canvas_store.js';
import { CanvasService } from '../canvas_service.js';
import { AccessGrantService } from './access_grants.js';
import { createCanvasGrantRouter } from './grant_routes.js';

test('local owner grant route issues and revokes an Agent grant', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-grant-route-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const canvasService = new CanvasService({ store: new CanvasStore({ stateDir: root }) });
  canvasService.create({ id: 'canvas-1', title: 'Workflow' });
  const grants = new AccessGrantService({ root: path.join(root, 'canvas-agent') });
  const app = express();
  app.use(express.json());
  app.use('/api/canvas-agent/grants', createCanvasGrantRouter({
    grants,
    canvasService,
    getAgentMap: () => new Map([['akane', {}]]),
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  const issuedResponse = await fetch(
    `http://127.0.0.1:${port}/api/canvas-agent/grants`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        principal_id: 'akane',
        canvas_id: 'canvas-1',
        scope: { kind: 'selection', node_ids: ['node-1'] },
        operations: ['discover', 'read'],
      }),
    },
  );
  assert.equal(issuedResponse.status, 201);
  const issued = await issuedResponse.json();
  const revokedResponse = await fetch(
    `http://127.0.0.1:${port}/api/canvas-agent/grants/${issued.grant.grant_id}`,
    { method: 'DELETE' },
  );
  assert.equal(revokedResponse.status, 200);
  assert.ok((await revokedResponse.json()).grant.revoked_at);
});
