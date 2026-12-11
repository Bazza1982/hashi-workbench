import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ChatDraftStore } from '../../chat_draft_store.js';
import { createDraftScopeToken } from '../../../shared/chat_draft_contract.js';

import {
  CanvasEventPublisher,
  WorkbenchEventPublisher,
  normalizeCanvasEvent,
} from './event_publisher.js';

test('Canvas events are content-free and reject unknown payload fields', () => {
  assert.throws(() => normalizeCanvasEvent({
    type: 'canvas.proposal.created',
    canvas_id: 'canvas-1',
    summary: 'Private node content',
  }), /unsafe fields/);
  const event = normalizeCanvasEvent({
    type: 'canvas.proposal.created',
    canvas_id: 'canvas-1',
    proposal_id: 'cprop-1',
    change_counts: { nodes_added: 2 },
  }, () => '2026-07-30T00:00:00.000Z');
  assert.equal(event.canvas_id, 'canvas-1');
  assert.deepEqual(event.change_counts, { nodes_added: 2 });
  assert.equal(JSON.stringify(event).includes('Private'), false);
  const blueboxEvent = normalizeCanvasEvent({
    type: 'canvas.bluebox.version_saved',
    canvas_id: 'canvas-1',
    bluebox_id: 'bluebox-1',
    version: 2,
  });
  assert.equal(blueboxEvent.bluebox_id, 'bluebox-1');
  assert.equal(blueboxEvent.version, 2);
  const sourceEvent = normalizeCanvasEvent({
    type: 'canvas.agent.projection.created',
    canvas_id: 'canvas-1',
    source_adapter: 'nagare/v1',
    source_kind: 'workflow',
  });
  assert.equal(sourceEvent.source_adapter, 'nagare/v1');
  assert.throws(() => normalizeCanvasEvent({
    type: 'canvas.agent.projection.created',
    canvas_id: 'canvas-1',
    source_adapter: '../unsafe/v1',
  }), /source_adapter is invalid/);
});

test('shared Workbench stream accepts content-free Minato and chat invalidations', () => {
  const publisher = new WorkbenchEventPublisher();
  const event = publisher.publish({
    type: 'minato.surface.invalidated',
    operation_id: 'minato.profile.select',
    profile_id: 'operator',
    reason: 'profile_selected',
  });
  assert.equal(event.type, 'minato.surface.invalidated');
  const chatEvent = publisher.publish({
    type: 'workbench.chat_unread.changed',
    revision: 3,
  });
  assert.deepEqual({ type: chatEvent.type, revision: chatEvent.revision }, {
    type: 'workbench.chat_unread.changed', revision: 3,
  });
  const draftFingerprints = ['1234567890abcdef', '1234567890abcdef'];
  const draftEvent = publisher.publish({
    type: 'workbench.chat_draft.changed',
    revision: 4,
    scope_fingerprints: draftFingerprints,
  });
  assert.deepEqual(draftEvent.scope_fingerprints, ['1234567890abcdef']);
  assert.deepEqual(draftFingerprints, ['1234567890abcdef', '1234567890abcdef']);
  const pinFingerprints = ['abcdef1234567890', 'abcdef1234567890'];
  const pinEvent = publisher.publish({
    type: 'workbench.chat_pin.changed',
    revision: 5,
    scope_fingerprints: pinFingerprints,
  });
  assert.deepEqual(pinEvent.scope_fingerprints, ['abcdef1234567890']);
  assert.deepEqual(pinFingerprints, ['abcdef1234567890', 'abcdef1234567890']);
  assert.equal(publisher.resetEventType, 'canvas.events.reset');
  assert.throws(() => publisher.publish({
    type: 'minato.surface.invalidated',
    scope_fingerprints: ['1234567890abcdef'],
  }), /unsafe fields/);
  assert.throws(() => publisher.publish({
    type: 'workbench.chat_draft.changed',
    revision: 4,
    scope_fingerprints: ['not-a-fingerprint'],
  }), /fingerprint/u);
  assert.throws(() => publisher.publish({
    type: 'workbench.chat_pin.changed',
    revision: 5,
    scope_fingerprints: ['not-a-fingerprint'],
  }), /fingerprint/u);
  assert.throws(() => publisher.publish({
    type: 'minato.surface.invalidated',
    summary: 'private proposal title',
  }), /unsafe fields/);
});

test('Canvas event publisher keeps a bounded resumable ring', () => {
  const publisher = new CanvasEventPublisher({ capacity: 16 });
  const observed = [];
  const unsubscribe = publisher.subscribe((event) => observed.push(event.type));
  const first = publisher.publish({ type: 'canvas.created', canvas_id: 'canvas-1' });
  publisher.publish({ type: 'canvas.updated', canvas_id: 'canvas-1', revision: 1 });
  unsubscribe();
  publisher.publish({ type: 'canvas.updated', canvas_id: 'canvas-1', revision: 2 });
  assert.deepEqual(observed, ['canvas.created', 'canvas.updated']);
  assert.equal(publisher.since(first.event_id).events.length, 2);
  assert.equal(publisher.since('evt-missing').reset_required, true);
});

