import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  applyCanvasCommand,
  CANVAS_LIMITS,
  CanvasStore,
  CanvasStoreError,
  collectIntentHygiene,
  createCanvasDocument,
  normalizeCanvasDocument,
  resolveDeliveryItems,
  serializeCanvasContext,
  serializeIntentBrief,
  validateCanvasId,
} from './canvas_store.js';
import { defaultApprovalPolicy } from '../shared/canvas_approval_contract.js';
import {
  emptyCanvasHistory,
  normalizeCanvasHistory,
  publicCanvasHistory,
  trimCanvasHistory,
} from './canvas/canvas_history.js';

function temporaryStore(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-canvas-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  let tick = 0;
  return {
    root,
    store: new CanvasStore({
      stateDir: root,
      now: () => `2026-07-22T12:00:${String(tick++).padStart(2, '0')}Z`,
    }),
  };
}

function note(id = 'note-1', text = 'A private working note') {
  return {
    id,
    type: 'note',
    position: { x: 10, y: 20 },
    data: { title: 'Note', text },
  };
}

function group(id = 'group-1') {
  return {
    id,
    type: 'group',
    position: { x: 100, y: 80 },
    data: { title: 'Group', collapsed: false },
  };
}

function hal(id = 'hal-1', text = 'if @agent_any #turn_finish then @lily $prompt "hi".') {
  return {
    id,
    type: 'hal',
    position: { x: 10, y: 20 },
    data: {
      title: 'HAL automation',
      text,
      hal_rule_id: 'hl123',
      hal_revision: 2,
    },
  };
}

test('HAL node scripts survive save, reload, undo/redo and re-serialization', (t) => {
  const script = 'if @agent_any #turn_finish then @lily $prompt "hi".\nif #system_idle then @lily $prompt "idle".';
  const { store } = temporaryStore(t);
  let document = createCanvasDocument('default');
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: { node: hal('hal-1', script) },
  });
  assert.equal(document.nodes[0].data.text, script);
  assert.equal(document.nodes[0].data.hal_rule_id, 'hl123');
  assert.equal(document.nodes[0].data.hal_revision, 2);

  // Durable save + reload keeps the exact script and rule association.
  const created = store.createFromDocument(document);
  const reloaded = store.get(created.id);
  assert.equal(reloaded.document.nodes[0].data.text, script);
  assert.equal(reloaded.document.nodes[0].data.hal_rule_id, 'hl123');

  // Store-level undo/redo round-trips the script bytes.
  let current = reloaded.document;
  const editResult = store.apply(created.id, {
    request_id: 'req-hal-1',
    expected_revision: current.revision,
    command: {
      type: 'update_node',
      payload: { node_id: 'hal-1', patch: { data: { text: `${script}\nif @lily@hashi4 #turn_error then @bob $prompt "check".` } } },
    },
  });
  assert.match(editResult.document.nodes[0].data.text, /#turn_error/);
  const undone = store.undo(created.id, { request_id: 'req-hal-undo', expected_revision: editResult.document.revision });
  assert.equal(undone.document.nodes[0].data.text, script);
  const redone = store.redo(created.id, { request_id: 'req-hal-redo', expected_revision: undone.document.revision });
  assert.match(redone.document.nodes[0].data.text, /#turn_error/);

  // Context serialization includes the HAL script for the agent.
  const context = serializeCanvasContext(redone.document, [{ node_id: 'hal-1', mode: 'full' }]);
  assert.match(context, /#turn_finish/);
});

test('HAL node records target instance identity and migration bookkeeping', (t) => {
  const { store } = temporaryStore(t);
  const node = hal('hal-1');
  node.data.hal_instance_id = 'HASHI-TEST';
  node.data.hal_migrated_hea = { 'hea-rule-a': 'hal-draft-a' };
  let document = applyCanvasCommand(createCanvasDocument('default'), {
    type: 'create_node',
    payload: { node },
  });
  assert.equal(document.nodes[0].data.hal_instance_id, 'HASHI-TEST');
  assert.deepEqual(document.nodes[0].data.hal_migrated_hea, { 'hea-rule-a': 'hal-draft-a' });

  const created = store.createFromDocument(document);
  const reloaded = store.get(created.id);
  assert.equal(reloaded.document.nodes[0].data.hal_instance_id, 'HASHI-TEST');
  assert.deepEqual(reloaded.document.nodes[0].data.hal_migrated_hea, { 'hea-rule-a': 'hal-draft-a' });
});

test('canvas ids reject traversal and unsafe names', () => {
  assert.equal(validateCanvasId('canvas_01-safe'), 'canvas_01-safe');
  assert.throws(() => validateCanvasId('../escape'), CanvasStoreError);
  assert.throws(() => validateCanvasId('bad/name'), CanvasStoreError);
  assert.throws(() => applyCanvasCommand(createCanvasDocument('default'), {
    type: 'create_node',
    payload: {
      node: {
        id: 'artefact-1',
        type: 'artefact',
        position: { x: 0, y: 0 },
        data: { title: 'Unsafe', artefact_id: '../private/file.txt' },
      },
    },
  }), (error) => error.code === 'canvas_invalid');
});

test('canvas commands preserve schema and reject dangling edges', () => {
  let document = createCanvasDocument('default', 'My canvas', '2026-07-22T12:00:00Z');
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: { node: note() },
  }, '2026-07-22T12:00:01Z');
  assert.equal(document.revision, 1);
  assert.equal(document.nodes[0].data.text, 'A private working note');

  assert.throws(() => applyCanvasCommand(document, {
    type: 'create_edge',
    payload: {
      edge: { id: 'edge-1', source: 'note-1', target: 'missing', relation: 'related' },
    },
  }), /missing node/);
});

test('group membership is atomic and preserves explicit relative or absolute positions', () => {
  let document = createCanvasDocument('default');
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: { node: group() },
  });
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: { node: note() },
  });
  document = applyCanvasCommand(document, {
    type: 'reparent_nodes',
    payload: {
      items: [{
        node_id: 'note-1',
        parent_id: 'group-1',
        position: { x: 25, y: 35 },
      }],
    },
  });
  assert.equal(document.nodes.find((node) => node.id === 'note-1').parentId, 'group-1');
  assert.deepEqual(
    document.nodes.find((node) => node.id === 'note-1').position,
    { x: 25, y: 35 },
  );

  document = applyCanvasCommand(document, {
    type: 'reparent_nodes',
    payload: {
      items: [{
        node_id: 'note-1',
        parent_id: null,
        position: { x: 125, y: 115 },
      }],
    },
  });
  assert.equal('parentId' in document.nodes.find((node) => node.id === 'note-1'), false);
  assert.deepEqual(
    document.nodes.find((node) => node.id === 'note-1').position,
    { x: 125, y: 115 },
  );

  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: { node: group('group-2') },
  });
  assert.throws(() => applyCanvasCommand(document, {
    type: 'reparent_nodes',
    payload: {
      items: [{
        node_id: 'group-2',
        parent_id: 'group-1',
        position: { x: 10, y: 10 },
      }],
    },
  }), (error) => error.code === 'canvas_group_invalid' && error.status === 409);
});

