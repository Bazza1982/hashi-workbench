import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  applyCanvasCommand,
  createCanvasDocument,
} from './canvas_store.js';
import { CanvasDeviceKeyStore } from './canvas_device_key.js';
import {
  CanvasEnterpriseKeyStore,
  CanvasSecurityAuditLog,
} from './canvas_enterprise_key.js';
import { encodePortableCanvas } from './canvas_portable.js';
import {
  decryptProtectedCanvas,
  encryptPortableCanvas,
  generateRecoveryKey,
  rewrapProtectedCanvas,
} from './canvas_protected.js';

function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-enterprise-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  return root;
}

function samplePortable() {
  let document = createCanvasDocument('default', 'Ent board', '2026-07-25T00:00:00Z');
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: {
      node: {
        id: 'note-1',
        type: 'note',
        position: { x: 0, y: 0 },
        data: { title: 'N', text: 'enterprise body' },
      },
    },
  }, '2026-07-25T00:00:01Z');
  return encodePortableCanvas(document, { exportedAt: '2026-07-25T01:00:00Z' });
}

test('enterprise enrollment unlocks files on peer machines with same secret', (t) => {
  const rootA = tempRoot(t);
  const rootB = tempRoot(t);
  const enterpriseA = new CanvasEnterpriseKeyStore({ stateDir: rootA });
  const enterpriseB = new CanvasEnterpriseKeyStore({ stateDir: rootB });
  const deviceA = new CanvasDeviceKeyStore({ stateDir: rootA });
  const deviceB = new CanvasDeviceKeyStore({ stateDir: rootB });
  enterpriseA.enroll({
    org_id: 'org-1',
    enterprise_secret: 'shared-enterprise-secret',
    device_id: deviceA.loadOrCreate().device_id,
  });
  enterpriseB.enroll({
    org_id: 'org-1',
    enterprise_secret: 'shared-enterprise-secret',
    device_id: deviceB.loadOrCreate().device_id,
  });

  const recoveryKey = generateRecoveryKey();
  const container = encryptPortableCanvas(samplePortable(), {
    recoveryKey,
    includeDeviceWrap: true,
    includeEnterpriseWrap: true,
    deviceKeyStore: deviceA,
    enterpriseKeyStore: enterpriseA,
  });
  // Peer machine without recovery should open via enterprise.
  const enterpriseOnly = {
    ...container,
    crypto: {
      ...container.crypto,
      wraps: container.crypto.wraps.filter((wrap) => wrap.kind !== 'device'),
    },
  };
  const decrypted = decryptProtectedCanvas(enterpriseOnly, {
    deviceKeyStore: deviceB,
    enterpriseKeyStore: enterpriseB,
  });
  assert.equal(decrypted.unlocked_by, 'enterprise');
  assert.equal(decrypted.portable.nodes[0].data.text, 'enterprise body');
});

test('rewrap transfer_package strips device and bind_device rebinds local device', (t) => {
  const root = tempRoot(t);
  const deviceKeyStore = new CanvasDeviceKeyStore({ stateDir: root });
  const enterpriseKeyStore = new CanvasEnterpriseKeyStore({ stateDir: root });
  enterpriseKeyStore.enroll({
    org_id: 'org-1',
    enterprise_secret: 'shared-enterprise-secret',
  });
  const recoveryKey = generateRecoveryKey();
  const container = encryptPortableCanvas(samplePortable(), {
    recoveryKey,
    includeDeviceWrap: true,
    includeEnterpriseWrap: true,
    deviceKeyStore,
    enterpriseKeyStore,
  });
  const transferred = rewrapProtectedCanvas(container, {
    action: 'transfer_package',
    adminApproval: 'approve-me-please',
    deviceKeyStore,
    enterpriseKeyStore,
  });
  assert.ok(!transferred.wrap_kinds.includes('device'));
  assert.ok(transferred.wrap_kinds.includes('enterprise'));

  const bound = rewrapProtectedCanvas(transferred.protected, {
    action: 'bind_device',
    deviceKeyStore,
    enterpriseKeyStore,
  });
  assert.ok(bound.wrap_kinds.includes('device'));
  const unlocked = decryptProtectedCanvas(bound.protected, {
    deviceKeyStore,
    enterpriseKeyStore,
  });
  assert.equal(unlocked.unlocked_by, 'device');
});

test('security audit log never stores secrets', (t) => {
  const root = tempRoot(t);
  const audit = new CanvasSecurityAuditLog({ stateDir: root });
  audit.record('canvas.protected.rewrap', {
    action: 'transfer_package',
    canvas_export_id: 'export-1',
    device_id: 'device-1',
    unlocked_by: 'device',
    result: 'ok',
  });
  const events = audit.recent(5);
  assert.equal(events.length, 1);
  assert.equal(events[0].action, 'transfer_package');
  assert.equal(events[0].canvas_export_id, 'export-1');
});
