// A background preload that fails must stay out of the transcript: nobody asked
// for the saved readings yet, so an ordinary chat has nothing to apologise for.
// The failure line belongs to the "show more readings" action alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

const LOAD_FAILED_ZH = '暂时无法加载已保存的朗读录音。';

let Harness;

test.before(async () => {
  ({ default: Harness } = await loadJsxModule({
    fromUrl: import.meta.url,
    contents: `
      import React from 'react';
      import { useSavedReadings, savedReadingsLoadErrorVisible } from './ReadingCards.jsx';
      import { readingText } from './readingText.js';
      import { configureReadingConnection } from './readingPlayback.js';
      configureReadingConnection('inst-a');
      export default function Harness({ agent }) {
        const saved = useSavedReadings(agent, { readOnly: false });
        const text = readingText('zh-CN');
        const visible = savedReadingsLoadErrorVisible({ readOnly: false, loadError: saved.loadError, hasMore: Boolean(saved.next) });
        return React.createElement('div', null,
          React.createElement('button', { type: 'button', 'data-action': 'more', onClick: () => void saved.more() }, text.more),
          React.createElement('span', { 'data-testid': 'next' }, saved.next || ''),
          React.createElement('span', { 'data-testid': 'flag' }, saved.loadError ? 'true' : 'false'),
          React.createElement('span', { role: 'status', 'data-testid': 'banner' }, visible ? text.loadFailed : ''));
      }
    `,
  }));
});

const flush = async () => {
  await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
};

const until = async (check, label) => {
  for (let n = 0; n < 200; n += 1) {
    if (check()) return;
    await flush();
  }
  throw new Error('timed out waiting for ' + label);
};

const page = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => 'application/json' },
  json: async () => body,
});

function stubFetch(handler) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  Object.defineProperty(globalThis, 'fetch', { value: handler, configurable: true, writable: true });
  return () => {
    if (previous) Object.defineProperty(globalThis, 'fetch', previous);
    else delete globalThis.fetch;
  };
}

async function open(t) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.invalid/', pretendToBeVisual: true });
  const previous = {};
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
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

const bannerText = (document) => document.querySelector('[data-testid="banner"]').textContent;
const flagText = (document) => document.querySelector('[data-testid="flag"]').textContent;

test('a preload that fails on open never paints the failure line', async (t) => {
  const restore = stubFetch(async () => { throw new Error('network down'); });
  t.after(restore);
  const { root, document } = await open(t);
  await act(async () => { root.render(React.createElement(Harness, { agent: 'preload-network' })); });
  await flush();
  await flush();
  assert.equal(bannerText(document), '', 'an automatic preload failure must not reach the transcript');
  assert.equal(flagText(document), 'false', 'the silent preload must not leave an error flag behind');
  assert.equal(document.body.textContent.includes(LOAD_FAILED_ZH), false);
});

test('a 503 on the automatic preload stays quiet as well', async (t) => {
  const restore = stubFetch(async () => page({ ok: false, error_code: 'speech_response_invalid' }, 503));
  t.after(restore);
  const { root, document } = await open(t);
  await act(async () => { root.render(React.createElement(Harness, { agent: 'preload-503' })); });
  await flush();
  await flush();
  assert.equal(bannerText(document), '');
  assert.equal(flagText(document), 'false');
  assert.equal(document.body.textContent.includes(LOAD_FAILED_ZH), false);
});

test('a "show more" that fails still reports next to the button and clears on retry', async (t) => {
  let attempts = 0;
  const restore = stubFetch(async (url) => {
    if (String(url).includes('before=')) {
      attempts += 1;
      return attempts === 1
        ? page({ ok: false, error_code: 'speech_response_invalid' }, 503)
        : page({ ok: true, next: '', records: [] });
    }
    return page({ ok: true, next: 'cursor-1', records: [] });
  });
  t.after(restore);
  const { root, document } = await open(t);
  await act(async () => { root.render(React.createElement(Harness, { agent: 'show-more' })); });
  await until(() => document.querySelector('[data-testid="next"]').textContent === 'cursor-1', 'the first page');
  assert.equal(bannerText(document), '');

  await act(async () => { document.querySelector('[data-action="more"]').click(); });
  await flush();
  await flush();
  assert.equal(bannerText(document), LOAD_FAILED_ZH, 'an action the member took may report its own failure');
  assert.equal(flagText(document), 'true');

  await act(async () => { document.querySelector('[data-action="more"]').click(); });
  await flush();
  await flush();
  assert.equal(bannerText(document), '', 'a successful retry clears the line');
  assert.equal(flagText(document), 'false');
  assert.equal(attempts, 2);
});
