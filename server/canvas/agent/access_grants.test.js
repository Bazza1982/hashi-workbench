import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { AccessGrantService, trimGrants } from './access_grants.js';

function caller(id = 'akane') {
  return {
    principal_type: 'agent',
    principal_id: id,
    assurance: 'authenticated_bridge',
  };
}

test('Canvas grants are principal-bound, scoped, revocable, and expiring', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-grants-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  let time = '2026-07-30T00:00:00.000Z';
  const grants = new AccessGrantService({ root, now: () => time });
  const grant = grants.issue({
    principal_id: 'akane',
    canvas_id: 'canvas-1',
    scope: { kind: 'selection', node_ids: ['node-2', 'node-1'] },
    operations: ['read', 'propose'],
  });
  assert.deepEqual(grant.scope.node_ids, ['node-1', 'node-2']);
  assert.equal(grants.require({
    caller: caller(),
    canvas_id: 'canvas-1',
    operation: 'read',
    grant_id: grant.grant_id,
  }).grant_id, grant.grant_id);
  assert.throws(() => grants.require({
    caller: caller('other-agent'),
    canvas_id: 'canvas-1',
    operation: 'read',
    grant_id: grant.grant_id,
  }), (error) => error.code === 'CANVAS_GRANT_REQUIRED');
  time = '2026-07-31T00:00:01.000Z';
  assert.throws(() => grants.require({
    caller: caller(),
    canvas_id: 'canvas-1',
    operation: 'read',
    grant_id: grant.grant_id,
  }), (error) => error.code === 'CANVAS_GRANT_EXPIRED');
});

test('F111: the grant store drops revoked/expired records before active ones', () => {
  const now = '2026-11-25T00:00:00.000Z';
  const record = (id, extra = {}) => ({
    grant_id: `cgrant-${id}`,
    issued_at: '2026-11-24T00:00:00.000Z',
    expires_at: null,
    revoked_at: null,
    ...extra,
  });
  const grants = [
    record('active-1'),
    record('revoked', { revoked_at: '2026-11-24T01:00:00.000Z' }),
    record('active-2'),
    record('expired', { expires_at: '2026-11-24T02:00:00.000Z' }),
    record('active-3'),
  ];
  // Keep 3 of 5: the revoked and expired records go first, never the active ones.
  const kept = trimGrants(grants, 3, now).map((item) => item.grant_id);
  assert.deepEqual(kept, ['cgrant-active-1', 'cgrant-active-2', 'cgrant-active-3']);
});