test('group layout dimensions are bounded, persisted, and isolated from content nodes', () => {
  const document = normalizeCanvasDocument({
    ...createCanvasDocument('group-layout'),
    nodes: [{
      ...group(),
      data: {
        ...group().data,
        layout_width: 680,
        layout_height: 952,
      },
    }, {
      ...note(),
      data: {
        ...note().data,
        layout_width: 999,
        layout_height: 999,
      },
    }],
  });
  assert.equal(document.nodes[0].data.layout_width, 680);
  assert.equal(document.nodes[0].data.layout_height, 952);
  assert.equal('layout_width' in document.nodes[1].data, false);
  assert.equal('layout_height' in document.nodes[1].data, false);
  assert.throws(() => normalizeCanvasDocument({
    ...createCanvasDocument('invalid-group-layout'),
    nodes: [{
      ...group(),
      data: { ...group().data, layout_width: 0 },
    }],
  }), (error) => error.code === 'canvas_invalid');
});

test('dissolving a group keeps its members and restore_group provides lossless undo', () => {
  let document = createCanvasDocument('default');
  const groupNode = group();
  const childNode = {
    ...note(),
    parentId: 'group-1',
    position: { x: 20, y: 30 },
  };
  const groupEdge = {
    id: 'edge-group-note',
    source: 'group-1',
    target: 'note-1',
    relation: 'related',
  };
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: { node: groupNode },
  });
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: { node: childNode },
  });
  document = applyCanvasCommand(document, {
    type: 'create_edge',
    payload: { edge: groupEdge },
  });

  assert.throws(() => applyCanvasCommand(document, {
    type: 'delete_nodes',
    payload: { node_ids: ['group-1'] },
  }), (error) => error.code === 'canvas_group_not_empty' && error.status === 409);

  const dissolved = applyCanvasCommand(document, {
    type: 'dissolve_group',
    payload: { group_id: 'group-1' },
  });
  assert.equal(dissolved.nodes.some((node) => node.id === 'group-1'), false);
  assert.equal(dissolved.edges.length, 0);
  assert.deepEqual(dissolved.nodes[0].position, { x: 120, y: 110 });
  assert.equal('parentId' in dissolved.nodes[0], false);

  const restored = applyCanvasCommand(dissolved, {
    type: 'restore_group',
    payload: {
      group: groupNode,
      children: [childNode],
      edges: [groupEdge],
    },
  });
  assert.deepEqual(restored.nodes.find((node) => node.id === 'group-1'), groupNode);
  assert.deepEqual(restored.nodes.find((node) => node.id === 'note-1'), childNode);
  assert.deepEqual(restored.edges, [groupEdge]);
});

test('documents reject dangling, non-group, and nested parent relationships', () => {
  const base = createCanvasDocument('default');
  assert.throws(() => normalizeCanvasDocument({
    ...base,
    nodes: [{ ...note(), parentId: 'missing-group' }],
  }), (error) => error.code === 'canvas_corrupt');
  assert.throws(() => normalizeCanvasDocument({
    ...base,
    nodes: [note('parent-note'), { ...note('child-note'), parentId: 'parent-note' }],
  }), (error) => error.code === 'canvas_corrupt');
  assert.throws(() => normalizeCanvasDocument({
    ...base,
    nodes: [group(), { ...group('group-2'), parentId: 'group-1' }],
  }), (error) => error.code === 'canvas_corrupt');
});

test('F99: saveEnvelope enforces the whole-envelope budget before writing', (t) => {
  const { root, store } = temporaryStore(t);
  const envelope = store.emptyEnvelope('default');
  // The document itself is small; the history/request/delivery bulk pushes the
  // pretty-printed envelope past the read limit that parseEnvelope enforces.
  envelope.overflow = 'x'.repeat(CANVAS_LIMITS.envelopeBytes);
  assert.throws(() => store.saveEnvelope('default', envelope), (error) => (
    error instanceof CanvasStoreError
    && error.code === 'canvas_limit_exceeded'
    && error.status === 413
    && error.details.maximum_bytes === CANVAS_LIMITS.envelopeBytes
  ));
  // A rejected envelope never touches the disk, so nothing becomes unreadable.
  assert.equal(fs.existsSync(path.join(root, 'canvases', 'default.json')), false);
  assert.deepEqual(store.list(), []);
});

test('F71: history byte-budget eviction is surfaced instead of silently lost', () => {
  const trimmed = trimCanvasHistory({
    schema_version: 1,
    undo: [{ history_id: 'h1', command_type: 'old', at: '', document: 'x'.repeat(7 * 1024 * 1024) }],
    redo: [],
  });
  assert.equal(trimmed.undo.length, 0);
  assert.equal(trimmed.truncated, true);
  assert.equal(publicCanvasHistory(trimmed).truncated, true);
  assert.equal(publicCanvasHistory(emptyCanvasHistory()).truncated, false);
  // F71: the persisted marker survives normalization.
  assert.equal(normalizeCanvasHistory(trimmed, normalizeCanvasDocument).truncated, true);
});

test('F126: an unreadable canvas stays visible in the listing', (t) => {
  const { root, store } = temporaryStore(t);
  fs.mkdirSync(path.join(root, 'canvases'), { recursive: true });
  fs.writeFileSync(path.join(root, 'canvases', 'broken.json'), '{ not json');
  const listed = store.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, 'broken');
  assert.equal(listed[0].unreadable, true);
  assert.equal(listed[0].error_code, 'canvas_corrupt');
});

test('F70: the canvas import cap covers a Base64-protected maximum document', () => {
  assert.ok(CANVAS_LIMITS.portableImportBytes >= Math.ceil(CANVAS_LIMITS.documentBytes * 4 / 3));
  assert.ok(CANVAS_LIMITS.portableImportBytes <= CANVAS_LIMITS.envelopeBytes);
});

