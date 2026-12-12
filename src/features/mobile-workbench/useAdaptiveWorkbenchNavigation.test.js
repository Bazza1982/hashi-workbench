import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { useAdaptiveWorkbenchNavigation } from './useAdaptiveWorkbenchNavigation.js';

function createHarness() {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.example' });
  const changes = {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = Object.fromEntries(
    Object.keys(changes).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  for (const [key, value] of Object.entries(changes)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }

  let root = null;
  function Probe({ props }) {
    useAdaptiveWorkbenchNavigation(props);
    return null;
  }

  return {
    async render(props) {
      if (!root) root = createRoot(dom.window.document.getElementById('root'));
      await act(async () => {
        root.render(React.createElement(Probe, { props }));
      });
    },
    async close() {
      if (root) {
        await act(async () => {
          root.unmount();
        });
        root = null;
      }
      for (const key of Object.keys(changes)) {
        if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
        else delete globalThis[key];
      }
      dom.window.close();
    },
  };
}

test('adaptive route sync waits until route.agentId exists in agents', async () => {
  const harness = createHarness();
  const calls = [];
  const baseProps = {
    adaptive: true,
    route: { tab: 'chats', agentId: 'angie', pane: 'chat' },
    navigate: () => {},
    layout: 'telegram',
    setLayout: () => {},
    telegramActiveId: null,
    setTelegramActiveId: (id) => { calls.push(id); },
  };

  try {
    await harness.render({ ...baseProps, agents: [] });
    assert.deepEqual(calls, [], 'empty agents must not trigger setTelegramActiveId');

    await harness.render({ ...baseProps, agents: [{ id: 'other' }] });
    assert.deepEqual(calls, [], 'unavailable route.agentId must not trigger setTelegramActiveId');

    await harness.render({ ...baseProps, agents: [{ id: 'other' }, { id: 'angie' }] });
    assert.deepEqual(calls, ['angie'], 'once route.agentId is available, sync fires exactly once');

    await harness.render({
      ...baseProps,
      telegramActiveId: 'angie',
      agents: [{ id: 'other' }, { id: 'angie' }],
    });
    assert.deepEqual(calls, ['angie'], 'matching telegramActiveId does not re-trigger sync');
  } finally {
    await harness.close();
  }
});
