import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CHAT_DRAFT_SCHEMA_VERSION,
  CHAT_DRAFT_SCOPE_SCHEMA,
  MAX_DRAFT_TEXT_LENGTH,
  MAX_CHAT_DRAFT_SYNC_SCOPES,
  MAX_CHAT_DRAFT_SCOPES,
  MAX_CHAT_DRAFT_ATTACHMENTS,
  createDraftScopeToken,
  validateDraftAttachmentIds,
  validateDraftScopeToken,
  draftScopeFingerprint,
  normalizeDraftEventFingerprints,
  parseChatDraftChangedEvent,
  validateDraftMutation,
  fingerprintText,
} from './chat_draft_contract.js';

test('Session drafts stay separate while existing Agent scope tokens retain their identity', () => {
  const base = {connectionId:'c',agentId:'a'};
  const legacy = createDraftScopeToken(base);
  const one = createDraftScopeToken({...base,sessionId:'session-one'});
  const two = createDraftScopeToken({...base,sessionId:'session-two'});
  assert.equal(JSON.parse(legacy).length,5);
  assert.notEqual(one,two); assert.notEqual(one,legacy);
  assert.equal(validateDraftScopeToken(one),one);
  assert.equal(validateDraftScopeToken(two),two);
  assert.throws(()=>validateDraftScopeToken(JSON.stringify([...JSON.parse(legacy),'extra'])),/draft_scope_invalid/);
});

test('draft scope token creation and validation round-trips correctly', () => {
  const token = createDraftScopeToken({
    accountId: 'user-1',
    connectionId: 'conn-local',
    endpointFingerprint: '0123456789abcdef',
    agentId: 'momo',
  });

  assert.ok(typeof token === 'string');
  const validated = validateDraftScopeToken(token);
  assert.equal(validated, token);

  const parsed = JSON.parse(token);
  assert.equal(parsed[0], CHAT_DRAFT_SCOPE_SCHEMA);
  assert.equal(parsed[1], 'user-1');
  assert.equal(parsed[2], 'conn-local');
  assert.equal(parsed[3], '0123456789abcdef');
  assert.equal(parsed[4], 'momo');
});

test('draft scope token supports optional account and endpointFingerprint', () => {
  const token = createDraftScopeToken({
    connectionId: 'conn-main',
    agentId: 'clover',
  });
  assert.equal(validateDraftScopeToken(token), token);
  const parsed = JSON.parse(token);
  assert.equal(parsed[1], '');
  assert.equal(parsed[3], '');
});

test('draft scope validation rejects malformed tokens and foreign schemas', () => {
  assert.throws(() => validateDraftScopeToken(null), /draft_scope_invalid/);
  assert.throws(() => validateDraftScopeToken(''), /draft_scope_invalid/);
  assert.throws(() => validateDraftScopeToken('not-json'), /draft_scope_invalid/);
  assert.throws(() => validateDraftScopeToken(JSON.stringify(['wrong-schema', '', 'c', '', 'a'])), /draft_scope_invalid/);
  assert.throws(() => validateDraftScopeToken(JSON.stringify([CHAT_DRAFT_SCOPE_SCHEMA, '', '', '', ''])), /draft_scope_invalid/);
});

test('draftScopeFingerprint produces deterministic 16-hex hash', () => {
  const token = createDraftScopeToken({
    connectionId: 'conn-1',
    agentId: 'agent-1',
  });
  const fp1 = draftScopeFingerprint(token);
  const fp2 = draftScopeFingerprint(token);
  assert.equal(fp1, fp2);
  assert.match(fp1, /^[a-f0-9]{16}$/);
});

test('draft invalidation events accept only bounded native MessageEvent data', () => {
  const fingerprints = ['0123456789abcdef', '0123456789abcdef'];
  const normalized = normalizeDraftEventFingerprints(fingerprints);
  assert.deepEqual(normalized, ['0123456789abcdef']);
  assert.deepEqual(fingerprints, ['0123456789abcdef', '0123456789abcdef']);
  const event = new MessageEvent('workbench.chat_draft.changed', {
    data: JSON.stringify({
      type: 'workbench.chat_draft.changed',
      event_id: 'evt-1',
      timestamp: '2026-10-21T00:00:00.000Z',
      revision: 4,
      scope_fingerprints: fingerprints,
    }),
  });
  assert.deepEqual(parseChatDraftChangedEvent(event), {
    type: 'workbench.chat_draft.changed',
    revision: 4,
    scope_fingerprints: ['0123456789abcdef'],
  });
  assert.equal(parseChatDraftChangedEvent({ data: '{bad json' }), null);
  assert.equal(parseChatDraftChangedEvent({ data: JSON.stringify({
    type: 'workbench.chat_draft.changed', revision: 0, scope_fingerprints: fingerprints,
  }) }), null);
  assert.equal(parseChatDraftChangedEvent({ data: JSON.stringify({
    type: 'workbench.chat_draft.changed', revision: 1,
    scope_fingerprints: fingerprints, text: 'private draft',
  }) }), null);
  assert.throws(() => normalizeDraftEventFingerprints(['UPPERCASE1234567']), /fingerprints_invalid/u);
});

