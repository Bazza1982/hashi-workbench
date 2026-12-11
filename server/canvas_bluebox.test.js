import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createCanvasBlueboxRouter } from './canvas/bluebox_routes.js';
import {
  CanvasBlueboxService,
  CanvasBlueboxStore,
} from './canvas/bluebox_store.js';
import { CanvasService } from './canvas/canvas_service.js';
import { CanvasEventPublisher } from './canvas/agent/event_publisher.js';
import { CanvasStore } from './canvas_store.js';
import { CanvasDeviceKeyStore } from './canvas_device_key.js';

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-bluebox-route-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const canvasService = new CanvasService({ store: new CanvasStore({ stateDir: root }) });
  let document = canvasService.create({ id: 'bluebox-canvas', title: 'Research' });
  for (const [requestId, node] of [
    ['group', {
      id: 'research-group',
      type: 'group',
      position: { x: 0, y: 0 },
      data: { title: 'Research loop', text: 'Review evidence.' },
    }],
    ['task', {
      id: 'review-task',
      type: 'task',
      parentId: 'research-group',
      position: { x: 40, y: 80 },
      data: { title: 'Review', text: 'Check primary sources', task_status: 'todo' },
    }],
  ]) {
    document = canvasService.apply('bluebox-canvas', {
      request_id: requestId,
      expected_revision: document.revision,
      command: { type: 'create_node', payload: { node } },
    }).document;
  }
  const records = [];
  const events = new CanvasEventPublisher();
  const blueboxService = new CanvasBlueboxService({
    store: new CanvasBlueboxStore({ root: path.join(root, 'blueboxes') }),
    canvasService,
    debugLog: { record(event, details) { records.push({ event, details }); } },
    events,
    deviceKeyStore: new CanvasDeviceKeyStore({ stateDir: root }),
  });
  const app = express();
  app.use(express.json());
  app.use('/api/canvas-blueboxes', createCanvasBlueboxRouter({ service: blueboxService }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    blueboxService,
    canvasService,
    document,
    records,
    events,
  };
}

test('Bluebox local API packages a Group and saves only explicit versions', async (t) => {
  const { base, blueboxService, canvasService, events, records } = await fixture(t);
  const packagedResponse = await fetch(`${base}/api/canvas-blueboxes/package`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operation_id: 'package-evidence',
      canvas_id: 'bluebox-canvas',
      scope: 'group',
      group_id: 'research-group',
      name: 'Private Evidence Name',
      purpose: 'Private evidence purpose',
      input_hint: 'Sources',
      output_hint: 'Reviewed evidence',
    }),
  });
  assert.equal(packagedResponse.status, 201);
  const packaged = await packagedResponse.json();
  assert.equal(packaged.version.version, 1);
  assert.match(packaged.bluebox.reference, /^bluebox:bluebox-.+@1$/);

  const packageRetryResponse = await fetch(`${base}/api/canvas-blueboxes/package`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operation_id: 'package-evidence',
      canvas_id: 'bluebox-canvas',
      scope: 'group',
      group_id: 'research-group',
      name: 'Private Evidence Name',
      purpose: 'Private evidence purpose',
      input_hint: 'Sources',
      output_hint: 'Reviewed evidence',
    }),
  });
  assert.equal(packageRetryResponse.status, 200);
  assert.equal((await packageRetryResponse.json()).idempotent, true);
  assert.equal(events.events.length, 1);

  const decorated = blueboxService.decorateDocument(
    canvasService.get('bluebox-canvas').document,
  );
  assert.equal(
    decorated.nodes.find((node) => node.id === 'research-group').data.bluebox.modified,
    false,
  );

  const latest = canvasService.get('bluebox-canvas').document;
  canvasService.apply('bluebox-canvas', {
    request_id: 'move-only',
    expected_revision: latest.revision,
    command: {
      type: 'move_nodes',
      payload: { positions: [{ id: 'review-task', position: { x: 500, y: 400 } }] },
    },
  });
  assert.equal(blueboxService.store.history(packaged.bluebox.id).versions.length, 1);

  const versionResponse = await fetch(
    `${base}/api/canvas-blueboxes/${encodeURIComponent(packaged.bluebox.reference)}/versions`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operation_id: 'explicit-version-2',
        name: 'Private Evidence Name',
        purpose: 'Private evidence purpose',
      }),
    },
  );
  assert.equal(versionResponse.status, 201);
  const version = await versionResponse.json();
  assert.equal(version.version.version, 2);
  assert.equal(version.version.semantic_changed, false);
  assert.equal(events.events.length, 2);
  assert.equal(events.events[1].bluebox_id, packaged.bluebox.id);
  assert.equal(events.events[1].version, 2);

  const historyResponse = await fetch(
    `${base}/api/canvas-blueboxes/${encodeURIComponent(packaged.bluebox.id)}?history=true`,
  );
  assert.equal(historyResponse.status, 200);
  assert.equal((await historyResponse.json()).versions.length, 2);
  assert.doesNotMatch(JSON.stringify(records), /Private Evidence Name|Private evidence purpose/);
});

