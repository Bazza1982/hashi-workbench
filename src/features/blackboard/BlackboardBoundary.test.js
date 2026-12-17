import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

const bootstrap = new JSDOM('<div></div>', { url: 'http://localhost/' });
for (const [key, value] of Object.entries({
  window: bootstrap.window,
  document: bootstrap.window.document,
  navigator: bootstrap.window.navigator,
})) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
const ReactModule = await import('react');
const React = ReactModule.default;
const { act } = ReactModule;
const { createRoot } = await import('react-dom/client');

const { default: BlackboardBoundary } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { default } from './BlackboardBoundary.jsx';",
});

async function renderBoundary() {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://workbench.test/' });
  const reloads = [];
  const resets = [];
  const previous = {};
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    previous[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  // jsdom's Location.reload is non-configurable and throws "not implemented";
  // the boundary accepts an injected reload hook, so record through that.
  const reloadHook = () => { reloads.push(true); };
  // A child that throws during render, toggled per test.
  const childState = { throwIt: null };
  function Flaky() {
    if (childState.throwIt) throw childState.throwIt;
    return React.createElement('div', null, 'blackboard alive');
  }
  const root = createRoot(dom.window.document.getElementById('root'));
  const consoleErrors = [];
  const originalError = console.error;
  console.error = (...args) => consoleErrors.push(args);
  await act(async () => {
    root.render(React.createElement(BlackboardBoundary, {
      onReset: () => resets.push(true),
      reload: reloadHook,
      text: { reload: 'Reload' },
    }, React.createElement(Flaky)));
  });
  console.error = originalError;
  return {
    dom,
    reloads,
    resets,
    childState,
    rerender: async () => {
      await act(async () => {
        root.render(React.createElement(BlackboardBoundary, {
          onReset: () => resets.push(true),
          reload: reloadHook,
          text: { reload: 'Reload' },
        }, React.createElement(Flaky)));
      });
    },
    restore() {
      for (const [key, descriptor] of Object.entries(previous)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      }
    },
  };
}

function clickReloadButton(dom) {
  const button = dom.window.document.querySelector('.blackboard-fallback-actions button');
  assert.ok(button, 'fallback Reload button must be rendered');
  button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
}

test('chunk-load failure: Reload triggers a real page reload, not a state reset', async () => {
  const h = await renderBoundary();
  h.childState.throwIt = new Error('Failed to fetch dynamically imported module: /assets/blackboard-abc123.js');
  await h.rerender();
  assert.match(h.dom.window.document.body.textContent, /blackboard unavailable/i);
  clickReloadButton(h.dom);
  assert.deepEqual(h.reloads, [true], 'window.location.reload must fire');
  assert.deepEqual(h.resets, [], 'state reset must NOT run for chunk errors (lazy promise is cached)');
  h.restore();
});

test('ordinary render error: Reload resets React state as before', async () => {
  const h = await renderBoundary();
  h.childState.throwIt = new Error('TypeError: cannot read properties of undefined');
  await h.rerender();
  assert.match(h.dom.window.document.body.textContent, /blackboard unavailable/i);
  h.childState.throwIt = null;
  clickReloadButton(h.dom);
  assert.deepEqual(h.reloads, [], 'no page reload for ordinary errors');
  assert.deepEqual(h.resets, [true], 'onReset still fires');
  await h.rerender();
  assert.match(h.dom.window.document.body.textContent, /blackboard alive/, 'children render again after reset');
  h.restore();
});
