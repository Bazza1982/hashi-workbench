// The chat panel only re-renders when one of its inputs changed. These cases
// pin the comparison that decides it: unchanged data keeps its identity, a real
// change always comes through, and handler props — including the callbacks that
// arrive inside a fresh callback object — are dispatched live.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  panelHandlerDispatchers, retainPanelInputs, samePanelValue, stabilizePanelInputs,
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

test('a rebuilt callback object keeps its identity and still reaches the newest closure', () => {
  const latest = { current: null };
  const dispatch = panelHandlerDispatchers(latest);
  // The shape App and ChatMode hand over: a plain object carrying closures.
  const build = navigate => ({
    liveCall: { busy: false, openEntry: () => navigate, startCall: () => navigate },
    historyNavigation: { canNext: false, onNext: () => navigate, onQuote: () => navigate },
    language: 'en',
  });
  latest.current = build('agent-1');
  const held = retainPanelInputs(null, stabilizePanelInputs(build('agent-1'), dispatch));
  // A background commit rebuilds both objects with brand new closures.
  const rebuilt = stabilizePanelInputs(build('agent-1'), dispatch);
  const retained = retainPanelInputs(held, rebuilt);
  assert.equal(retained.liveCall, held.liveCall, 'an equal callback object does not re-render the panel');
  assert.equal(retained.historyNavigation, held.historyNavigation);
  assert.equal(retained.language, 'en');
  // Switching Agent commits new closures; the retained identity must call them.
  latest.current = build('agent-2');
  assert.equal(held.liveCall.openEntry(), 'agent-2');
  assert.equal(held.liveCall.startCall(), 'agent-2');
  assert.equal(held.historyNavigation.onNext(), 'agent-2');
  assert.equal(held.historyNavigation.onQuote(), 'agent-2');
});

test('only plain data compares by content; anything else compares by reference', () => {
  class Handle { constructor() { this.active = false; } }
  const element = { $$typeof: Symbol.for('react.element'), type: 'div', props: {} };
  const shared = new Date(1000);
  assert.equal(samePanelValue(new Date(1000), new Date(1000)), false, 'a new Date is a new input');
  assert.equal(samePanelValue(new Map([['a', 1]]), new Map([['a', 1]])), false);
  assert.equal(samePanelValue(new Set([1]), new Set([1])), false);
  assert.equal(samePanelValue(/a/u, /a/u), false);
  assert.equal(samePanelValue(new Handle(), new Handle()), false, 'a class instance is not plain data');
  assert.equal(samePanelValue(element, { ...element }), false, 'a rebuilt element re-renders the panel');
  assert.equal(samePanelValue(shared, shared), true, 'the same reference is still the same input');
  assert.equal(samePanelValue(() => 'a', () => 'a'), false, 'two closures are never the same input');
  assert.equal(samePanelValue([1, 2], [1, 2]), true);
  assert.equal(samePanelValue([1, 2], [2, 1]), false);
  assert.equal(samePanelValue('a', 'a'), true);
  assert.equal(samePanelValue(null, {}), false);
  // A data prop carrying one of them re-renders instead of being swallowed.
  const previous = { panel: { at: new Date(1000), state: new Set([1]) } };
  const next = { panel: { at: new Date(1000), state: new Set([1]) } };
  assert.equal(retainPanelInputs(previous, next).panel, next.panel,
    'a fresh Date or Set is handed to the panel instead of the stale one');
});