test('schema v1 canvases migrate to the current schema while artefact handles retain version metadata', () => {
  const legacy = createCanvasDocument('default');
  legacy.schema_version = 1;
  legacy.nodes.push({
    id: 'artefact-versioned',
    type: 'artefact',
    position: { x: 10, y: 20 },
    data: {
      title: 'Quarterly model',
      artefact_id: 'art-123',
      artefact_type: 'kasumi.nexcel',
      provider_id: 'kasumi',
      artefact_revision: 7,
      access: 'edit',
      capabilities: ['read', 'edit', 'agent-context'],
      source_artefact_ids: ['art-source'],
      preview_text: 'Revenue · Cost',
      display_mode: 'preview',
      selection: { kind: 'range', sheet: 'Sheet1', range: 'A1:B4' },
    },
  });
  const context = serializeCanvasContext(legacy, ['artefact-versioned']);
  assert.match(context, /Type: kasumi\.nexcel/u);
  assert.match(context, /Revision: 7/u);
  assert.match(context, /Selection: \{"kind":"range","sheet":"Sheet1","range":"A1:B4"\}/u);
});

test('Canvas persists Preview V1 metadata and serialises its semantic summary', () => {
  let document = createCanvasDocument('default');
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: {
      node: {
        id: 'artefact-preview-v1',
        type: 'artefact',
        position: { x: 10, y: 20 },
        data: {
          title: 'Customer interview',
          artefact_id: 'art-customer-interview',
          artefact_type: 'hashi.transcript',
          artefact_revision: 2,
          preview_text: 'Legacy compatibility text',
          preview: {
            schema_version: 1,
            kind: 'transcript',
            status: 'ready',
            title: 'Customer interview',
            summary: 'Customers want quicker previews.',
            excerpt: 'The first participant described their workflow.',
            language: 'en-AU',
            quality: 'formal',
            duration_seconds: 91,
          },
        },
      },
    },
  });

  assert.equal(document.nodes[0].data.preview.revision, 2);
  assert.equal(document.nodes[0].data.preview.kind, 'transcript');
  const context = serializeCanvasContext(document, ['artefact-preview-v1']);
  assert.match(context, /Preview: Customers want quicker previews\./u);
  assert.doesNotMatch(context, /Legacy compatibility text/u);
});

test('Canvas rejects malformed Preview V1 metadata while retaining legacy preview text', () => {
  const legacy = createCanvasDocument('default');
  legacy.nodes.push({
    id: 'artefact-legacy-preview',
    type: 'artefact',
    position: { x: 0, y: 0 },
    data: {
      title: 'Legacy resource',
      artefact_id: 'art-legacy-preview',
      preview_text: 'Still readable.',
    },
  });
  assert.equal(
    normalizeCanvasDocument(legacy).nodes[0].data.preview_text,
    'Still readable.',
  );
  assert.throws(() => normalizeCanvasDocument({
    ...legacy,
    nodes: [{
      ...legacy.nodes[0],
      data: {
        ...legacy.nodes[0].data,
        preview: {
          schema_version: 1,
          kind: 'image',
          title: 'Unsafe',
          thumbnail_ref: '../private.png',
        },
      },
    }],
  }), (error) => error.code === 'canvas_invalid');
});

test('task state and delivery revisions are strictly validated', (t) => {
  assert.throws(() => applyCanvasCommand(createCanvasDocument('default'), {
    type: 'create_node',
    payload: {
      node: {
        id: 'task-1',
        type: 'task',
        position: { x: 0, y: 0 },
        data: { title: 'Task', task_status: 'invented' },
      },
    },
  }), (error) => error.code === 'canvas_invalid');

  const { store } = temporaryStore(t);
  store.create({ id: 'default', title: 'Canvas' });
  const document = store.apply('default', {
    request_id: 'seed-delivery-node',
    expected_revision: 0,
    command: { type: 'create_node', payload: { node: note() } },
  }).document;
  assert.throws(() => store.beginDelivery('default', {
    request_id: 'delivery-invalid-revision',
    expected_revision: 'not-a-revision',
    agent_id: 'zelda',
    node_ids: [document.nodes[0].id],
  }), (error) => error.code === 'canvas_invalid');
});

test('message snapshots are immutable while edge relations remain editable', () => {
  let document = createCanvasDocument('default');
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: {
      node: {
        id: 'message-1',
        type: 'message',
        position: { x: 0, y: 0 },
        data: { title: 'Snapshot', text: 'Original' },
      },
    },
  });
  document = applyCanvasCommand(document, {
    type: 'create_node', payload: { node: note('note-2', 'Related') },
  });
  document = applyCanvasCommand(document, {
    type: 'create_edge',
    payload: { edge: { id: 'edge-1', source: 'message-1', target: 'note-2', relation: 'related' } },
  });
  assert.throws(() => applyCanvasCommand(document, {
    type: 'update_node',
    payload: { node_id: 'message-1', patch: { data: { text: 'Changed' } } },
  }), (error) => error.code === 'canvas_immutable');
  const updated = applyCanvasCommand(document, {
    type: 'update_edge', payload: { edge_id: 'edge-1', relation: 'depends_on' },
  });
  assert.equal(updated.edges[0].relation, 'depends_on');
});

test('store writes atomically, deduplicates requests, and protects revisions', (t) => {
  const { root, store } = temporaryStore(t);
  store.create({ id: 'default', title: 'Canvas' });
  const request = {
    request_id: 'req-1',
    expected_revision: 0,
    command: { type: 'create_node', payload: { node: note() } },
  };
  const first = store.apply('default', request);
  assert.equal(first.document.revision, 1);
  assert.equal(first.idempotent, false);

  const repeated = store.apply('default', request);
  assert.equal(repeated.document.revision, 1);
  assert.equal(repeated.idempotent, true);

  assert.throws(() => store.apply('default', {
    ...request,
    command: {
      type: 'rename_canvas',
      payload: { title: 'Different command' },
    },
  }), (error) => error.code === 'canvas_idempotency_conflict');

  assert.throws(() => store.apply('default', {
    ...request,
    request_id: 'req-2',
  }), (error) => error.code === 'canvas_revision_conflict' && error.status === 409);

  const stored = path.join(root, 'canvases', 'default.json');
  assert.equal(fs.existsSync(stored), true);
  if (process.platform !== 'win32') assert.equal(fs.statSync(stored).mode & 0o777, 0o600);
});

test('store recovers the last known good envelope after primary corruption', (t) => {
  const { root, store } = temporaryStore(t);
  store.create({ id: 'default', title: 'Canvas' });
  store.apply('default', {
    request_id: 'req-1',
    expected_revision: 0,
    command: { type: 'create_node', payload: { node: note() } },
  });
  store.apply('default', {
    request_id: 'req-2',
    expected_revision: 1,
    command: {
      type: 'update_node',
      payload: { node_id: 'note-1', patch: { data: { text: 'Updated' } } },
    },
  });

  fs.writeFileSync(path.join(root, 'canvases', 'default.json'), '{broken', 'utf8');
  const recovered = store.get('default');
  assert.equal(recovered.recovered, true);
  assert.equal(recovered.document.revision, 1);
  assert.equal(recovered.document.nodes[0].data.text, 'A private working note');
});

