import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  applyCanvasCommand,
  createCanvasDocument,
  CanvasStoreError,
} from './canvas_store.js';
import { CanvasDeviceKeyStore } from './canvas_device_key.js';
import { encodePortableCanvas } from './canvas_portable.js';
import { encodePortableBluebox } from './canvas/bluebox_portable.js';
import {
  BLUEBOX_PROTECTED_FORMAT,
  decryptProtectedBluebox,
  decryptProtectedCanvas,
  encryptPortableBluebox,
  encryptPortableCanvas,
  generateRecoveryKey,
  prepareAnyPortableImport,
  PROTECTED_FORMAT,
} from './canvas_protected.js';

function sampleDocument() {
  let document = createCanvasDocument('default', 'Secret board', '2026-07-25T00:00:00Z');
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: {
      node: {
        id: 'note-1',
        type: 'note',
        position: { x: 1, y: 2 },
        data: { title: 'Secret', text: 'classified body' },
      },
    },
  }, '2026-07-25T00:00:01Z');
  return document;
}

function tempDeviceStore(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-device-kek-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  return new CanvasDeviceKeyStore({ stateDir: root });
}

test('protected encrypt/decrypt round-trips with device wrap', (t) => {
  const deviceKeyStore = tempDeviceStore(t);
  const portable = encodePortableCanvas(sampleDocument(), {
    exportedAt: '2026-07-25T01:00:00Z',
  });
  const recoveryKey = generateRecoveryKey();
  const container = encryptPortableCanvas(portable, {
    recoveryKey,
    deviceKeyStore,
    recoveryHint: 'office-safe',
  });

  assert.equal(container.format, PROTECTED_FORMAT);
  assert.equal(container.magic, 'HASHICANVAS');
  assert.ok(container.crypto.wraps.some((wrap) => wrap.kind === 'device'));
  assert.ok(container.crypto.wraps.some((wrap) => wrap.kind === 'recovery'));
  assert.equal(container.recovery_hint.hint, 'office-safe');
  assert.doesNotMatch(JSON.stringify(container), /classified body/);
  assert.doesNotMatch(JSON.stringify(container), new RegExp(recoveryKey));

  const decrypted = decryptProtectedCanvas(container, { deviceKeyStore });
  assert.equal(decrypted.unlocked_by, 'device');
  assert.equal(decrypted.portable.nodes[0].data.text, 'classified body');
});

test('protected Bluebox encrypt/decrypt keeps the portable identity intact', (t) => {
  const deviceKeyStore = tempDeviceStore(t);
  const portable = encodePortableBluebox({
    schema: 'hashi_canvas_bluebox/v1',
    bluebox_id: 'bluebox-protected-test',
    version: 3,
    reference: 'bluebox:bluebox-protected-test@3',
    name: 'Protected review',
    purpose: 'Keep the meaning portable.',
    input_hint: '',
    output_hint: '',
    semantic_hash: 'a'.repeat(64),
    semantic_changed: true,
    fragment: {
      scope: 'whole',
      canvas_title: 'Protected review',
      nodes: [{
        id: 'note-1',
        type: 'note',
        position: { x: 0, y: 0 },
        data: { title: 'Intent', text: 'private bluebox meaning' },
      }],
      edges: [],
    },
    note: '',
    saved_at: '2026-08-09T00:00:00.000Z',
  });
  const recoveryKey = generateRecoveryKey();
  const protectedBluebox = encryptPortableBluebox(portable, {
    recoveryKey,
    deviceKeyStore,
  });
  assert.equal(protectedBluebox.format, BLUEBOX_PROTECTED_FORMAT);
  assert.equal(protectedBluebox.magic, 'HASHIBLUEBOX');
  assert.doesNotMatch(JSON.stringify(protectedBluebox), /private bluebox meaning/);

  const decrypted = decryptProtectedBluebox(protectedBluebox, { deviceKeyStore });
  assert.equal(decrypted.unlocked_by, 'device');
  assert.equal(decrypted.portable.bluebox.reference, 'bluebox:bluebox-protected-test@3');
  assert.equal(decrypted.portable.bluebox.fragment.nodes[0].data.text, 'private bluebox meaning');
});

