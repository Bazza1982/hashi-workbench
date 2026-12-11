import assert from 'node:assert/strict';
import test from 'node:test';

import { CHAT_PIN_SCHEMA_VERSION } from '../../../shared/chat_pin_contract.js';
import { createPinnedChatMessage, pinnedChatMessageToRemote } from './pinnedMessagePolicy.js';
import {
  createPinnedMessageRemoteStorage,
  pinnedMessageScope,
} from './pinnedMessageSync.js';

function message(messageRef = 'run:req-1:assistant') {
  return createPinnedChatMessage({
    agent: { id: 'kasumi', displayName: 'Kasumi' },
    message: {
      messageRef,
      sessionId: 'session-1',
      role: 'assistant',
      timestamp: '2026-10-24T00:00:00.000Z',
      content: `Pinned ${messageRef}`,
    },
    messageKey: messageRef,
    now: new Date('2026-10-24T00:01:00.000Z'),
  });
}

function response(status, revision, scopeToken, pin, { conflict = false, deleted = false } = {}) {
  return {
    status,
    async json() {
      return {
        ok: status === 200,
        ...(status === 409 ? { error_code: 'chat_pin_conflict' } : {}),
        schema_version: CHAT_PIN_SCHEMA_VERSION,
        revision,
        scopes: [{
          scope_token: scopeToken,
          revision,
          updated_at: revision ? '2026-10-24T00:01:00.000Z' : null,
          deleted,
          pin: deleted ? null : pin,
          conflict,
        }],
      };
    },
  };
}

test('pinnedMessageScope is stable and isolates repointed endpoints', () => {
  const first = pinnedMessageScope('hashi3', 'kasumi', 'https://first.invalid');
  assert.equal(first, pinnedMessageScope('hashi3', 'kasumi', 'https://first.invalid'));
  assert.notEqual(first, pinnedMessageScope('hashi3', 'kasumi', 'https://second.invalid'));
  assert.notEqual(first, pinnedMessageScope('hashi3', 'lily', 'https://first.invalid'));
});

test('remote pin pull hydrates an authoritative Workbench record', async () => {
  const scope = pinnedMessageScope('hashi3', 'kasumi');
  const expected = message();
  const requests = [];
  const remote = createPinnedMessageRemoteStorage({
    async fetch(url, options) {
      requests.push({ url, options, body: JSON.parse(options.body) });
      return response(200, 4, scope, pinnedChatMessageToRemote(expected));
    },
  });
  const result = await remote.pull([scope]);
  assert.equal(requests[0].url, '/api/chat/pins/sync');
  assert.equal(requests[0].options.credentials, 'same-origin');
  assert.equal(requests[0].body.scopes[0].known_revision, 0);
  assert.deepEqual(result.records[scope].pin, expected);
  remote.close();
});

test('explicit pin retries once from the authoritative revision after a conflict', async () => {
  const scope = pinnedMessageScope('hashi3', 'kasumi');
  const oldPin = message('run:old:assistant');
  const nextPin = message('run:new:assistant');
  const requests = [];
  const remote = createPinnedMessageRemoteStorage({
    async fetch(url, options) {
      const body = JSON.parse(options.body);
      requests.push(body);
      if (requests.length === 1) {
        return response(409, 3, scope, pinnedChatMessageToRemote(oldPin), { conflict: true });
      }
      return response(200, 4, scope, pinnedChatMessageToRemote(nextPin));
    },
  });
  const result = await remote.write(scope, nextPin);
  assert.equal(result.ok, true);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].scopes[0].mutation.base_revision, 0);
  assert.equal(requests[1].scopes[0].mutation.base_revision, 3);
  assert.equal(
    requests[0].scopes[0].mutation.client_mutation_id,
    requests[1].scopes[0].mutation.client_mutation_id,
  );
  assert.deepEqual(result.records[scope].pin, nextPin);
  remote.close();
});

test('legacy migration adopts only an empty service scope and never retries over an existing pin', async () => {
  const scope = pinnedMessageScope('hashi3', 'kasumi');
  const existing = message('run:existing:assistant');
  const legacy = message('run:legacy:assistant');
  const requests = [];
  const remote = createPinnedMessageRemoteStorage({
    async fetch(url, options) {
      requests.push(JSON.parse(options.body));
      return response(200, 7, scope, pinnedChatMessageToRemote(existing));
    },
  });
  const result = await remote.write(scope, legacy, {
    adoptIfEmpty: true,
    retryConflict: false,
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].scopes[0].mutation.adopt_if_empty, true);
  assert.deepEqual(result.records[scope].pin, existing);
  remote.close();
});