test('validateDraftMutation accepts valid mutations', () => {
  const mutation = {
    base_revision: 0,
    client_mutation_id: 'mut-123',
    text: 'Hello world',
    editor_client_id: 'tab-456',
  };
  const validated = validateDraftMutation(mutation);
  assert.equal(validated.base_revision, 0);
  assert.equal(validated.client_mutation_id, 'mut-123');
  assert.equal(validated.text, 'Hello world');
  assert.equal(validated.editor_client_id, 'tab-456');
  assert.equal(validated.revive_deleted, false);

  // Empty text is valid (represents clear)
  const empty = validateDraftMutation({
    base_revision: 5,
    client_mutation_id: 'mut-clear',
    text: '',
  });
  assert.equal(empty.text, '');
});

test('validateDraftMutation accepts only an explicit boolean deletion revival', () => {
  const revived = validateDraftMutation({
    base_revision: 3, client_mutation_id: 'revive-1', text: 'New draft', revive_deleted: true,
  });
  assert.equal(revived.revive_deleted, true);
  assert.throws(() => validateDraftMutation({
    base_revision: 3, client_mutation_id: 'revive-2', text: 'New draft', revive_deleted: 'yes',
  }), /draft_revive_deleted_invalid/);
});

test('validateDraftMutation rejects invalid mutations', () => {
  assert.throws(() => validateDraftMutation(null), /draft_mutation_invalid/);
  assert.throws(() => validateDraftMutation({ base_revision: -1, client_mutation_id: '1', text: '' }), /draft_base_revision_invalid/);
  assert.throws(() => validateDraftMutation({ base_revision: 0, client_mutation_id: '', text: '' }), /draft_client_mutation_id_invalid/);
  assert.throws(() => validateDraftMutation({ base_revision: 0, client_mutation_id: '1', text: 'a'.repeat(MAX_DRAFT_TEXT_LENGTH + 1) }), /draft_text_invalid/);
  assert.throws(() => validateDraftMutation({ base_revision: 0, client_mutation_id: '1', text: '', editor_client_id: 'invalid space id' }), /draft_editor_client_id_invalid/);
  assert.throws(() => validateDraftMutation({ base_revision: 0, client_mutation_id: '1', text: '', editor_client_id: 'e'.repeat(129) }), /draft_editor_client_id_invalid/);
});

test('validateDraftMutation accepts the maximum editor client ID length', () => {
  const editorClientId = 'e'.repeat(128);
  const validated = validateDraftMutation({
    base_revision: 0,
    client_mutation_id: 'mut-editor-max',
    text: '',
    editor_client_id: editorClientId,
  });
  assert.equal(validated.editor_client_id, editorClientId);
});

test('draft attachment IDs are bounded, ordered and unique', () => {
  const ids = Array.from(
    { length: MAX_CHAT_DRAFT_ATTACHMENTS },
    (_, index) => `draft-att-00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  );
  assert.deepEqual(validateDraftAttachmentIds(ids), ids);
  assert.throws(() => validateDraftAttachmentIds([...ids, 'draft-att-00000000-0000-4000-8000-999999999999']), /draft_attachments_invalid/);
  assert.throws(() => validateDraftAttachmentIds([ids[0], ids[0]]), /draft_attachments_invalid/);
  assert.throws(() => validateDraftAttachmentIds(['../private-file']), /draft_attachment_id_invalid/);
});

test('draft mutation attachment snapshots remain additive for legacy clients', () => {
  const attachmentId = 'draft-att-00000000-0000-4000-8000-000000000001';
  const current = validateDraftMutation({
    base_revision: 2,
    client_mutation_id: 'mut-with-attachment',
    text: 'Prompt with context',
    attachment_ids: [attachmentId],
  });
  assert.deepEqual(current.attachment_ids, [attachmentId]);

  const legacy = validateDraftMutation({
    base_revision: 2,
    client_mutation_id: 'mut-legacy',
    text: 'Legacy text edit',
  });
  assert.equal(legacy.attachment_ids, null);
});
