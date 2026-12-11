import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

// React decides once, at module load, whether it can rely on the native input
// event. Install a DOM before importing it so simulated typing matches a real
// browser instead of the legacy polyfill.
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

const { HerProviderSettings } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { HerProviderSettings } from './HerProviderSettings.jsx';",
});

const PROVIDER = {
  name: 'vllm-lab',
  engine: 'openai-compatible-api',
  base_url: 'http://10.0.0.5:8000/v1',
  models: ['qwen3-32b'],
  default_model: 'qwen3-32b',
  efforts: ['off', 'high'],
  default_reasoning: 'high',
  reasoning_style: 'openai_effort',
  status: 'stable',
  secret_configured: true,
};

function settings(overrides = {}) {
  return {
    providers: [PROVIDER],
    engines: ['openai-compatible-api', 'ollama-api'],
    reasoningStyles: ['openai_effort', 'none'],
    statuses: ['stable', 'provisional', 'disabled'],
    loading: false,
    saving: false,
    testing: false,
    deleting: '',
    requestError: '',
    notice: '',
    testResult: null,
    refresh: async () => {},
    save: async () => ({ ok: true, payload: { ok: true } }),
    test: async () => ({ ok: true, verified: true, reachable: true, models: [] }),
    remove: async () => ({ ok: true }),
    clearTestResult: () => {},
    clearNotice: () => {},
    ...overrides,
  };
}

async function render(props = {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const saved = new Map();
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const root = createRoot(dom.window.document.getElementById('root'));
  await act(async () => root.render(React.createElement(HerProviderSettings, { language: 'en', ...props })));
  const doc = dom.window.document;
  const clickText = async (label, scope = doc) => {
    const button = [...scope.querySelectorAll('button')].find((item) => item.textContent.trim() === label);
    assert.ok(button, `button "${label}" should exist`);
    await act(async () => button.dispatchEvent(new dom.window.Event('click', { bubbles: true })));
    return button;
  };
  const typeInto = async (label, value) => {
    const input = doc.querySelector(`[aria-label="${label}"]`);
    assert.ok(input, `input "${label}" should exist`);
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  };
  const chooseIn = async (label, value) => {
    const select = doc.querySelector(`select[aria-label="${label}"]`);
    assert.ok(select, `select "${label}" should exist`);
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value').set;
    await act(async () => {
      setter.call(select, value);
      select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    });
  };
  const submit = async () => {
    const form = doc.querySelector('.system-settings-her-form');
    await act(async () => form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })));
  };
  return {
    doc,
    clickText,
    typeInto,
    chooseIn,
    submit,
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

test('the list shows engine, model count and whether a key is stored', async () => {
  const rendered = await render({ settings: settings() });
  try {
    const text = rendered.doc.body.textContent;
    assert.match(text, /vllm-lab/);
    assert.match(text, /openai-compatible-api/);
    assert.match(text, /1 models/);
    assert.match(text, /Key configured/);
    assert.equal(rendered.doc.body.textContent.includes('sk-'), false);
  } finally {
    await rendered.close();
  }
});

test('editing keeps the stored key: the field starts empty and the save body carries no api_key', async () => {
  const saved = [];
  const rendered = await render({
    settings: settings({ save: async (payload, options) => { saved.push({ payload, options }); return { ok: true }; } }),
  });
  try {
    await rendered.clickText('Edit');
    const keyInput = rendered.doc.querySelector('[aria-label="API key"]');
    assert.equal(keyInput.value, '');
    assert.equal(keyInput.type, 'password');
    assert.equal(keyInput.getAttribute('placeholder'), 'Leave blank to keep the stored key');

    await rendered.chooseIn('Default reasoning tier', 'off');
    await rendered.submit();

    assert.equal(saved.length, 1);
    assert.equal(saved[0].options.mode, 'edit');
    assert.equal(Object.hasOwn(saved[0].payload, 'api_key'), false);
    assert.equal(saved[0].payload.default_reasoning, 'off');
  } finally {
    await rendered.close();
  }
});

test('testing a connection fills the model list without dropping models already entered', async () => {
  const rendered = await render({
    settings: settings({
      test: async () => ({ ok: true, verified: true, reachable: true, models: ['qwen3-32b', 'llama-4'] }),
    }),
  });
  try {
    await rendered.clickText('Edit');
    await rendered.clickText('Test connection');
    const chips = [...rendered.doc.querySelectorAll('.system-settings-her-model-list li')]
      .map((item) => item.textContent.replace('×', '').trim());
    assert.deepEqual(chips, ['qwen3-32b', 'llama-4']);
    assert.match(rendered.doc.body.textContent, /Connected\. 2 models found\./);
  } finally {
    await rendered.close();
  }
});

test('deleting needs a second click and names the provider once', async () => {
  const removed = [];
  const rendered = await render({
    settings: settings({ remove: async (name) => { removed.push(name); return { ok: true }; } }),
  });
  try {
    await rendered.clickText('Delete');
    assert.deepEqual(removed, []);
    await rendered.clickText('Confirm delete');
    assert.deepEqual(removed, ['vllm-lab']);
  } finally {
    await rendered.close();
  }
});

test('a rejected save shows the reason and keeps the form open', async () => {
  const rendered = await render({
    settings: settings({ save: async () => ({ ok: false, error_code: 'config_conflict' }) }),
  });
  try {
    await rendered.clickText('Edit');
    await rendered.submit();
    assert.match(rendered.doc.body.textContent, /The configuration changed meanwhile/u);
    assert.ok(rendered.doc.querySelector('.system-settings-her-form'));
  } finally {
    await rendered.close();
  }
});

test('an invalid form is refused locally instead of hitting the server', async () => {
  let saves = 0;
  const rendered = await render({
    settings: settings({ save: async () => { saves += 1; return { ok: true }; } }),
  });
  try {
    await rendered.clickText('Add Provider');
    await rendered.typeInto('Name', 'Bad Name');
    await rendered.typeInto('Base URL', '');
    await rendered.submit();
    assert.equal(saves, 0);
    assert.match(rendered.doc.body.textContent, /Fill in the required fields\./u);
  } finally {
    await rendered.close();
  }
});

test('an empty list explains itself instead of showing a blank panel', async () => {
  const rendered = await render({ settings: settings({ providers: [] }) });
  try {
    assert.match(rendered.doc.body.textContent, /No HERV3 Provider is configured yet\./u);
  } finally {
    await rendered.close();
  }
});


// ---------------------------------------------------------------------------
// Wiring regressions: the real hook plus the real component, with fetch
// intercepted so every assertion is about the request that actually leaves.
// ---------------------------------------------------------------------------

const { useHerProviderSettings } = await import('./herProviderSettings.js');

const LIST_PAYLOAD = {
  ok: true,
  providers: [PROVIDER],
  engines: ['openai-compatible-api', 'ollama-api'],
  reasoning_styles: ['openai_effort', 'none'],
  statuses: ['stable', 'provisional', 'disabled'],
};

function installFetch(handler) {
  const calls = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const call = {
      url: String(url),
      method: options.method || 'GET',
      body: options.body ? JSON.parse(options.body) : null,
      headers: options.headers || {},
    };
    calls.push(call);
    const reply = (await handler(call)) || {};
    const status = reply.status || 200;
    return { ok: status < 400, status, json: async () => reply.payload ?? { ok: true } };
  };
  return { calls, restore: () => { globalThis.fetch = previous; } };
}