test('protected decrypt accepts recovery key on another device store', (t) => {
  const deviceA = tempDeviceStore(t);
  const deviceB = tempDeviceStore(t);
  const portable = encodePortableCanvas(sampleDocument(), {
    exportedAt: '2026-07-25T01:00:00Z',
  });
  const recoveryKey = generateRecoveryKey();
  const container = encryptPortableCanvas(portable, {
    recoveryKey,
    deviceKeyStore: deviceA,
  });

  assert.throws(
    () => decryptProtectedCanvas(container, { deviceKeyStore: deviceB }),
    (error) => error instanceof CanvasStoreError && error.code === 'canvas_recovery_key_required',
  );

  const decrypted = decryptProtectedCanvas(container, {
    deviceKeyStore: deviceB,
    recoveryKey,
  });
  assert.equal(decrypted.unlocked_by, 'recovery');
  assert.equal(decrypted.portable.title, 'Secret board');
});

test('protected decrypt rejects wrong recovery key and tampered tag', (t) => {
  const deviceKeyStore = tempDeviceStore(t);
  const portable = encodePortableCanvas(sampleDocument(), {
    exportedAt: '2026-07-25T01:00:00Z',
  });
  const recoveryKey = generateRecoveryKey();
  const container = encryptPortableCanvas(portable, {
    recoveryKey,
    includeDeviceWrap: false,
    deviceKeyStore,
  });

  assert.throws(
    () => decryptProtectedCanvas(container, {
      deviceKeyStore,
      recoveryKey: `${recoveryKey}x`,
    }),
    (error) => error instanceof CanvasStoreError && error.code === 'canvas_recovery_key_invalid',
  );

  const tampered = {
    ...container,
    tag_b64: Buffer.from('00000000000000000000000000000000', 'hex').toString('base64'),
  };
  assert.throws(
    () => decryptProtectedCanvas(tampered, { deviceKeyStore, recoveryKey }),
    (error) => error instanceof CanvasStoreError && (
      error.code === 'canvas_protected_decrypt_failed'
      || error.code === 'canvas_recovery_key_invalid'
    ),
  );
});

test('protected decrypt rejects AAD header relocation', (t) => {
  const deviceKeyStore = tempDeviceStore(t);
  const portable = encodePortableCanvas(sampleDocument(), {
    exportedAt: '2026-07-25T01:00:00Z',
  });
  const recoveryKey = generateRecoveryKey();
  const container = encryptPortableCanvas(portable, {
    recoveryKey,
    deviceKeyStore,
    canvasExportId: 'export-aaa',
  });
  const relocated = {
    ...container,
    canvas_export_id: 'export-bbb',
    aad: {
      ...container.aad,
      canvas_export_id: 'export-bbb',
    },
  };
  assert.throws(
    () => decryptProtectedCanvas(relocated, { deviceKeyStore }),
    CanvasStoreError,
  );
});

test('prepareAnyPortableImport handles public and protected sources', (t) => {
  const deviceKeyStore = tempDeviceStore(t);
  const portable = encodePortableCanvas(sampleDocument(), {
    exportedAt: '2026-07-25T01:00:00Z',
  });
  const publicPrepared = prepareAnyPortableImport(portable, { deviceKeyStore });
  assert.equal(publicPrepared.protected, false);
  assert.equal(publicPrepared.summary.node_count, 1);

  const recoveryKey = generateRecoveryKey();
  const container = encryptPortableCanvas(portable, { recoveryKey, deviceKeyStore });
  const protectedPrepared = prepareAnyPortableImport(container, { deviceKeyStore });
  assert.equal(protectedPrepared.protected, true);
  assert.equal(protectedPrepared.unlocked_by, 'device');
  assert.equal(protectedPrepared.document.nodes[0].data.text, 'classified body');
});
