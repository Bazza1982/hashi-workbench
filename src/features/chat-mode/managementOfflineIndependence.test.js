import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

const { useInsightsManagement, useWorkzoneManagement } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: `
    export { useInsightsManagement } from './InsightsManagement.jsx';
    export { useWorkzoneManagement } from './WorkzoneManagement.jsx';
  `,
});

async function renderProbe(Probe) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://workbench.test/', pretendToBeVisual: true });
  const replacements = {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async () => { throw new Error('unexpected backend request'); },
  };
  const saved = Object.fromEntries(Object.keys(replacements).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(replacements)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const root = createRoot(dom.window.document.getElementById('root'));
  try {
    await act(async () => { root.render(React.createElement(Probe)); });
    return { dom };
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
  }
}

test('insights management stays available without a live online signal (F114)', async () => {
  let result = null;
  function Probe() {
    const management = useInsightsManagement({
      agentId: 'momo', connectionId: 'hashi3', connectionScope: 'https://hashi3.invalid',
      language: 'en', refresh: () => {},
    });
    result = management.available;
    return null;
  }
  await renderProbe(Probe);
  assert.equal(result, true, 'insights management does not require online');
});

test('workzone management stays available without a live online signal (F114)', async () => {
  let result = null;
  function Probe() {
    const management = useWorkzoneManagement({
      agentId: 'momo', connectionId: 'hashi3', connectionScope: 'https://hashi3.invalid',
      language: 'en', refresh: () => {},
      workzone: { management_supported: true, revision: 7, slots: [{ slot: 'main', path: 'C:/work/main' }] },
      registryState: {},
    });
    result = management.available;
    return null;
  }
  await renderProbe(Probe);
  assert.equal(result, true, 'workzone management does not require online');
});

test('management still requires a resolvable connection identity (F114)', async () => {
  let result = null;
  function Probe() {
    const management = useInsightsManagement({
      agentId: 'momo', connectionId: '', connectionScope: '', language: 'en', refresh: () => {},
    });
    result = management.available;
    return null;
  }
  await renderProbe(Probe);
  assert.equal(result, false);
});