test('storage failures surface without replacing the authoritative document', (t) => {
  const { root, store } = temporaryStore(t);
  store.create({ id: 'default', title: 'Canvas' });
  const failingStore = new CanvasStore({
    stateDir: root,
    writeFile: () => { throw new Error('simulated write failure'); },
  });
  assert.throws(() => failingStore.apply('default', {
    request_id: 'req-write-failure',
    expected_revision: 0,
    command: { type: 'create_node', payload: { node: note() } },
  }), /simulated write failure/);
  assert.equal(store.get('default').document.revision, 0);
  assert.equal(store.get('default').document.nodes.length, 0);
});

test('conflict recovery can save a validated independent copy', (t) => {
  const { store } = temporaryStore(t);
  store.create({ id: 'default', title: 'Canvas' });
  const source = store.apply('default', {
    request_id: 'req-copy-source',
    expected_revision: 0,
    command: { type: 'create_node', payload: { node: {
      id: 'source-hal', type: 'hal', position: { x: 20, y: 30 },
      data: {
        title: 'User title', text: 'User-edited HAL script',
        hal_rule_id: 'hal-source', hal_revision: 7, hal_instance_id: 'HASHI5',
        hal_migrated_hea: { 'old-rule': 'hal-source' },
      },
    } } },
  }).document;
  const copy = store.createCopy(source, { title: 'Recovered copy' });
  assert.notEqual(copy.id, source.id);
  assert.equal(copy.title, 'Recovered copy');
  assert.equal(copy.revision, 0);
  assert.equal(copy.nodes[0].data.text, source.nodes[0].data.text);
  const copied = store.get(copy.id).document.nodes[0];
  assert.equal(copied.data.title, 'User title');
  assert.deepEqual(copied.position, source.nodes[0].position);
  assert.equal(copied.data.hal_rule_id, undefined);
  assert.equal(copied.data.hal_revision, undefined);
  assert.equal(copied.data.hal_instance_id, undefined);
  assert.equal(copied.data.hal_migrated_hea, undefined);
  assert.deepEqual(store.get('default').document, source);
});

test('copying a canvas clears approval requests, decisions, dispatches, and history', (t) => {
  const { store } = temporaryStore(t);
  const source = createCanvasDocument('approval-source', 'Approval source');
  source.nodes = [{
    id: 'release-gate',
    type: 'approval',
    position: { x: 80, y: 80 },
    data: {
      title: 'Release approval',
      approval_question: 'May this release proceed?',
      approval_policy: defaultApprovalPolicy(),
      approval_request: {
        request_id: 'approval-request-1',
        revision: 1,
        proposal_hash: 'a'.repeat(64),
        question: 'May this release proceed?',
        summary: 'The release candidate is ready.',
        proposed_action: 'Publish the release.',
        risk_summary: 'Unexpected regression.',
        evidence_node_ids: [],
        requested_by: {
          principal_type: 'human',
          principal_id: 'local-owner',
        },
        requested_at: '2026-07-30T00:00:00.000Z',
      },
      approval_decisions: [{
        decision_id: 'approval-decision-1',
        request_id: 'approval-request-1',
        request_revision: 1,
        proposal_hash: 'a'.repeat(64),
        approver_slot_id: 'human-owner',
        principal: {
          principal_type: 'human',
          principal_id: 'local-owner',
        },
        outcome: 'approve',
        rationale: 'Reviewed.',
        decided_at: '2026-07-30T00:01:00.000Z',
      }],
      approval_dispatches: [],
      approval_history: [],
      approval_status: 'approved',
    },
  }];
  const copy = store.createCopy(source, { title: 'Approval copy' });
  const gate = copy.nodes[0];
  assert.equal(gate.type, 'approval');
  assert.equal(gate.data.approval_question, 'May this release proceed?');
  assert.equal(gate.data.approval_status, 'ready');
  assert.equal('approval_request' in gate.data, false);
  assert.deepEqual(gate.data.approval_decisions, []);
  assert.deepEqual(gate.data.approval_dispatches, []);
  assert.deepEqual(gate.data.approval_history, []);
});

test('createFromDocument is atomic and clears approval runtime', (t) => {
  const { root, store } = temporaryStore(t);
  const document = {
    ...createCanvasDocument('agent-canvas', 'Agent canvas', '2026-07-22T12:00:00Z'),
    nodes: [{
      id: 'approval-1',
      type: 'approval',
      position: { x: 0, y: 0 },
      data: {
        title: 'Approve',
        approval_question: 'Proceed?',
        approval_policy: defaultApprovalPolicy(),
        approval_request: {
          request_id: 'request-1',
          revision: 1,
          proposal_hash: 'a'.repeat(64),
          question: 'Proceed?',
          summary: 'Private summary',
          proposed_action: 'Private action',
          risk_summary: 'Private risk',
          evidence_node_ids: [],
          requested_at: '2026-07-22T12:00:00Z',
          requested_by: {
            principal_type: 'agent',
            principal_id: 'requester',
          },
        },
      },
    }],
  };
  const created = store.createFromDocument(document);
  assert.equal(created.revision, 1);
  assert.equal(created.nodes[0].data.approval_request, undefined);

  const failing = new CanvasStore({
    stateDir: root,
    writeFile: () => {
      throw new Error('simulated write failure');
    },
  });
  assert.throws(
    () => failing.createFromDocument({
      ...createCanvasDocument('failed-agent-canvas'),
      nodes: [note()],
    }),
    /simulated write failure/,
  );
  assert.equal(
    fs.existsSync(path.join(root, 'canvases', 'failed-agent-canvas.json')),
    false,
  );
});

test('commitDocument preserves runtime ledgers and applies one revision', (t) => {
  const { store } = temporaryStore(t);
  const created = store.create({ id: 'transaction-canvas', title: 'Transaction' });
  const withNode = store.apply('transaction-canvas', {
    request_id: 'initial-note',
    expected_revision: created.revision,
    command: { type: 'create_node', payload: { node: note() } },
  }).document;
  const begun = store.beginDelivery('transaction-canvas', {
    request_id: 'delivery-1',
    expected_revision: withNode.revision,
    agent_id: 'akane',
    node_ids: ['note-1'],
    instruction: 'Review',
  });
  const target = normalizeCanvasDocument({
    ...begun.document,
    title: 'Compiled target',
    nodes: [
      ...begun.document.nodes,
      note('note-2', 'Another private note'),
    ],
  });
  const committed = store.commitDocument('transaction-canvas', target, {
    expected_revision: begun.document.revision,
    request_id: 'proposal-apply-1',
    request_hash: 'b'.repeat(64),
  });
  assert.equal(committed.document.revision, begun.document.revision + 1);
  assert.equal(committed.document.nodes.length, 2);
  assert.equal(
    store.loadEnvelope('transaction-canvas').envelope.deliveries.length,
    1,
  );
  assert.ok(
    store.loadEnvelope('transaction-canvas').envelope.recent_requests
      .some((entry) => entry.request_id === 'initial-note'),
  );

  const retried = store.commitDocument('transaction-canvas', target, {
    expected_revision: begun.document.revision,
    request_id: 'proposal-apply-1',
    request_hash: 'b'.repeat(64),
  });
  assert.equal(retried.idempotent, true);
  assert.equal(retried.receipt_revision, committed.document.revision);
});

