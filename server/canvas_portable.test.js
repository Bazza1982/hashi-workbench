import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import {
  annotatePortableReferences,
  decodePortableCanvas,
  detectPortableFormat,
  encodePortableCanvas,
  portableFilename,
  PORTABLE_FORMAT,
  PORTABLE_FORMAT_VERSION,
  preparePortableImport,
  serializePortableCanvas,
} from './canvas_portable.js';
import {
  applyCanvasCommand,
  CanvasStoreError,
  createCanvasDocument,
} from './canvas_store.js';

function sampleDocument() {
  let document = createCanvasDocument('default', 'Strategy board', '2026-07-25T00:00:00Z');
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: {
      node: {
        id: 'note-1',
        type: 'note',
        position: { x: 12, y: 24 },
        data: { title: 'Idea', text: 'Keep this portable' },
      },
    },
  }, '2026-07-25T00:00:01Z');
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: {
      node: {
        id: 'artefact-1',
        type: 'artefact',
        position: { x: 40, y: 80 },
        data: {
          title: 'Memo',
          artefact_id: 'artefact:wordo:memo-1',
          access: 'edit',
          capabilities: ['read', 'edit'],
          resource_missing: false,
          online: true,
        },
      },
    },
  }, '2026-07-25T00:00:02Z');
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: {
      node: {
        id: 'agent-1',
        type: 'agent',
        position: { x: 200, y: 40 },
        data: {
          agent_id: 'zelda',
          display_name: 'Zelda',
          online: true,
        },
      },
    },
  }, '2026-07-25T00:00:03Z');
  document = applyCanvasCommand(document, {
    type: 'create_edge',
    payload: {
      edge: {
        id: 'edge-1',
        source: 'note-1',
        target: 'agent-1',
        relation: 'sent_to',
      },
    },
  }, '2026-07-25T00:00:04Z');
  return document;
}

test('encodePortableCanvas strips runtime fields and revision', () => {
  const document = sampleDocument();
  assert.ok(document.revision > 0);

  const portable = encodePortableCanvas(document, {
    exportedAt: '2026-07-25T01:00:00Z',
    localeHint: 'zh-CN',
  });

  assert.equal(portable.format, PORTABLE_FORMAT);
  assert.equal(portable.format_version, PORTABLE_FORMAT_VERSION);
  assert.equal(portable.exported_at, '2026-07-25T01:00:00Z');
  assert.equal(portable.revision, undefined);
  assert.equal(portable.recent_requests, undefined);
  assert.equal(portable.deliveries, undefined);
  assert.equal(portable.storage_version, undefined);
  assert.equal(portable.meta.locale_hint, 'zh-CN');

  const artefact = portable.nodes.find((node) => node.id === 'artefact-1');
  assert.equal(artefact.data.resource_missing, undefined);
  assert.equal(artefact.data.online, undefined);
  assert.equal(artefact.data.artefact_id, 'artefact:wordo:memo-1');

  const agent = portable.nodes.find((node) => node.id === 'agent-1');
  assert.equal(agent.data.online, undefined);
  assert.equal(agent.data.agent_id, 'zelda');
});

test('portable encode/decode round-trips node and edge semantics', () => {
  const document = sampleDocument();
  const portable = encodePortableCanvas(document, { exportedAt: '2026-07-25T01:00:00Z' });
  const text = serializePortableCanvas(portable);
  const decoded = decodePortableCanvas(text);

  assert.equal(decoded.document.title, 'Strategy board');
  assert.equal(decoded.document.revision, 0);
  assert.equal(decoded.document.nodes.length, 3);
  assert.equal(decoded.document.edges.length, 1);
  assert.equal(decoded.document.edges[0].relation, 'sent_to');
  assert.equal(
    decoded.document.nodes.find((node) => node.id === 'note-1').data.text,
    'Keep this portable',
  );
});

test('portable import accepts an earlier namespace and returns the current validated document', () => {
  const portable = encodePortableCanvas(sampleDocument());
  const earlier = { ...portable, format: 'former-canvas' };
  assert.equal(detectPortableFormat(earlier).kind, 'public_json');
  const decoded = decodePortableCanvas(earlier);
  assert.equal(decoded.document.id, portable.id);
  assert.equal(decoded.document.title, portable.title);
});

test('decode rejects dirty envelope fields and absolute paths', () => {
  const portable = encodePortableCanvas(sampleDocument(), {
    exportedAt: '2026-07-25T01:00:00Z',
  });

  assert.throws(
    () => decodePortableCanvas({ ...portable, revision: 9 }),
    (error) => error instanceof CanvasStoreError && error.code === 'canvas_portable_forbidden_field',
  );
  assert.throws(
    () => decodePortableCanvas({ ...portable, deliveries: [{ request_id: 'x' }] }),
    (error) => error instanceof CanvasStoreError && error.code === 'canvas_portable_forbidden_field',
  );
  assert.throws(
    () => decodePortableCanvas({
      ...portable,
      nodes: [{
        id: 'bad',
        type: 'note',
        position: { x: 0, y: 0 },
        data: { title: 'Bad', text: '/home/secret/notes.txt' },
      }],
    }),
    (error) => error instanceof CanvasStoreError && error.code === 'canvas_portable_absolute_path',
  );
});