test('Bluebox portable export previews and imports an editable copy atomically', async (t) => {
  const { base, canvasService } = await fixture(t);
  const packaged = await (await fetch(`${base}/api/canvas-blueboxes/package`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operation_id: 'portable-package',
      canvas_id: 'bluebox-canvas',
      scope: 'group',
      group_id: 'research-group',
      name: 'Portable Review',
      purpose: 'Reusable review intent',
    }),
  })).json();
  const exportedResponse = await fetch(
    `${base}/api/canvas-blueboxes/${encodeURIComponent(packaged.bluebox.reference)}/export`,
  );
  assert.equal(exportedResponse.status, 200);
  const exported = await exportedResponse.json();
  assert.equal(exported.portable.format, 'hashi-bluebox');
  assert.match(exported.filename, /\.hashi-bluebox\.json$/);
  assert.match(exported.portable.integrity.package_hash, /^[a-f0-9]{64}$/);

  const protectedResponse = await fetch(
    `${base}/api/canvas-blueboxes/${encodeURIComponent(packaged.bluebox.reference)}/export`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'protected' }),
    },
  );
  assert.equal(protectedResponse.status, 200);
  const protectedExport = await protectedResponse.json();
  assert.equal(protectedExport.protected.format, 'hashi-bluebox-protected');
  assert.match(protectedExport.filename, /\.hashibluebox$/);
  assert.ok(protectedExport.recovery_key);
  const protectedPreview = await (await fetch(`${base}/api/canvas-blueboxes/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ portable: protectedExport.protected, preview: true }),
  })).json();
  assert.equal(protectedPreview.protected, true);
  assert.equal(protectedPreview.unlocked_by, 'device');

  const previewResponse = await fetch(`${base}/api/canvas-blueboxes/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ portable: exported.portable, preview: true }),
  });
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json();
  assert.equal(preview.compatible, true);
  assert.deepEqual(preview.allowed_modes, ['insert', 'create']);
  assert.equal(preview.summary.node_count, 2);

  const target = canvasService.create({ id: 'bluebox-import-target', title: 'Target' });
  const importRequest = {
    portable: exported.portable,
    mode: 'insert',
    operation_id: 'portable-import-1',
    target_canvas_id: target.id,
    expected_revision: target.revision,
    insert_position: { x: 320, y: 180 },
  };
  const importedResponse = await fetch(`${base}/api/canvas-blueboxes/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(importRequest),
  });
  assert.equal(importedResponse.status, 200);
  const imported = await importedResponse.json();
  assert.equal(imported.document.revision, target.revision + 1);
  assert.equal(imported.imported_node_ids.length, 2);
  const root = imported.document.nodes.find((node) => node.id === imported.root_group_id);
  assert.equal(root.data.bluebox, undefined);
  assert.equal(root.data.bluebox_instance.reference, packaged.bluebox.reference);
  assert.equal(root.data.bluebox_instance.import_id, 'portable-import-1');

  const retryResponse = await fetch(`${base}/api/canvas-blueboxes/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...importRequest,
      expected_revision: imported.document.revision,
    }),
  });
  assert.equal(retryResponse.status, 200);
  assert.equal((await retryResponse.json()).idempotent, true);

  const tampered = structuredClone(exported.portable);
  tampered.bluebox.name = 'Tampered';
  const tamperedResponse = await fetch(`${base}/api/canvas-blueboxes/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ portable: tampered, preview: true }),
  });
  assert.equal(tamperedResponse.status, 409);
  assert.equal((await tamperedResponse.json()).error_code, 'bluebox_portable_integrity_failed');
});

test('whole-Canvas Bluebox import creates a detached Canvas with origin identity', async (t) => {
  const { base } = await fixture(t);
  const packaged = await (await fetch(`${base}/api/canvas-blueboxes/package`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operation_id: 'whole-package',
      canvas_id: 'bluebox-canvas',
      scope: 'whole',
      name: 'Whole Research',
    }),
  })).json();
  const exported = await (await fetch(
    `${base}/api/canvas-blueboxes/${encodeURIComponent(packaged.bluebox.reference)}/export`,
  )).json();
  const response = await fetch(`${base}/api/canvas-blueboxes/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      portable: exported.portable,
      mode: 'create',
      operation_id: 'whole-import-1',
      title: 'Imported whole research',
    }),
  });
  const imported = await response.json();
  assert.equal(response.status, 201, JSON.stringify(imported));
  assert.equal(imported.document.title, 'Imported whole research');
  assert.equal(imported.document.bluebox_origin.reference, packaged.bluebox.reference);
  assert.equal(imported.document.nodes.length, 2);
});
