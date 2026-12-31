// The chat panel only re-renders when one of its inputs changed. These cases
// pin the comparison that decides it: unchanged data keeps its identity, a real
// change always comes through, and handler props are dispatched live.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  panelHandlerDispatchers, retainPanelInputs, samePanelValue,
} from './agentPanelIsolation.js';

test('the same content keeps its previous identity even when rebuilt', () => {
  const previous = {
    state: { messages: [{ content: 'hello', at: 1 }], sessionId: 's1' },
    session: { session_id: 's1', context_generation: 2 },
    ui: { send: 'Send' },
    readOnly: false,
    language: 'zh-CN',
  };
  const rebuilt = {
    state: { messages: [{ content: 'hello', at: 1 }], sessionId: 's1' },
    session: { session_id: 's1', context_generation: 2 },
    ui: { send: 'Send' },
    readOnly: false,
    language: 'zh-CN',
  };
  const retained = retainPanelInputs(previous, rebuilt);
  assert.equal(retained.state, previous.state, 'an equal slice keeps its reference');
  assert.equal(retained.session, previous.session);
  assert.equal(retained.ui, previous.ui);
  assert.equal(retained.readOnly, false);
});

test('a real change always produces a new input', () => {
  const previous = { state: { messages: [] }, session: { session_id: 's1' } };
  const next = { state: { messages: [{ content: 'new' }] }, session: { session_id: 's1' } };
  const retained = retainPanelInputs(previous, next);
  assert.equal(retained.state, next.state, 'a new message re-renders the panel');
  assert.equal(retained.session, previous.session, 'the untouched session keeps its reference');
});

test('handlers are never the reason to re-render, and they call the newest closure', () => {
  const first = { onSend: () => 'stale', label: 'a' };
  const second = { onSend: () => 'fresh', label: 'a' };
  const latest = { current: first };
  const dispatch = panelHandlerDispatchers(latest);
  const firstHandler = dispatch('onSend');
  latest.current = second;
  assert.equal(dispatch('onSend'), firstHandler, 'the dispatcher identity never changes');
  assert.equal(firstHandler(), 'fresh', 'the stable dispatcher calls the newest handler');
  assert.equal(retainPanelInputs({ sent: firstHandler }, { sent: dispatch('onSend') }).sent, firstHandler);
});

test('functions inside data values are ignored, other leaves are compared', () => {
  const previous = { call: { active: false, start: () => {} } };
  const next = { call: { active: false, start: () => {} } };
  assert.equal(samePanelValue(previous.call, next.call), true,
    'a rebuilt handle with equal data is the same input');
  assert.equal(samePanelValue(previous.call, { active: true, start: () => {} }), false);
  assert.equal(samePanelValue([1, 2], [1, 2]), true);
  assert.equal(samePanelValue([1, 2], [2, 1]), false);
  assert.equal(samePanelValue('a', 'a'), true);
  assert.equal(samePanelValue(null, {}), false);
});
