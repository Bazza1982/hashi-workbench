import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

const { NoticeDismiss } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { NoticeDismiss } from './NoticeDismiss.jsx';",
});

function mount() {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://workbench.example/' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(dom.window.document.getElementById('root'));
  return { dom, root };
}

test('the shared close control is a named button that reports its dismissal', async () => {
  let dismissed = 0;
  const { dom, root } = mount();
  await act(async () => {
    root.render(React.createElement(NoticeDismiss, {
      label: 'Close', onDismiss: () => { dismissed += 1; },
    }));
  });
  const button = dom.window.document.querySelector('button.notice-dismiss');
  assert.ok(button, 'the control renders with the shared class');
  assert.equal(button.getAttribute('aria-label'), 'Close');
  assert.equal(button.getAttribute('title'), 'Close');
  assert.equal(button.textContent, '×');
  await act(async () => { button.click(); });
  assert.equal(dismissed, 1);
  await act(async () => root.unmount());
  delete globalThis.window;
  delete globalThis.document;
});

test('a notice without a dismissal handler renders no control', async () => {
  const { dom, root } = mount();
  await act(async () => {
    root.render(React.createElement(NoticeDismiss, { label: 'Close' }));
  });
  assert.equal(dom.window.document.querySelector('button'), null);
  await act(async () => root.unmount());
  delete globalThis.window;
  delete globalThis.document;
});
