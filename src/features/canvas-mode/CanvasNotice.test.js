import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

const { CanvasNotice, canvasNoticeKind } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { CanvasNotice, canvasNoticeKind } from './CanvasNotice.jsx';",
});

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const wait = (ms) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

function mount(element) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://workbench.example/#wb/canvas' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(dom.window.document.getElementById('root'));
  return { dom, root };
}

test('a status notice closes itself and can also be dismissed by hand', async () => {
  let dismissed = 0;
  const { dom, root } = mount();
  await act(async () => {
    root.render(React.createElement(CanvasNotice, {
      kind: 'status', noticeKey: 'tidied', dismissLabel: 'Close', autoDismissMs: 30,
      onDismiss: () => { dismissed += 1; },
    }, React.createElement('div', { className: 'canvas-notice', role: 'status' }, 'Layout tidied')));
  });
  await flush();

  const frame = dom.window.document.querySelector('.canvas-notice-frame');
  assert.ok(frame, 'the notice renders inside a dismissable frame');
  assert.equal(frame.getAttribute('data-notice-kind'), 'status');
  const button = frame.querySelector('button.canvas-notice-dismiss');
  assert.ok(button, 'the notice carries a close control');
  assert.equal(button.getAttribute('aria-label'), 'Close');
  assert.equal(button.textContent, '×');

  await wait(60);
  assert.equal(dismissed, 1, 'a status notice expires on its own');

  await act(async () => { button.click(); });
  assert.equal(dismissed, 2, 'the close control dismisses the same notice');

  await act(async () => root.unmount());
  delete globalThis.window;
  delete globalThis.document;
});

test('a failure notice never expires on its own', async () => {
  let dismissed = 0;
  const { dom, root } = mount();
  await act(async () => {
    root.render(React.createElement(CanvasNotice, {
      kind: 'alert', noticeKey: 'tidy_failed', dismissLabel: 'Close', autoDismissMs: 30,
      onDismiss: () => { dismissed += 1; },
    }, React.createElement('div', { className: 'canvas-notice', role: 'alert' }, 'Could not tidy the layout')));
  });
  await flush();
  await wait(80);
  assert.equal(dismissed, 0, 'an error stays readable until someone closes it');

  const button = dom.window.document.querySelector('button.canvas-notice-dismiss');
  await act(async () => { button.click(); });
  assert.equal(dismissed, 1);

  await act(async () => root.unmount());
  delete globalThis.window;
  delete globalThis.document;
});

test('an empty condition renders no frame and no stray close control', async () => {
  const { dom, root } = mount();
  await act(async () => {
    root.render(React.createElement(CanvasNotice, {
      kind: 'status', noticeKey: 'nothing', dismissLabel: 'Close', onDismiss: () => {},
    }, null));
  });
  await flush();
  assert.equal(dom.window.document.querySelector('.canvas-notice-frame'), null);
  assert.equal(dom.window.document.querySelector('button'), null);
  await act(async () => root.unmount());
  delete globalThis.window;
  delete globalThis.document;
});

test('a notice that shows up later gets its own window, not a spent one', async () => {
  let dismissed = 0;
  const { dom, root: reactRoot } = mount();
  const render = (show) => reactRoot.render(React.createElement(CanvasNotice, {
    kind: 'status', noticeKey: 'recovered', dismissLabel: 'Close', autoDismissMs: 120,
    onDismiss: () => { dismissed += 1; },
  }, show ? React.createElement('div', { className: 'canvas-notice', role: 'status' }, 'Recovered') : null));

  await act(async () => { render(false); });
  await flush();
  await wait(150);
  assert.equal(dismissed, 0, 'an empty notice must not run a clock at all');

  await act(async () => { render(true); });
  await flush();
  assert.ok(dom.window.document.querySelector('.canvas-notice-frame'), 'the late notice is on screen');
  assert.equal(dismissed, 0, 'the clock starts when the notice appears');
  await wait(60);
  assert.equal(dismissed, 0, 'the late notice is still inside its own window');
  await wait(120);
  assert.equal(dismissed, 1, 'the late notice still clears itself');

  await act(async () => reactRoot.unmount());
  delete globalThis.window;
  delete globalThis.document;
});

test('the same result produced again restarts the clock', async () => {
  let dismissed = 0;
  const { dom, root: reactRoot } = mount();
  const render = (noticeToken) => reactRoot.render(React.createElement(CanvasNotice, {
    kind: 'status', noticeKey: 'tidy_unchanged', noticeToken, dismissLabel: 'Close', autoDismissMs: 100,
    onDismiss: () => { dismissed += 1; },
  }, React.createElement('div', { className: 'canvas-notice', role: 'status' }, 'Layout is already tidy.')));

  await act(async () => { render({ appearance: 1 }); });
  await flush();
  await wait(60);
  assert.equal(dismissed, 0);

  // Same wording, same operation, but this is a second appearance on screen.
  await act(async () => { render({ appearance: 2 }); });
  await wait(60);
  assert.equal(dismissed, 0, 'the second result was not cut short by the first timer');
  await wait(100);
  assert.equal(dismissed, 1, 'the second result expires after its own window');

  await act(async () => reactRoot.unmount());
  delete globalThis.window;
  delete globalThis.document;
});

test('re-rendering the same notice does not extend its window', async () => {
  let dismissed = 0;
  const { dom, root: reactRoot } = mount();
  const token = { appearance: 1 };
  const render = () => reactRoot.render(React.createElement(CanvasNotice, {
    kind: 'status', noticeKey: 'tidied', noticeToken: token, dismissLabel: 'Close', autoDismissMs: 160,
    onDismiss: () => { dismissed += 1; },
  }, React.createElement('div', { className: 'canvas-notice', role: 'status' }, 'Layout tidied.')));

  await act(async () => { render(); });
  await flush();
  await wait(60);
  assert.equal(dismissed, 0);
  // An unrelated render keeps the same appearance: the clock is not restarted,
  // otherwise a busy board would keep a status notice alive forever.
  await act(async () => { render(); });
  await wait(120);
  assert.equal(dismissed, 1, 'the notice expired on its original schedule');

  await act(async () => reactRoot.unmount());
  delete globalThis.window;
  delete globalThis.document;
});

test('the notice kind matches the failure wording of every Canvas status', () => {
  ['tidied', 'tidy_unchanged', 'switched', 'compiled', 'run_submitted', 'cleared', 'renamed']
    .forEach((status) => assert.equal(canvasNoticeKind(status), 'status', status));
  ['tidy_failed', 'switch_failed', 'compile_failed', 'run_failed', 'import_conflict',
    'polish_unavailable', 'bluebox_export_saved_only', 'clear_failed']
    .forEach((status) => assert.equal(canvasNoticeKind(status), 'alert', status));
  assert.equal(canvasNoticeKind(undefined), 'status');
});
