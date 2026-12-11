import test from 'node:test';
import assert from 'node:assert/strict';

import {
  captureRequestOperation,
  requestOperationIsCurrent,
  requestScopedUpdater,
  requestStateNoticeReducer,
} from './requestOperationScopePolicy.js';

function fixture() {
  const environment = { namespace: 'connection-a/endpoint-a/auth-a/epoch-1', selecting: false };
  const agent = {
    sessionId: 'session-a',
    contextGeneration: 1,
    activeRequestId: 'request-a',
    isTyping: true,
    cancellingRequest: true,
    messages: [],
    requestPresentations: {
      'request-a': {
        sessionId: 'session-a',
        contextGeneration: 1,
        runId: 'run-a',
      },
    },
  };
  const operation = captureRequestOperation(environment, 'agent', agent, 'request-a');
  return { environment, agent, operation };
}

for (const [name, mutate] of [
  ['connection namespace', (environment) => { environment.namespace = 'connection-b'; }],
  ['selection in progress', (environment) => { environment.selecting = true; }],
  ['Session', (_environment, agent) => { agent.sessionId = 'session-b'; }],
  ['context generation', (_environment, agent) => { agent.contextGeneration = 2; }],
  ['request in the same Session', (_environment, agent) => { agent.activeRequestId = 'request-b'; }],
  ['Run identity', (_environment, agent) => { agent.requestPresentations['request-a'].runId = 'run-b'; }],
]) {
  test(`a late request result cannot commit after ${name} changes`, () => {
    const f = fixture();
    const update = requestScopedUpdater(f.operation, () => f.environment, (current) => ({
      ...current,
      activeRequestId: null,
      isTyping: false,
    }));
    const current = { agent: structuredClone(f.agent) };
    mutate(f.environment, current.agent);
    assert.equal(update(current), current);
    assert.equal(current.agent.isTyping, true);
  });
}

test('matching request commits once and updater-time validation cannot be skipped', () => {
  const f = fixture();
  const update = requestScopedUpdater(f.operation, () => f.environment, (current) => ({
    ...current,
    activeRequestId: null,
    isTyping: false,
  }));
  assert.equal(requestOperationIsCurrent(f.operation, f.environment, f.agent), true);
  const next = update({ agent: f.agent });
  assert.equal(next.agent.activeRequestId, null);
  assert.equal(next.agent.isTyping, false);
  const changedBeforeUpdater = { agent: { ...f.agent, contextGeneration: 99 } };
  assert.equal(update(changedBeforeUpdater), changedBeforeUpdater);
});

test('capture rejects an operation while connection selection is in progress', () => {
  const f = fixture();
  assert.throws(() => captureRequestOperation(
    { ...f.environment, selecting: true },
    'agent',
    f.agent,
    'request-a',
  ), /cancel_identity_unavailable/u);
});

test('a replayed scoped reducer cannot duplicate a stable request notice', () => {
  const f = fixture();
  const notice = {
    role: 'assistant',
    content: 'Cancelled',
    messageRef: 'request-cancel:request-a:run-a:cancelled',
    sessionId: 'session-a',
    contextGeneration: 1,
    requestId: 'request-a',
    runId: 'run-a',
  };
  const reduce = requestStateNoticeReducer({
    activeRequestId: null,
    isTyping: false,
    cancellingRequest: false,
  }, [notice]);
  const once = reduce(f.agent);
  const replayed = reduce(once);
  assert.equal(once.messages.length, 1);
  assert.equal(replayed, once);
  assert.deepEqual(replayed.messages[0], notice);
});