test('detectPortableFormat distinguishes public, protected, and unknown', () => {
  const portable = encodePortableCanvas(sampleDocument(), {
    exportedAt: '2026-07-25T01:00:00Z',
  });
  assert.equal(detectPortableFormat(portable).kind, 'public_json');
  assert.equal(detectPortableFormat(JSON.stringify(portable)).kind, 'public_json');
  assert.equal(detectPortableFormat({
    magic: 'HASHICANVAS',
    format: 'hashi-canvas-protected',
  }).kind, 'protected');
  assert.equal(detectPortableFormat('{not json').kind, 'unknown');
  assert.equal(detectPortableFormat({
    schema_version: 2,
    nodes: [],
    edges: [],
  }).kind, 'legacy_l0');
});

test('annotatePortableReferences marks missing artefacts and agents', () => {
  const portable = encodePortableCanvas(sampleDocument(), {
    exportedAt: '2026-07-25T01:00:00Z',
  });
  const { document } = decodePortableCanvas(portable);
  const annotated = annotatePortableReferences(document, {
    artefactExists: () => false,
    agentExists: (id) => id !== 'zelda',
  });
  assert.equal(annotated.warnings.length, 2);
  const artefact = annotated.document.nodes.find((node) => node.id === 'artefact-1');
  assert.equal(artefact.data.resource_missing, true);
  const agent = annotated.document.nodes.find((node) => node.id === 'agent-1');
  assert.equal(agent.data.online, false);
  assert.equal(agent.data.status, 'unavailable');
});

test('portableFilename sanitizes title and uses public extension', () => {
  assert.equal(portableFilename('战略 规划!!'), '战略-规划.hashi-canvas.json');
  assert.match(portableFilename(''), /\.hashi-canvas\.json$/);
});

test('preparePortableImport returns summary without writing', () => {
  const document = sampleDocument();
  const portable = encodePortableCanvas(document, { exportedAt: '2026-07-25T01:00:00Z' });
  const prepared = preparePortableImport(portable, {
    artefactExists: () => false,
    agentExists: () => true,
    titleOverride: 'Custom import title',
  });
  assert.equal(prepared.format, 'public_json');
  assert.equal(prepared.summary.title, 'Custom import title');
  assert.equal(prepared.summary.node_count, 3);
  assert.equal(prepared.summary.missing_artefact_count, 1);
  assert.equal(prepared.document.nodes.find((node) => node.id === 'artefact-1').data.resource_missing, true);
});

test('portable workflows never carry an approval that can unlock work on another machine', () => {
  let document = createCanvasDocument('approval-portable', 'Approval');
  document = applyCanvasCommand(document, {
    type: 'create_node',
    payload: {
      node: {
        id: 'approval-1',
        type: 'approval',
        position: { x: 0, y: 0 },
        data: {
          title: 'Release gate',
          approval_question: 'Proceed?',
        },
      },
    },
  });
  document = applyCanvasCommand(document, {
    type: 'request_approval',
    payload: {
      node_id: 'approval-1',
      summary: 'Ready',
      proposed_action: 'Release',
      risk_summary: 'User impact',
      evidence_node_ids: [],
      requested_by: {
        principal_type: 'human',
        principal_id: 'local-owner',
      },
    },
  });
  let gate = document.nodes[0];
  document = applyCanvasCommand(document, {
    type: 'record_approval_decision',
    payload: {
      node_id: gate.id,
      request_revision: gate.data.approval_request.revision,
      proposal_hash: gate.data.approval_request.proposal_hash,
      approver_slot_id: 'human-owner',
      principal: {
        principal_type: 'human',
        principal_id: 'local-owner',
      },
      outcome: 'approve',
      rationale: 'Approved locally',
    },
  });
  gate = document.nodes[0];
  assert.equal(gate.data.approval_status, 'approved');

  const portable = encodePortableCanvas(document);
  const portableGate = portable.nodes[0];
  assert.equal(portableGate.data.approval_request, undefined);
  assert.deepEqual(portableGate.data.approval_decisions, []);
  assert.equal(portableGate.data.approval_status, 'ready');

  // Even a hand-edited public file cannot import a fabricated resolved state.
  portableGate.data.approval_request = gate.data.approval_request;
  portableGate.data.approval_decisions = gate.data.approval_decisions;
  portableGate.data.approval_history = [{
    request: gate.data.approval_request,
    decisions: gate.data.approval_decisions,
    final_status: 'approved',
    closed_reason: 'fabricated',
    closed_at: '2026-07-30T00:02:00Z',
  }];
  const decoded = decodePortableCanvas(portable);
  const decodedGate = decoded.document.nodes[0];
  assert.equal(decodedGate.data.approval_request, undefined);
  assert.deepEqual(decodedGate.data.approval_decisions, []);
  assert.deepEqual(decodedGate.data.approval_history, []);
  assert.equal(decodedGate.data.approval_status, 'ready');
});

test('public Canvas schema advertises Approval Gate documents at schema v3', () => {
  const schema = JSON.parse(fs.readFileSync(
    new URL('../contracts/hashi_canvas_v1.schema.json', import.meta.url),
    'utf8',
  ));
  assert.ok(schema.properties.schema_version.enum.includes(3));
  assert.ok(
    schema.properties.nodes.items.properties.type.enum.includes('approval'),
  );
});