test('delivery ledger never resends an existing request and survives reload', (t) => {
  const { root, store } = temporaryStore(t);
  store.create({ id: 'default', title: 'Canvas' });
  const document = store.apply('default', {
    request_id: 'req-1',
    expected_revision: 0,
    command: { type: 'create_node', payload: { node: note() } },
  }).document;
  const first = store.beginDelivery('default', {
    request_id: 'delivery-1',
    expected_revision: document.revision,
    agent_id: 'zelda',
    node_ids: ['note-1'],
  });
  assert.equal(first.existing, false);
  assert.equal(first.delivery.status, 'pending');
  assert.equal(first.delivery.items[0].mode, 'full');
  assert.match(first.delivery.node_hashes[0].sha256, /^[a-f0-9]{64}$/);

  const reloaded = new CanvasStore({ stateDir: root });
  const repeated = reloaded.beginDelivery('default', {
    request_id: 'delivery-1',
    expected_revision: document.revision,
    agent_id: 'zelda',
    node_ids: ['note-1'],
  });
  assert.equal(repeated.existing, true);
  assert.equal(repeated.delivery.status, 'pending');

  assert.throws(() => reloaded.beginDelivery('default', {
    request_id: 'delivery-1',
    expected_revision: document.revision,
    agent_id: 'zelda',
    node_ids: ['note-1'],
    instruction: 'Different instruction',
  }), (error) => error.code === 'canvas_idempotency_conflict');

  const finished = reloaded.finishDelivery('default', 'delivery-1', {
    status: 'accepted',
    upstream_status: 200,
    context_hash: 'a'.repeat(64),
    payload_bytes: 512,
  });
  assert.equal(finished.status, 'accepted');
  assert.equal(finished.payload_bytes, 512);
  assert.equal(finished.context_hash, 'a'.repeat(64));
});

test('context serializer includes only the selected subgraph and enforces a hard budget', () => {
  let document = createCanvasDocument('default');
  document = applyCanvasCommand(document, {
    type: 'create_node', payload: { node: note('selected', 'Visible to the agent') },
  });
  document = applyCanvasCommand(document, {
    type: 'create_node', payload: { node: note('selected-target', 'Also visible') },
  });
  document = applyCanvasCommand(document, {
    type: 'create_node', payload: { node: note('private', 'Must remain private') },
  });
  document = applyCanvasCommand(document, {
    type: 'create_edge',
    payload: {
      edge: {
        id: 'edge-selected',
        source: 'selected',
        target: 'selected-target',
        relation: 'depends_on',
      },
    },
  });
  document = applyCanvasCommand(document, {
    type: 'create_edge',
    payload: {
      edge: {
        id: 'edge-private',
        source: 'selected',
        target: 'private',
        relation: 'sent_to',
      },
    },
  });
  const context = serializeCanvasContext(document, ['selected', 'selected-target']);
  assert.match(context, /Visible to the agent/);
  assert.match(context, /Also visible/);
  assert.doesNotMatch(context, /Must remain private/);
  assert.match(
    context,
    /"id":"edge-selected","source":"selected","relation":"depends_on","target":"selected-target"/,
  );
  assert.doesNotMatch(
    context,
    /"id":"edge-private","source":"selected","relation":"sent_to","target":"private"/,
  );
  assert.throws(
    () => serializeCanvasContext(document, ['selected'], { maximumCharacters: 20 }),
    (error) => error.code === 'canvas_context_too_large',
  );
});

test('context serializer can explicitly send workflow and agent blocks', () => {
  const document = {
    nodes: [
      {
        id: 'agent-1',
        type: 'agent',
        data: {
          agent_id: 'zelda',
          custom_instructions: 'Summarise upstream research.',
          title: 'Zelda',
        },
      },
      { id: 'group-1', type: 'group', data: { title: 'Visual group', text: 'Research stage' } },
    ],
  };
  const context = serializeCanvasContext(document, ['agent-1', 'group-1']);
  assert.match(context, /Agent ID: zelda/);
  assert.match(context, /Summarise upstream research/);
  assert.match(context, /Research stage/);
});

test('agent workflow instructions persist while pinned message bodies stay immutable', () => {
  let document = createCanvasDocument('default');
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: {
      node: {
        id: 'agent-1',
        type: 'agent',
        position: { x: 0, y: 0 },
        data: {
          agent_id: 'zelda',
          custom_instructions: 'Draft a decision memo.',
          title: 'Decision agent',
        },
      },
    },
  });
  assert.equal(document.nodes[0].data.custom_instructions, 'Draft a decision memo.');

  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: {
      node: {
        id: 'message-1',
        type: 'message',
        position: { x: 0, y: 0 },
        data: { title: 'Snapshot', text: 'Immutable body' },
      },
    },
  });
  const renamed = applyCanvasCommand(document, {
    type: 'update_node',
    payload: { node_id: 'message-1', patch: { data: { title: 'Renamed snapshot' } } },
  });
  assert.equal(renamed.nodes.find((node) => node.id === 'message-1').data.title, 'Renamed snapshot');
  assert.throws(() => applyCanvasCommand(renamed, {
    type: 'update_node',
    payload: { node_id: 'message-1', patch: { data: { text: 'Changed body' } } },
  }), (error) => error.code === 'canvas_immutable');
});

test('context serializer honours full, summary, and reference modes', () => {
  let document = createCanvasDocument('default');
  document = applyCanvasCommand(document, {
    type: 'create_node', payload: { node: note('long-note', 'A'.repeat(900)) },
  });
  const summary = serializeCanvasContext(document, [{ node_id: 'long-note', mode: 'summary' }]);
  assert.match(summary, /Mode: summary/);
  assert.match(summary, /A{600}…/);
  assert.doesNotMatch(summary, /A{601}/);
  assert.ok(summary.length < 900);
  const reference = serializeCanvasContext(document, [{ node_id: 'long-note', mode: 'reference' }]);
  assert.match(reference, /Canvas node reference: long-note/);
  assert.doesNotMatch(reference, /AAAAA/);
});