test('committed draft store changes publish a content-free Workbench invalidation', (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-draft-event-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const publisher = new WorkbenchEventPublisher();
  const observed = [];
  publisher.subscribe((event) => observed.push(event));
  const store = new ChatDraftStore({
    stateDir,
    onChange({ revision, scope_fingerprints: scopeFingerprints }) {
      publisher.publish({
        type: 'workbench.chat_draft.changed',
        revision,
        scope_fingerprints: scopeFingerprints,
      });
    },
  });
  const scopeToken = createDraftScopeToken({ connectionId: 'conn', agentId: 'agent' });
  const result = store.sync({
    schema_version: 1,
    scopes: [{
      scope_token: scopeToken,
      known_revision: 0,
      mutation: {
        base_revision: 0,
        client_mutation_id: 'draft-event-1',
        text: 'private text stays out of the event',
      },
    }],
  });
  assert.equal(result.ok, true);
  assert.equal(observed.length, 1);
  assert.equal(observed[0].type, 'workbench.chat_draft.changed');
  assert.equal(observed[0].scope_fingerprints.length, 1);
  assert.equal(JSON.stringify(observed[0]).includes('private text'), false);
});

test('hashi bridge events are accepted by WorkbenchEventPublisher with a minimal contract', () => {
  const publisher = new WorkbenchEventPublisher();
  const change = publisher.publish({
    type: 'hashi.session_change',
    connection_id: 'hashi4',
    agent_id: 'zelda',
    session_id: 'ses_1',
    kind: 'assistant.output.available',
    run_id: 'run_1',
    seq: 7,
    ts: 123.4,
  });
  assert.equal(change.connection_id, 'hashi4');
  assert.equal(change.agent_id, 'zelda');
  assert.equal(change.session_id, 'ses_1');
  assert.equal(change.kind, 'assistant.output.available');
  assert.equal(change.run_id, 'run_1');
  assert.equal(change.seq, 7);
  assert.equal(change.ts, 123.4);
  assert.ok(change.event_id);

  const stateEvent = publisher.publish({
    type: 'hashi.sse_state',
    connection_id: 'hashi4',
    state: 'connected',
    supported: true,
    resumed: true,
  });
  assert.equal(stateEvent.state, 'connected');
  assert.equal(stateEvent.supported, true);
  assert.equal(stateEvent.resumed, true);

  const statusEvent = publisher.publish({
    type: 'hashi.connection_status',
    connection_id: 'hashi4',
    discovery_status: {
      instance_online: true,
      remote_authenticated: true,
      gateway_authenticated: true,
      workbench_online: true,
      gateway_status: 'ready',
      reason_code: 'authenticated_gateway_ready',
      // Unknown diagnostic fields are dropped, never forwarded.
      latency_ms: 4,
      timeout_ms: 800,
      remote_url: 'http://127.0.0.1:18806',
      error_type: 'none',
    },
  });
  assert.equal(statusEvent.discovery_status.workbench_online, true);
  assert.equal(statusEvent.discovery_status.gateway_status, 'ready');
  assert.equal(statusEvent.discovery_status.reason_code, 'authenticated_gateway_ready');
  assert.equal('latency_ms' in statusEvent.discovery_status, false);
  assert.equal('remote_url' in statusEvent.discovery_status, false);
  assert.equal(JSON.stringify(statusEvent).includes('18806'), false);
});

test('hashi events are rejected without the hashi namespace and stay Canvas-only', () => {
  assert.throws(() => new CanvasEventPublisher().publish({
    type: 'hashi.sse_state',
    connection_id: 'hashi4',
    state: 'connected',
  }), /allowed namespace/);
  const publisher = new WorkbenchEventPublisher();
  assert.throws(() => publisher.publish({
    type: 'hashi.unknown_event',
    connection_id: 'hashi4',
  }), /not supported/);
  assert.throws(() => publisher.publish({
    type: 'hashi.session_change',
    connection_id: 'hashi4',
    agent_id: 'zelda',
    kind: 'assistant.output.available',
    session_id: '../../etc/passwd',
  }), /session_id is invalid/);
  assert.throws(() => publisher.publish({
    type: 'hashi.session_change',
    connection_id: 'hashi4',
    kind: 'assistant.output.available',
  }), /agent_id is invalid/);
  assert.throws(() => publisher.publish({
    type: 'hashi.sse_state',
    connection_id: 'hashi4',
    state: 'exploded',
  }), /state is invalid/);
  assert.throws(() => publisher.publish({
    type: 'hashi.connection_status',
    connection_id: 'hashi4',
    discovery_status: { workbench_online: 'yes-please' },
  }), /workbench_online is invalid/);
});

test('existing Canvas/Minato/Workbench field validation is unchanged', () => {
  const publisher = new WorkbenchEventPublisher();
  assert.throws(() => publisher.publish({
    type: 'canvas.proposal.created',
    canvas_id: 'canvas-1',
    proposal_id: 'cprop-1',
    summary: 'still forbidden',
  }), /unsafe fields/);
  assert.throws(() => publisher.publish({
    type: 'workbench.chat_unread.changed',
    revision: 3,
    connection_id: 'hashi4',
  }), /unsafe fields/);
  const ok = publisher.publish({ type: 'workbench.chat_unread.changed', revision: 3 });
  assert.equal(ok.revision, 3);
});
