import assert from 'node:assert/strict';
import test from 'node:test';

import { compactObservedChatState, retainChatMessages } from './chatRetentionPolicy.js';

test('a settled activity within the existing retention budget remains available', () => {
  const message = { activityTransient: true, activityRequestId: 'run', channel: 'thinking',
    content: 'x'.repeat(3 * 1024 * 1024) };
  const state = { sessionId: 'session', contextGeneration: 1, messages: [message],
    requestPresentations: { run: { requestId: 'run', activityComplete: true } } };
  assert.equal(compactObservedChatState(state).messages[0], message);
});

test('user-requested paged history is not silently truncated by a browser cache ceiling', () => {
  const history = Array.from({ length: 2201 }, (_, index) => ({
    messageRef: `history-${index}`,
    isHistorical: true,
  }));
  assert.equal(retainChatMessages(history).length, history.length);
});