test('intent brief expands a selected Bluebox Group and explains its semantic boundary', () => {
  let document = createCanvasDocument('bluebox-brief', 'Reusable intent');
  document = applyCanvasCommand(document, {
    type: 'create_node', payload: { node: group('bluebox-group') },
  });
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: {
      node: {
        ...note('bluebox-child', 'Review primary evidence'),
        parentId: 'bluebox-group',
      },
    },
  });
  document.nodes[0].data.bluebox = {
    id: 'bluebox-evidence',
    version: 3,
    reference: 'bluebox:bluebox-evidence@3',
    name: 'Evidence Review',
    purpose: 'Turn sources into reviewed evidence.',
    input_hint: 'Sources',
    output_hint: 'Reviewed evidence',
    modified: false,
  };

  const brief = serializeIntentBrief(
    document,
    [{ node_id: 'bluebox-group', mode: 'full' }],
    { generatedAt: '2026-08-09T00:00:00Z' },
  );
  assert.equal(brief.items.length, 2);
  assert.match(brief.text, /bluebox:bluebox-evidence@3/);
  assert.match(brief.text, /Turn sources into reviewed evidence/);
  assert.match(brief.text, /does not itself execute a Nagare or workflow/);
  assert.match(brief.text, /Review primary evidence/);
});

test('intent brief preserves imported Bluebox identity while declaring the copy detached', () => {
  const now = '2026-08-09T00:00:00.000Z';
  const document = normalizeCanvasDocument({
    schema_version: 3,
    id: 'imported-bluebox-canvas',
    title: 'Imported Bluebox',
    revision: 1,
    created_at: now,
    updated_at: now,
    viewport: { x: 0, y: 0, zoom: 1 },
    bluebox_origin: {
      schema: 'hashi_canvas_bluebox_origin/v1',
      import_id: 'import-whole-1',
      bluebox_id: 'bluebox-evidence',
      version: 4,
      reference: 'bluebox:bluebox-evidence@4',
      name: 'Evidence Review',
      purpose: 'Review evidence.',
      input_hint: 'Sources',
      output_hint: 'Findings',
      semantic_hash: 'a'.repeat(64),
      imported_at: now,
    },
    nodes: [{
      id: 'imported-group',
      type: 'group',
      position: { x: 0, y: 0 },
      data: {
        title: 'Evidence Review',
        text: '',
        bluebox_instance: {
          schema: 'hashi_canvas_bluebox_instance/v1',
          import_id: 'import-group-1',
          bluebox_id: 'bluebox-evidence',
          version: 4,
          reference: 'bluebox:bluebox-evidence@4',
          name: 'Evidence Review',
          purpose: 'Review evidence.',
          input_hint: 'Sources',
          output_hint: 'Findings',
          semantic_hash: 'a'.repeat(64),
          imported_at: now,
        },
      },
    }],
    edges: [],
  });
  const brief = serializeIntentBrief(document, [{ node_id: 'imported-group', mode: 'full' }]);
  assert.match(brief.text, /Bluebox origin: bluebox:bluebox-evidence@4/);
  assert.match(brief.text, /Reference: bluebox:bluebox-evidence@4/);
  assert.match(brief.text, /Identity: bluebox-evidence/);
  assert.match(brief.text, /imported editable copy/i);
  assert.match(brief.text, /not live-linked/i);
});

test('intent brief serializes whole canvas with header, hygiene, and subgraph', () => {
  let document = createCanvasDocument('intent-1', 'Launch brief');
  document = applyCanvasCommand(document, {
    type: 'create_node', payload: { node: note('goal', 'Ship the intent canvas') },
  });
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: {
      node: {
        id: 'agent-1',
        type: 'agent',
        position: { x: 40, y: 40 },
        data: { agent_id: 'zelda', title: 'Zelda', custom_instructions: 'Execute the sketch.' },
      },
    },
  });
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: {
      node: {
        id: 'art-1',
        type: 'artefact',
        position: { x: 80, y: 80 },
        data: {
          title: 'Missing pack',
          artefact_id: 'pack-1',
          resource_missing: true,
        },
      },
    },
  });
  document = applyCanvasCommand(document, {
    type: 'create_edge',
    payload: {
      edge: {
        id: 'edge-1',
        source: 'goal',
        target: 'agent-1',
        relation: 'sent_to',
      },
    },
  });

  const whole = resolveDeliveryItems(document, { scope: 'whole' });
  assert.equal(whole.items.length, 3);
  assert.equal(whole.items.find((item) => item.node_id === 'art-1').mode, 'reference');

  const brief = serializeIntentBrief(document, whole.items, {
    scope: 'whole',
    generatedAt: '2026-07-25T12:00:00Z',
  });
  assert.equal(brief.scope, 'whole');
  assert.equal(brief.degraded, false);
  assert.match(brief.text, /\[HASHI INTENT BRIEF v1\]/);
  assert.match(brief.text, /Canvas title: Launch brief/);
  assert.match(brief.text, /Scope: whole/);
  assert.match(brief.text, /Ship the intent canvas/);
  assert.match(brief.text, /Agent ID: zelda/);
  assert.match(brief.text, /resource_missing @ art-1/);
  assert.match(brief.text, /"id":"edge-1","source":"goal","relation":"sent_to","target":"agent-1"/);
  assert.ok(brief.hygiene.some((hint) => hint.code === 'resource_missing'));

  const selection = serializeIntentBrief(document, ['goal'], { scope: 'selection' });
  assert.match(selection.text, /Scope: selection/);
  assert.match(selection.text, /Ship the intent canvas/);
  assert.doesNotMatch(selection.text, /Agent ID: zelda/);

  assert.throws(
    () => serializeIntentBrief(document, ['goal'], {
      scope: 'selection',
      maximumCharacters: 40,
      degradeOnBudget: false,
    }),
    (error) => error.code === 'canvas_context_too_large',
  );

  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: { node: note('long', `${'Intent payload '.repeat(80)}`) },
  });
  const fullBrief = serializeIntentBrief(document, [{ node_id: 'long', mode: 'full' }], {
    scope: 'selection',
    degradeOnBudget: false,
  });
  const degraded = serializeIntentBrief(document, [{ node_id: 'long', mode: 'full' }], {
    scope: 'selection',
    maximumCharacters: Math.max(700, fullBrief.characters - 200),
    degradeOnBudget: true,
  });
  assert.equal(degraded.degraded, true);
  assert.ok(degraded.items.every((item) => item.mode !== 'full'));
  assert.ok(degraded.characters <= Math.max(700, fullBrief.characters - 200));
});

