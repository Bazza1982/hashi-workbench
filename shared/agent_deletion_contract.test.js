import test from 'node:test';
import assert from 'node:assert/strict';
import {
  agentDeletionBlockedReasons,
  agentDeletionCanProceed,
  agentDeletionFactCode,
  agentDeletionFactText,
  agentDeletionOperationOutcome,
  agentDeletionPreviewFacts,
  agentDeletionRecoveryDays,
} from './agent_deletion_contract.js';

test('only terminal HASHI receipts complete or fail deletion', () => {
  assert.deepEqual(agentDeletionOperationOutcome({ operation_id: 'del-1', status: 'cleanup_pending' }), {
    operationId: 'del-1', phase: 'pending', status: 'cleanup_pending',
  });
  assert.deepEqual(agentDeletionOperationOutcome({ receipt: { operation_id: 'del-1', status: 'succeeded' } }), {
    operationId: 'del-1', phase: 'succeeded', status: 'succeeded',
  });
  assert.deepEqual(agentDeletionOperationOutcome({ operation: { operation_id: 'del-1', status: 'failed' } }), {
    operationId: 'del-1', phase: 'failed', status: 'failed',
  });
});

test('preview lists retain only HASHI-returned facts', () => {
  const preview = { will_delete: ['configuration', { label: 'Managed workspace' }], will_retain: ['audit receipt'] };
  assert.deepEqual(agentDeletionPreviewFacts(preview, 'will_delete'), preview.will_delete);
  assert.deepEqual(agentDeletionPreviewFacts(preview, 'missing'), []);
  assert.equal(agentDeletionFactText(preview.will_delete[0]), 'configuration');
  assert.equal(agentDeletionFactText(preview.will_delete[1]), 'Managed workspace');
});

test('live HASHI deletion previews normalize without weakening blockers', () => {
  const preview = {
    preview_token: 'prev-1',
    blocked_reasons: ['AGENT_ACTIVE', 'AGENT_RUNNING', 'LAST_ACTIVE_AGENT'],
    will_delete: [
      'configuration in agents.json',
      'managed workspace files',
      'scheduled tasks in tasks.json',
      'agent-owned unshared secrets in secrets.json',
    ],
    will_retain: ['archived conversation history', 'operation audit receipt'],
    recovery_retention_days: 7,
  };

  assert.deepEqual(agentDeletionBlockedReasons(preview), [
    'agent_active', 'agent_running', 'last_active_agent',
  ]);
  assert.equal(agentDeletionCanProceed(preview), false);
  assert.deepEqual(preview.will_delete.map(agentDeletionFactCode), [
    'configuration', 'workspace', 'schedules', 'agent_secrets',
  ]);
  assert.deepEqual(preview.will_retain.map(agentDeletionFactCode), [
    'archived_conversations', 'audit_receipt',
  ]);
  assert.equal(agentDeletionRecoveryDays(preview), 7);
});

test('legacy previews infer readiness only from an unblocked token', () => {
  assert.equal(agentDeletionCanProceed({ preview_token: 'prev-2', blocked_reasons: [] }), true);
  assert.equal(agentDeletionCanProceed({ can_delete: false, preview_token: 'prev-2' }), false);
  assert.equal(agentDeletionCanProceed({ can_delete: true, blocked_reasons: [] }), false);
  assert.equal(agentDeletionCanProceed({ preview_token: 'prev-2', blocked_reasons: ['AGENT_ACTIVE'] }), false);
  assert.equal(agentDeletionRecoveryDays({ recovery_window_days: 3 }), 3);
  assert.equal(agentDeletionRecoveryDays({}), null);
});
