// The list answers a delete from a read that can land after a newer one. This
// pins the ordering rule: an older answer never describes a newer state.
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

let Mode;
test.before(async () => {
  ({ default: Mode } = await loadJsxModule({
    fromUrl: import.meta.url,
    contents: "export { default } from './BlackboardMode.jsx';",
  }));
});

const BOARD_ONE = { blackboard_id: 'bb-1', blackboardId: 'bb-1', title: 'Quarterly numbers', instance: 'inst-a' };
const BOARD_TWO = { blackboard_id: 'bb-2', blackboardId: 'bb-2', title: 'Second board', instance: 'inst-a' };

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const flush = async () => {
  await act(async () => {
    await new Promise((done) => setTimeout(done, 0));
  });
};

const until = async (check, label) => {
  for (let n = 0; n < 200; n += 1) {
    if (check()) return;
    await flush();
  }
  throw new Error(`timed out waiting for ${label}`);
};

async function open(t) {
  const dom = new JSDOM('<div id="root"></div>', {
    url: 'https://workbench.invalid/',
    pretendToBeVisual: true,
  });
  const previous = {};
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
    Event: dom.window.Event,
    MouseEvent: dom.window.MouseEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
    previous[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const root = createRoot(document.getElementById('root'));
  t.after(async () => {
    await act(async () => root.unmount());
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  return { root, document: dom.window.document };
}

test('a list answer that lands after a newer delete never restores the row', async (t) => {
  const reads = [];
  const client = {
    remove: async () => ({}),
    list: () => {
      const read = deferred();
      reads.push(read);
      return read.promise;
    },
  };
  const { root, document } = await open(t);
  await act(async () => {
    root.render(React.createElement(Mode, { instance: 'inst-a', language: 'en', client }));
  });
  assert.equal(reads.length, 1, 'the list loads once');
  await act(async () => {
    reads[0].resolve([BOARD_ONE, BOARD_TWO]);
    await reads[0].promise;
  });
  const rowButton = (title) =>
    [...document.querySelectorAll('.blackboard-history li')]
      .find((row) => row.textContent.includes(title))
      .querySelector('[data-blackboard-action="delete-board"]');

  // First delete: its read is answered from a snapshot that still has both rows.
  await act(async () => {
    rowButton('Quarterly numbers').click();
  });
  await until(() => reads.length === 2, 'the list read the first delete asks for');

  // Second delete: its read is answered first and says the list is empty.
  await act(async () => {
    rowButton('Second board').click();
  });
  await until(() => reads.length === 3, 'the list read the second delete asks for');
  await act(async () => {
    reads[2].resolve([]);
    await reads[2].promise;
  });
  await until(() => document.querySelector('[data-blackboard-welcome]') !== null, 'the empty list');

  // The older answer arrives last carrying the row the newer delete removed.
  await act(async () => {
    reads[1].resolve([BOARD_TWO]);
    await reads[1].promise;
  });
  await flush();
  assert.equal(document.querySelectorAll('.blackboard-history li').length, 0);
  assert.equal(document.querySelector('[data-blackboard-welcome]') !== null, true);
  assert.equal(document.querySelector('[data-blackboard-history-state="failed"]'), null);
});

test('a delete whose list read fails keeps the row out and says the list is unconfirmed', async (t) => {
  const reads = [];
  const client = {
    remove: async () => ({}),
    list: () => {
      const read = deferred();
      reads.push(read);
      return read.promise;
    },
  };
  const { root, document } = await open(t);
  await act(async () => {
    root.render(React.createElement(Mode, { instance: 'inst-a', language: 'en', client }));
  });
  await act(async () => {
    reads[0].resolve([BOARD_ONE]);
    await reads[0].promise;
  });

  await act(async () => {
    document.querySelector('[data-blackboard-action="delete-board"]').click();
  });
  await flush();
  await flush();
  assert.equal(reads.length, 2, 'the delete asked for the list');
  await act(async () => {
    reads[1].resolve(null);
    await reads[1].promise;
  });
  await flush();
  await flush();
  assert.equal(document.querySelectorAll('.blackboard-history li').length, 0, 'the deleted row is gone');
  assert.equal(
    document.querySelector('[data-blackboard-welcome]'),
    null,
    'an unconfirmed list is never presented as empty',
  );
  assert.notEqual(document.querySelector('[data-blackboard-history-state="failed"]'), null);
});