test('intent hygiene reports missing agent ids without blocking resolution', () => {
  const document = {
    id: 'h1',
    title: 'H',
    nodes: [
      { id: 'a1', type: 'agent', data: { title: 'Empty agent' } },
      { id: 'n1', type: 'note', data: { title: 'Note', text: 'x' } },
    ],
    edges: [],
  };
  const items = resolveDeliveryItems(document, { scope: 'whole' }).items;
  const hygiene = collectIntentHygiene(document, items);
  assert.ok(hygiene.some((hint) => hint.code === 'missing_agent_id'));
  assert.ok(hygiene.some((hint) => hint.code === 'no_internal_edges'));
});

test('applyCommandBatch applies all commands in one revision or none', (t) => {
  const { store } = temporaryStore(t);
  const created = store.create({ id: 'batch-1', title: 'Batch' });
  assert.equal(created.revision, 0);
  store.apply('batch-1', {
    request_id: 'seed-1',
    expected_revision: 0,
    command: { type: 'create_node', payload: { node: note('n1', 'one') } },
  });
  const afterSeed = store.get('batch-1').document;
  assert.equal(afterSeed.revision, 1);

  const batch = store.applyCommandBatch('batch-1', {
    request_id: 'batch-ok',
    expected_revision: 1,
    commands: [
      {
        type: 'update_node',
        payload: { node_id: 'n1', patch: { data: { title: 'Renamed' } } },
      },
      {
        type: 'create_node',
        payload: { node: note('n2', 'two') },
      },
    ],
  });
  assert.equal(batch.idempotent, false);
  assert.equal(batch.applied_count, 2);
  assert.equal(batch.document.revision, 2);
  assert.equal(batch.document.nodes.length, 2);
  assert.equal(batch.document.nodes.find((n) => n.id === 'n1').data.title, 'Renamed');

  assert.throws(() => store.applyCommandBatch('batch-1', {
    request_id: 'batch-fail',
    expected_revision: 2,
    commands: [
      {
        type: 'create_node',
        payload: { node: note('n3', 'three') },
      },
      {
        type: 'update_node',
        payload: { node_id: 'missing', patch: { data: { title: 'x' } } },
      },
    ],
  }), (error) => error.code === 'canvas_not_found');

  const afterFail = store.get('batch-1').document;
  assert.equal(afterFail.revision, 2);
  assert.equal(afterFail.nodes.length, 2);
  assert.equal(afterFail.nodes.some((n) => n.id === 'n3'), false);
});

test('edit history survives reload and provides durable undo and redo', (t) => {
  const { root, store } = temporaryStore(t);
  store.create({ id: 'history-1', title: 'History' });
  let result = store.apply('history-1', {
    request_id: 'history-create',
    expected_revision: 0,
    command: { type: 'create_node', payload: { node: note('n1', 'one') } },
  });
  result = store.apply('history-1', {
    request_id: 'history-move',
    expected_revision: result.document.revision,
    command: {
      type: 'move_nodes',
      payload: { positions: [{ id: 'n1', position: { x: 400, y: 500 } }] },
    },
  });
  assert.equal(result.history.undo_count, 2);
  assert.equal(result.history.redo_available, false);

  const reloaded = new CanvasStore({ stateDir: root });
  assert.equal(reloaded.get('history-1').history.undo_count, 2);
  const undoneMove = reloaded.undo('history-1', {
    request_id: 'history-undo-move',
    expected_revision: 2,
  });
  assert.deepEqual(undoneMove.document.nodes[0].position, { x: 10, y: 20 });
  assert.equal(undoneMove.document.revision, 3);
  assert.equal(undoneMove.history.undo_count, 1);
  assert.equal(undoneMove.history.redo_count, 1);

  const undoneCreate = reloaded.undo('history-1', {
    request_id: 'history-undo-create',
    expected_revision: 3,
  });
  assert.equal(undoneCreate.document.nodes.length, 0);
  const redoneCreate = reloaded.redo('history-1', {
    request_id: 'history-redo-create',
    expected_revision: 4,
  });
  assert.deepEqual(redoneCreate.document.nodes[0].position, { x: 10, y: 20 });
  const redoneMove = reloaded.redo('history-1', {
    request_id: 'history-redo-move',
    expected_revision: 5,
  });
  assert.deepEqual(redoneMove.document.nodes[0].position, { x: 400, y: 500 });
  assert.equal(redoneMove.history.redo_available, false);
});

test('viewport persistence does not consume or invalidate edit history', (t) => {
  const { store } = temporaryStore(t);
  store.create({ id: 'history-viewport', title: 'History' });
  let result = store.apply('history-viewport', {
    request_id: 'history-node',
    expected_revision: 0,
    command: { type: 'create_node', payload: { node: note('n1') } },
  });
  result = store.apply('history-viewport', {
    request_id: 'history-viewport-save',
    expected_revision: result.document.revision,
    command: {
      type: 'set_viewport',
      payload: { viewport: { x: 40, y: 20, zoom: 0.8 } },
    },
  });
  assert.equal(result.history.undo_count, 1);
  const undone = store.undo('history-viewport', {
    request_id: 'history-viewport-undo',
    expected_revision: result.document.revision,
  });
  assert.equal(undone.document.nodes.length, 0);
  assert.deepEqual(undone.document.viewport, { x: 40, y: 20, zoom: 0.8 });
  assert.equal(undone.history.redo_available, true);
});

test('clear_canvas removes nodes and edges but keeps identity fields', () => {
  let document = createCanvasDocument('default', 'Keep title', '2026-07-25T12:00:00Z');
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: { node: note() },
  }, '2026-07-25T12:00:01Z');
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: {
      node: {
        id: 'agent-1',
        type: 'agent',
        position: { x: 40, y: 40 },
        data: { agent_id: 'zelda', display_name: 'Zelda' },
      },
    },
  }, '2026-07-25T12:00:02Z');
  document = applyCanvasCommand(document, {
    type: 'create_edge',
    payload: {
      edge: { id: 'edge-1', source: 'note-1', target: 'agent-1', relation: 'sent_to' },
    },
  }, '2026-07-25T12:00:03Z');
  assert.equal(document.nodes.length, 2);
  assert.equal(document.edges.length, 1);

  document = applyCanvasCommand(document, { type: 'clear_canvas', payload: {} }, '2026-07-25T12:00:04Z');
  assert.equal(document.nodes.length, 0);
  assert.equal(document.edges.length, 0);
  assert.equal(document.id, 'default');
  assert.equal(document.title, 'Keep title');
  assert.equal(document.revision, 4);
});

