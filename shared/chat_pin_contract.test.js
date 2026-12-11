import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CHAT_PIN_EVENT_NAME,
  chatPinScopeFingerprint,
  chatPinScopeParts,
  createChatPinScopeToken,
  parseChatPinChangedEvent,
  validateChatPin,
  validateChatPinMutation,
  validateChatPinScopeToken,
} from './chat_pin_contract.js';

function pin(overrides = {}) {
  return {
    message_ref: 'run:req-1:assistant',
    message_key: 'run:req-1:assistant',
    source_agent_id: 'kasumi',
    source_agent_name: 'Kasumi',
    source_session_id: 'session-1',
    role: 'assistant',
    timestamp: '2026-10-24T00:00:00.000Z',
    pinned_at: '2026-10-24T00:01:00.000Z',
    content: 'Keep this answer.',
    ...overrides,
  };
}

test('chat pin scope is stable and separates connection endpoint and Agent', () => {
  const scope = createChatPinScopeToken({
    connectionId: 'hashi3',
    endpointFingerprint: '0123456789abcdef',
    agentId: 'kasumi',
  });
  assert.equal(validateChatPinScopeToken(scope), scope);
  assert.deepEqual(chatPinScopeParts(scope), {
    scopeToken: scope,
    connectionId: 'hashi3',
    endpointFingerprint: '0123456789abcdef',
    agentId: 'kasumi',
  });
  assert.match(chatPinScopeFingerprint(scope), /^[a-f0-9]{16}$/u);
  assert.notEqual(scope, createChatPinScopeToken({
    connectionId: 'hashi3',
    endpointFingerprint: 'fedcba9876543210',
    agentId: 'kasumi',
  }));
  assert.throws(() => validateChatPinScopeToken('["bad"]'), /chat_pin_scope_invalid/u);
});

test('chat pin and mutations reject unknown or unbounded private data', () => {
  assert.deepEqual(validateChatPin(pin()), pin());
  assert.throws(() => validateChatPin(pin({ extra: 'not allowed' })), /chat_pin_mutation_invalid/u);
  assert.throws(() => validateChatPin(pin({ content: '' })), /chat_pin_mutation_invalid/u);
  assert.deepEqual(validateChatPinMutation({
    base_revision: 2,
    client_mutation_id: 'mutation-1',
    pin: pin(),
  }), {
    base_revision: 2,
    client_mutation_id: 'mutation-1',
    pin: pin(),
    adopt_if_empty: false,
  });
  assert.equal(validateChatPinMutation({
    base_revision: 2,
    client_mutation_id: 'mutation-2',
    pin: null,
    adopt_if_empty: true,
  }).pin, null);
});

test('chat pin changed events expose fingerprints but no message content', () => {
  const parsed = parseChatPinChangedEvent({ data: JSON.stringify({
    type: CHAT_PIN_EVENT_NAME,
    event_id: 'evt-1',
    timestamp: '2026-10-24T00:02:00.000Z',
    revision: 3,
    scope_fingerprints: ['0123456789abcdef', '0123456789abcdef'],
  }) });
  assert.deepEqual(parsed, {
    type: CHAT_PIN_EVENT_NAME,
    revision: 3,
    scope_fingerprints: ['0123456789abcdef'],
  });
  assert.equal(parseChatPinChangedEvent({ data: JSON.stringify({
    type: CHAT_PIN_EVENT_NAME,
    revision: 3,
    scope_fingerprints: ['0123456789abcdef'],
    content: 'private',
  }) }), null);
});
