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

const { GroupSourceSettings } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { GroupSourceSettings } from './GroupSourceSettings.jsx';",
});

const CONNECTION = { connectionId: 'conn-1', connectionScope: 'https://hashi.example:8443' };
const SOURCE = { ok: true, schema_version: 1, source: 'workbench', revision: 4, can_manage: true };
const SYNCED = { ok: true, direction: 'workbench_to_hashi', revision: 5, groups: 2, members: 3, skipped: [] };

async function settle() {
  for (let round = 0; round < 3; round += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  }
}

/** Answer like the server, recording what the page actually sent. */
function stubFetch(overrides = {}) {
  const calls = [];
  const handler = async (url, init = {}) => {
    const entry = {
      url: String(url),
      method: init.method || 'GET',
      headers: init.headers || {},
      body: init.body ? JSON.parse(init.body) : null,
    };
    calls.push(entry);
    const answer = overrides[`${entry.method} ${entry.url}`] || overrides[entry.url] || overrides.default;
    const payload = typeof answer === 'function' ? answer(entry) : answer;
    if (payload === undefined) throw new Error(`unexpected ${entry.method} ${entry.url}`);
    const status = payload.status || 200;
    return { ok: status >= 200 && status < 300, status, json: async () => payload.body ?? payload };
  };
  globalThis.fetch = handler;
  return calls;
}

async function render(props = {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const saved = new Map();
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    Event: dom.window.Event,
    CustomEvent: dom.window.CustomEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const events = [];
  dom.window.addEventListener('workbench:roster-source-changed', () => events.push('reload'));
  const root = createRoot(dom.window.document.getElementById('root'));
  await act(async () => root.render(
    React.createElement(GroupSourceSettings, { language: 'en', ...CONNECTION, ...props }),
  ));
  await settle();
  const one = selector => dom.window.document.querySelector(selector);
  return {
    document: dom.window.document,
    events,
    one,
    async chooseSource(value) {
      const select = one('#system-settings-group-source');
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value').set;
      await act(async () => {
        setter.call(select, value);
        select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      });
      await settle();
    },
    async chooseDirection(value) {
      const select = one('#system-settings-group-sync-direction');
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value').set;
      await act(async () => {
        setter.call(select, value);
        select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      });
      await settle();
    },
    async sync() {
      await act(async () => one('#system-settings-group-sync-run').dispatchEvent(
        new dom.window.Event('click', { bubbles: true }),
      ));
      await settle();
    },
    async close() {
      await act(async () => root.unmount());
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
      }
      dom.window.close();
    },
  };
}

test('the panel asks with this connection and shows the chosen source', async () => {
  const calls = stubFetch({ default: SOURCE });
  const view = await render();
  try {
    const read = calls.find(call => call.url === '/api/roster/v1/source');
    assert.equal(read.method, 'GET');
    assert.equal(read.headers['X-Workbench-Connection-Id'], 'conn-1');
    assert.equal(typeof read.headers['X-Workbench-Connection-Scope'], 'string');
    assert.equal(view.one('#system-settings-group-source').value, 'workbench');
  } finally {
    await view.close();
  }
});

test('choosing the instance saves it in one request and tells the roster to reload', async () => {
  const calls = stubFetch({
    default: SOURCE,
    'PUT /api/roster/v1/source': { ...SOURCE, source: 'hashi', revision: 5 },
  });
  const view = await render();
  try {
    await view.chooseSource('hashi');
    const write = calls.find(call => call.method === 'PUT');
    assert.deepEqual(write.body, { expected_revision: 4, source: 'hashi' });
    assert.equal(view.one('#system-settings-group-source').value, 'hashi');
    assert.deepEqual(view.events, ['reload']);
    // One request per action: no preview round, nothing to confirm afterwards.
    assert.equal(calls.filter(call => call.url === '/api/roster/v1/source').length, 2);
  } finally {
    await view.close();
  }
});

test('one click copies the groups across and says so', async () => {
  const calls = stubFetch({
    default: SOURCE,
    'POST /api/roster/v1/sync': SYNCED,
    'GET /api/roster/v1/source': SOURCE,
  });
  const view = await render();
  try {
    await view.chooseDirection('workbench_to_hashi');
    await view.sync();
    const posts = calls.filter(call => call.url === '/api/roster/v1/sync');
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].body, { direction: 'workbench_to_hashi' });
    assert.match(view.document.body.textContent, /Sync applied/);
    assert.match(view.one('#system-settings-group-sync-run').textContent, /Sync now/);
  } finally {
    await view.close();
  }
});

test('a copy that could not carry everyone says how many were left behind', async () => {
  stubFetch({
    default: SOURCE,
    'POST /api/roster/v1/sync': { ...SYNCED, skipped: ['m1', 'm2'] },
  });
  const view = await render();
  try {
    await view.sync();
    assert.match(view.document.body.textContent, /2/);
  } finally {
    await view.close();
  }
});

test('a caller who cannot manage is offered the LAN sign-in instead of a dead control', async () => {
  stubFetch({ default: { ...SOURCE, can_manage: false, login_available: true } });
  const view = await render();
  try {
    assert.equal(view.one('#system-settings-group-source').disabled, true);
    assert.equal(view.one('#system-settings-group-sync-run').disabled, true);
    assert.ok(view.one('#system-settings-operator-passphrase'));
  } finally {
    await view.close();
  }
});

test('a refused save puts the previous choice back and shows the reason', async () => {
  stubFetch({
    default: SOURCE,
    'PUT /api/roster/v1/source': { status: 409, body: { ok: false, error_code: 'group_source_revision_conflict' } },
  });
  const view = await render();
  try {
    await view.chooseSource('hashi');
    assert.equal(view.one('#system-settings-group-source').value, 'workbench');
    assert.match(view.document.body.textContent, /revision|changed/i);
  } finally {
    await view.close();
  }
});

test('without any connection the local setting still loads and offers the LAN sign-in', async () => {
  const calls = stubFetch({ default: { ...SOURCE, can_manage: false, login_available: true } });
  const view = await render({ connectionId: '', connectionScope: '' });
  try {
    // The setting lives on this Workbench, so reading it needs no instance.
    const read = calls.find(call => call.url === '/api/roster/v1/source');
    assert.equal(read.method, 'GET');
    assert.equal(read.headers['X-Workbench-Connection-Id'], '');
    assert.ok(view.one('#system-settings-operator-passphrase'));
    assert.equal(view.one('#system-settings-group-sync-run').disabled, true);
    assert.match(view.document.body.textContent, /needs a live connection/i);
  } finally {
    await view.close();
  }
});

test('an operator can move the source back to this Workbench while no instance is connected', async () => {
  const calls = stubFetch({
    default: { ...SOURCE, source: 'hashi' },
    'PUT /api/roster/v1/source': { ...SOURCE, source: 'workbench', revision: 5 },
  });
  const view = await render({ connectionId: '', connectionScope: '' });
  try {
    assert.equal(view.one('#system-settings-group-source').value, 'hashi');
    await view.chooseSource('workbench');
    const write = calls.find(call => call.method === 'PUT');
    assert.deepEqual(write.body, { expected_revision: 4, source: 'workbench' });
    assert.equal(view.one('#system-settings-group-source').value, 'workbench');
    assert.deepEqual(view.events, ['reload']);
  } finally {
    await view.close();
  }
});