test('create_node never imports resolved approval runtime into a new gate', () => {
  const document = applyCanvasCommand(createCanvasDocument('default'), {
    type: 'create_node',
    payload: {
      node: {
        id: 'copied-approval',
        type: 'approval',
        position: { x: 10, y: 10 },
        data: {
          title: 'Copied approval',
          approval_question: 'Proceed?',
          approval_request: {
            request_id: 'request-old',
            revision: 1,
            proposal_hash: 'a'.repeat(64),
            question: 'Proceed?',
            summary: 'Old summary',
            proposed_action: 'Old action',
            risk_summary: 'Old risks',
            evidence_node_ids: [],
            requested_by: {
              principal_type: 'human',
              principal_id: 'local-owner',
            },
            requested_at: '2026-07-30T00:00:00Z',
          },
          approval_decisions: [{
            decision_id: 'decision-old',
            request_id: 'request-old',
            request_revision: 1,
            proposal_hash: 'a'.repeat(64),
            approver_slot_id: 'human-owner',
            principal: {
              principal_type: 'human',
              principal_id: 'local-owner',
            },
            outcome: 'approve',
            rationale: 'Old approval',
            findings: [],
            evidence_node_ids: [],
            decided_at: '2026-07-30T00:01:00Z',
          }],
        },
      },
    },
  });
  const gate = document.nodes[0];
  assert.equal(gate.data.approval_request, undefined);
  assert.deepEqual(gate.data.approval_decisions, []);
  assert.equal(gate.data.approval_status, 'ready');
});

test('an authenticated requester agent cannot approve its own proposal', () => {
  let document = createCanvasDocument('default');
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: {
      node: {
        id: 'self-review-gate',
        type: 'approval',
        position: { x: 0, y: 0 },
        data: {
          approval_question: 'Proceed?',
          requester_agent_id: 'zelda',
          approval_policy: {
            preset: 'independent_agent',
            strategy: 'all',
            quorum: 1,
            approvers: [{
              slot_id: 'independent-reviewer',
              principal_type: 'agent',
              principal_id: 'zelda',
              authority: 'workflow',
              required: true,
              distinct_from_requester: true,
            }],
          },
        },
      },
    },
  });
  document = applyCanvasCommand(document, {
    type: 'request_approval',
    payload: {
      node_id: 'self-review-gate',
      summary: 'Ready',
      proposed_action: 'Proceed',
      risk_summary: 'Risk',
      evidence_node_ids: [],
      requested_by: {
        principal_type: 'agent',
        principal_id: 'zelda',
      },
    },
  });
  const gate = document.nodes[0];
  assert.throws(() => applyCanvasCommand(document, {
    type: 'record_approval_decision',
    payload: {
      node_id: gate.id,
      request_revision: gate.data.approval_request.revision,
      proposal_hash: gate.data.approval_request.proposal_hash,
      approver_slot_id: 'independent-reviewer',
      principal: {
        principal_type: 'agent',
        principal_id: 'zelda',
      },
      outcome: 'approve',
    },
  }), (error) => error.code === 'canvas_approval_self_review');
});

test('resetting an approval gate preserves an immutable local decision cycle', () => {
  let document = createCanvasDocument('default');
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: {
      node: {
        id: 'history-gate',
        type: 'approval',
        position: { x: 0, y: 0 },
        data: {
          approval_question: 'Proceed?',
        },
      },
    },
  }, '2026-07-30T00:00:00Z');
  document = applyCanvasCommand(document, {
    type: 'request_approval',
    payload: {
      node_id: 'history-gate',
      approval_request_id: 'history-request-1',
      summary: 'Checks passed.',
      proposed_action: 'Continue to release.',
      risk_summary: 'The release affects active users.',
      evidence_node_ids: [],
      requested_by: {
        principal_type: 'human',
        principal_id: 'local-owner',
      },
    },
  }, '2026-07-30T00:01:00Z');
  let gate = document.nodes[0];
  document = applyCanvasCommand(document, {
    type: 'record_approval_decision',
    payload: {
      node_id: gate.id,
      decision_id: 'history-decision-1',
      request_revision: gate.data.approval_request.revision,
      proposal_hash: gate.data.approval_request.proposal_hash,
      approver_slot_id: 'human-owner',
      principal: {
        principal_type: 'human',
        principal_id: 'local-owner',
      },
      outcome: 'approve',
      rationale: 'Approved after reviewing the evidence.',
    },
  }, '2026-07-30T00:02:00Z');
  gate = document.nodes[0];
  assert.equal(gate.data.approval_status, 'approved');

  document = applyCanvasCommand(document, {
    type: 'reset_approval',
    payload: { node_id: gate.id },
  }, '2026-07-30T00:03:00Z');
  gate = document.nodes[0];
  assert.equal(gate.data.approval_status, 'ready');
  assert.equal(gate.data.approval_request, undefined);
  assert.deepEqual(gate.data.approval_decisions, []);
  assert.equal(gate.data.approval_history.length, 1);
  assert.equal(gate.data.approval_history[0].request.request_id, 'history-request-1');
  assert.equal(gate.data.approval_history[0].decisions[0].decision_id, 'history-decision-1');
  assert.equal(gate.data.approval_history[0].final_status, 'approved');
  assert.equal(gate.data.approval_history[0].closed_reason, 'reset');
  assert.equal(gate.data.approval_history[0].closed_at, '2026-07-30T00:03:00Z');
});

test('a held write lease refuses every other commit and admits only its own', (t) => {
  const { store } = temporaryStore(t);
  store.create({ id: 'default', title: 'Canvas' });
  const revision = store.get('default').document.revision;
  const lease = store.beginCanvasWrite('default');

  // Any other writer — from any route — cannot commit while the lease is held.
  assert.throws(
    () => store.apply('default', {
      request_id: 'rival',
      expected_revision: revision,
      command: { type: 'create_node', payload: { node: note('rival') } },
    }),
    (error) => error.code === 'canvas_write_in_progress' && error.status === 409,
  );
  assert.throws(
    () => store.beginCanvasWrite('default'),
    (error) => error.code === 'canvas_write_in_progress',
  );
  // A different Canvas is unaffected.
  store.create({ id: 'other', title: 'Other' });
  store.apply('other', {
    request_id: 'other-write',
    expected_revision: 0,
    command: { type: 'create_node', payload: { node: note('other-note') } },
  });

  // The holder commits through the lease.
  const applied = lease.commit(() => store.apply('default', {
    request_id: 'holder',
    expected_revision: revision,
    command: { type: 'create_node', payload: { node: note('kept') } },
  }));
  assert.equal(applied.document.nodes.some((node) => node.id === 'kept'), true);

  lease.release();
  const next = store.apply('default', {
    request_id: 'after-release',
    expected_revision: applied.document.revision,
    command: { type: 'create_node', payload: { node: note('later') } },
  });
  assert.equal(next.document.nodes.some((node) => node.id === 'later'), true);
});