const Harness = ({ connectionId, connectionScope, onCatalogueRefresh }) => {
  const settings = useHerProviderSettings({
    connectionId, connectionScope, enabled: true, onCatalogueRefresh,
  });
  return React.createElement(HerProviderSettings, { language: 'en', settings });
};

async function renderHarness(props = {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const saved = new Map();
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const root = createRoot(dom.window.document.getElementById('root'));
  const draw = async (next) => act(async () => root.render(React.createElement(Harness, next)));
  await draw({ connectionId: 'A', connectionScope: 'http://hashi-a:18812', ...props });
  const doc = dom.window.document;
  const settle = async () => { await act(async () => { await Promise.resolve(); }); };
  const clickText = async (label) => {
    const button = [...doc.querySelectorAll('button')].find((item) => item.textContent.trim() === label);
    assert.ok(button, `button "${label}" should exist`);
    await act(async () => button.dispatchEvent(new dom.window.Event('click', { bubbles: true })));
  };
  const typeInto = async (label, value) => {
    const input = doc.querySelector(`[aria-label="${label}"]`);
    assert.ok(input, `input "${label}" should exist`);
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  };
  const chooseIn = async (label, value) => {
    const select = doc.querySelector(`select[aria-label="${label}"]`);
    assert.ok(select, `select "${label}" should exist`);
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value').set;
    await act(async () => {
      setter.call(select, value);
      select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    });
  };
  const submit = async () => {
    const form = doc.querySelector('.system-settings-her-form');
    await act(async () => form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })));
  };
  return {
    doc,
    settle,
    clickText,
    typeInto,
    chooseIn,
    submit,
    draw,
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

test('editing a Provider patches the Provider that was opened, not the collection', async () => {
  const fetchMock = installFetch((call) => (call.method === 'GET' ? { payload: LIST_PAYLOAD } : { payload: { ok: true } }));
  const rendered = await renderHarness();
  try {
    await rendered.settle();
    await rendered.clickText('Edit');
    await rendered.chooseIn('Default reasoning tier', 'off');
    await rendered.submit();

    const patch = fetchMock.calls.find((call) => call.method === 'PATCH');
    assert.ok(patch, 'an edit must send a PATCH');
    assert.equal(patch.url, '/api/admin/her-providers/vllm-lab');
    assert.equal(Object.hasOwn(patch.body, 'name'), false);
    assert.equal(patch.body.default_reasoning, 'off');
  } finally {
    await rendered.close();
    fetchMock.restore();
  }
});

test('a new Provider is probed from its form; an existing one is probed by name', async () => {
  const fetchMock = installFetch((call) => {
    if (call.method === 'GET') return { payload: LIST_PAYLOAD };
    if (call.url.endsWith('/test')) return { payload: { ok: true, verified: true, reachable: true, models: ['m1'] } };
    return { payload: { ok: true } };
  });
  const rendered = await renderHarness();
  try {
    await rendered.settle();
    await rendered.clickText('Add Provider');
    await rendered.typeInto('Name', 'new-lab');
    await rendered.typeInto('Base URL', 'http://10.0.0.9:8000/v1');
    await rendered.clickText('Test connection');

    const drafted = fetchMock.calls.filter((call) => call.url.endsWith('/test')).at(-1);
    assert.equal(Object.hasOwn(drafted.body, 'name'), false, 'an unsaved name must not become a lookup key');
    assert.equal(drafted.body.base_url, 'http://10.0.0.9:8000/v1');
    assert.equal(drafted.body.engine, 'openai-compatible-api');

    await rendered.clickText('Cancel');
    await rendered.clickText('Edit');
    await rendered.clickText('Test connection');
    const existing = fetchMock.calls.filter((call) => call.url.endsWith('/test')).at(-1);
    assert.equal(existing.body.name, 'vllm-lab');
  } finally {
    await rendered.close();
    fetchMock.restore();
  }
});

test('switching connection discards the open draft', async () => {
  const fetchMock = installFetch((call) => ({ payload: call.method === 'GET' ? LIST_PAYLOAD : { ok: true } }));
  const rendered = await renderHarness();
  try {
    await rendered.settle();
    await rendered.clickText('Edit');
    assert.ok(rendered.doc.querySelector('.system-settings-her-form'));

    await rendered.draw({ connectionId: 'B', connectionScope: 'http://hashi-b:18812' });
    await rendered.settle();

    assert.equal(rendered.doc.querySelector('.system-settings-her-form'), null);
    assert.equal(fetchMock.calls.some((call) => ['PATCH', 'POST', 'DELETE'].includes(call.method)), false);
  } finally {
    await rendered.close();
    fetchMock.restore();
  }
});

test('an answer that arrives after the connection switched is dropped', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const fetchMock = installFetch(async (call) => {
    if (call.method === 'GET') return { payload: LIST_PAYLOAD };
    if (call.url.endsWith('/test')) {
      await gate;
      return { payload: { ok: true, verified: true, reachable: true, models: ['late'] } };
    }
    return { payload: { ok: true } };
  });
  let api = null;
  const Probe = ({ connectionId }) => {
    api = useHerProviderSettings({ connectionId, connectionScope: 'http://probe', enabled: true });
    return null;
  };
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  const saved = new Map();
  for (const [key, value] of Object.entries({
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const root = createRoot(dom.window.document.getElementById('root'));
  try {
    await act(async () => root.render(React.createElement(Probe, { connectionId: 'A' })));
    await act(async () => { await Promise.resolve(); });

    let pending = null;
    await act(async () => {
      pending = api.test({ engine: 'openai-compatible-api', base_url: 'http://10.0.0.5:8000/v1', api_key: '' },
        { mode: 'create' });
    });
    await act(async () => root.render(React.createElement(Probe, { connectionId: 'B' })));
    await act(async () => { release(); });
    const result = await pending;
    assert.equal(result.stale, true);
    assert.equal(api.testResult, null);
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    dom.window.close();
    fetchMock.restore();
  }
});

test('clearing the stored key is its own request, never a blank save', async () => {
  const fetchMock = installFetch((call) => (call.method === 'GET' ? { payload: LIST_PAYLOAD } : { payload: { ok: true } }));
  const rendered = await renderHarness();
  try {
    await rendered.settle();
    await rendered.clickText('Edit');
    await rendered.clickText('Clear stored key');
    assert.equal(fetchMock.calls.some((call) => call.method === 'PATCH'), false, 'clearing needs a confirmation');
    await rendered.clickText('Confirm clear key');

    const patch = fetchMock.calls.filter((call) => call.method === 'PATCH').at(-1);
    assert.ok(patch, 'clearing must reach the server');
    assert.equal(patch.url, '/api/admin/her-providers/vllm-lab');
    assert.deepEqual(patch.body, { clear_secret: true });
  } finally {
    await rendered.close();
    fetchMock.restore();
  }
});

test('a save still in flight does not lock the connection that replaced it', async () => {
  let releaseSave;
  const saveGate = new Promise((resolve) => { releaseSave = resolve; });
  const fetchMock = installFetch(async (call) => {
    if (call.method === 'GET') return { payload: LIST_PAYLOAD };
    await saveGate;
    return { payload: { ok: true } };
  });
  const rendered = await renderHarness();
  try {
    await rendered.settle();
    await rendered.clickText('Edit');
    await rendered.submit(); // A's PATCH is now waiting on the gate

    await rendered.draw({ connectionId: 'B', connectionScope: 'http://hashi-b:18812' });
    await rendered.settle(); // B's list loads while A's save is still open

    const addButton = () => [...rendered.doc.querySelectorAll('button')]
      .find((item) => item.textContent.trim() === 'Add Provider');
    assert.ok(addButton(), 'the new connection must offer its own actions');
    assert.equal(addButton().disabled, false, 'an older save must not disable this panel');

    releaseSave();
    await rendered.settle();
    // A's response may not re-enable anything either: it belongs to A.
    assert.equal(addButton().disabled, false);
  } finally {
    await rendered.close();
    fetchMock.restore();
  }
});

test('returning to the same connection does not let an earlier save close the new draft', async () => {
  let releaseSave;
  const saveGate = new Promise((resolve) => { releaseSave = resolve; });
  const fetchMock = installFetch(async (call) => {
    if (call.method === 'GET') return { payload: LIST_PAYLOAD };
    await saveGate;
    return { payload: { ok: true } };
  });
  const rendered = await renderHarness();
  try {
    await rendered.settle();
    // A's draft is submitted, and its PATCH stays open on the gate.
    await rendered.clickText('Edit');
    await rendered.submit();

    // Leave for B and come back: the connection key looks the same again, but
    // this is a new visit with a new draft.
    await rendered.draw({ connectionId: 'B', connectionScope: 'http://hashi-b:18812' });
    await rendered.settle();
    await rendered.draw({ connectionId: 'A', connectionScope: 'http://hashi-a:18812' });
    await rendered.settle();

    await rendered.clickText('Add Provider');
    await rendered.typeInto('Name', 'kept-draft');

    releaseSave();
    await rendered.settle();
    await rendered.settle();

    const nameInput = rendered.doc.querySelector('[aria-label="Name"]');
    assert.ok(nameInput, 'an answer from the earlier visit must not close this draft');
    assert.equal(nameInput.value, 'kept-draft', 'the typed name must survive');
  } finally {
    await rendered.close();
    fetchMock.restore();
  }
});

test('an answer from a closed draft never lands in the next one', async () => {
  let releaseTest;
  const testGate = new Promise((resolve) => { releaseTest = resolve; });
  const fetchMock = installFetch(async (call) => {
    if (call.method === 'GET') return { payload: LIST_PAYLOAD };
    if (call.url.endsWith('/test')) {
      await testGate;
      return { payload: { ok: true, verified: true, reachable: true, models: ['stale-model'] } };
    }
    return { payload: { ok: true } };
  });
  const rendered = await renderHarness();
  try {
    await rendered.settle();
    await rendered.clickText('Add Provider');
    await rendered.typeInto('Base URL', 'http://10.0.0.7:8000/v1');
    await rendered.clickText('Test connection');
    await rendered.clickText('Cancel');

    await rendered.clickText('Add Provider');
    await rendered.typeInto('Base URL', 'http://10.0.0.8:8000/v1');
    releaseTest();
    await rendered.settle();

    const chips = [...rendered.doc.querySelectorAll('.system-settings-her-model-list li')]
      .map((item) => item.textContent.replace('\u00d7', '').trim());
    assert.deepEqual(chips, [], 'the closed draft\'s models must not appear');
    assert.equal(rendered.doc.body.textContent.includes('stale-model'), false);
    assert.equal(/Connected\./.test(rendered.doc.body.textContent), false);
  } finally {
    await rendered.close();
    fetchMock.restore();
  }
});

test('saving and deleting refresh the backend catalogue the chat already uses', async () => {
  const fetchMock = installFetch((call) => (call.method === 'GET' ? { payload: LIST_PAYLOAD } : { payload: { ok: true } }));
  let refreshes = 0;
  const rendered = await renderHarness({ onCatalogueRefresh: () => { refreshes += 1; } });
  try {
    await rendered.settle();
    await rendered.clickText('Edit');
    await rendered.submit();
    await rendered.settle();
    assert.equal(refreshes, 1, 'a saved Provider must refresh the catalogue');

    await rendered.clickText('Delete');
    await rendered.clickText('Confirm delete');
    await rendered.settle();
    assert.equal(refreshes, 2, 'a deleted Provider must refresh the catalogue');
  } finally {
    await rendered.close();
    fetchMock.restore();
  }
});
