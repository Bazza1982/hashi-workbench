import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import { WORKBENCH_UI_TEXT } from './workbenchText.js';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

// React decides once, at module load, whether it can rely on the native input
// event. Install a DOM before importing it so the panel behaves the way it
// does in a browser.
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

const { default: InstanceRestartActions } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { default } from './InstanceRestartActions.jsx';",
});

const ui = WORKBENCH_UI_TEXT.en;

const FINISHED_REBOOT = {
  action: 'reboot',
  mode: 'max',
  operation_id: 'e'.repeat(32),
  status: 'completed',
  terminal: true,
  remote: { status: 'pending' },
};

async function render(restartProgress) {
  const dom = new JSDOM('<!doctype html><div class="app"><div id="root"></div></div>', {
    url: 'https://workbench.test/',
    pretendToBeVisual: true,
  });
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
  const root = createRoot(dom.window.document.getElementById('root'));
  await act(async () => {
    root.render(React.createElement(InstanceRestartActions, {
      ui,
      instanceLabel: 'HASHI A',
      restartProgress,
      canHotRestart: true,
      canColdRestart: false,
      onRestart: async () => {},
    }));
  });
  const text = dom.window.document.body.textContent;
  return {
    text,
    async close() {
      await act(async () => root.unmount());
      dom.window.close();
      for (const [key, descriptor] of Object.entries(previous)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
      }
    },
  };
}

test('a finished reboot whose Remote stayed behind says so where the Remote is restarted', async () => {
  const page = await render({ ...FINISHED_REBOOT,
    remote: { status: 'failed', reason: 'remote_commit_mismatch' } });
  try {
    assert.match(page.text, /its Remote is still on the old version/u);
  } finally {
    await page.close();
  }
});

test('an unconfirmed Remote restart is stated as unconfirmed, not as a failure', async () => {
  const page = await render({ ...FINISHED_REBOOT,
    remote: { status: 'unconfirmed', reason: 'remote_health_unconfirmed' } });
  try {
    assert.match(page.text, /could not be confirmed/u);
  } finally {
    await page.close();
  }
});

test('a queued or clean Remote catch-up leaves the panel silent', async () => {
  for (const remote of [{ status: 'pending' }, { status: 'restarted' }, undefined]) {
    const page = await render({ ...FINISHED_REBOOT, remote });
    try {
      assert.doesNotMatch(page.text, /still on the old version|could not be confirmed/u,
        `remote=${JSON.stringify(remote)} must not raise a false alarm`);
    } finally {
      await page.close();
    }
  }
});
