import test from 'node:test';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

// React decides once, at module load, whether it can rely on the native input
// event. Install a DOM before importing it so the panel behaves the way it
// does in a browser (same pattern as AutoUpdateWindowSettings.test.js).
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
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const api = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export * from './runtimeSettingsApi.js';",
});
const { RuntimeSettingsPanel } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { RuntimeSettingsPanel } from './RuntimeSettingsPanel.jsx';",
});

// The REAL HASHI envelope (orchestrator/runtime_settings.py snapshot()):
// `{ ok: true, settings: { revision, values, defaults, overridden, specs } }`
// with `kind` (not `type`), min/max on the spec, and overridden as a key list.
function realSnapshot(overrides = {}) {
  return {
    ok: true,
    settings: {
      revision: overrides.revision ?? 'rev-1',
      values: { 'agent.max_turns': 8, 'voice.timeout_s': 30, ...(overrides.values ?? {}) },
      defaults: { 'agent.max_turns': 8, 'voice.timeout_s': 30 },
      overridden: overrides.overridden ?? [],
      specs: {
        'agent.max_turns': {
          key: 'agent.max_turns',
          kind: 'int',
          default: 8,
          min: 1,
          max: 64,
          unit: '',
          group: 'agent',
          label_en: 'Max turns',
          label_zh: '最大轮数',
          description_en: 'Upper bound of turns',
          description_zh: '轮数上限',
          hot_reload: true,
        },
        'voice.timeout_s': {
          key: 'voice.timeout_s',
          kind: 'float',
          default: 30,
          min: 5,
          max: 120,
          unit: 's',
          group: 'voice',
          label_en: 'Voice timeout',
          label_zh: '语音超时',
          description_en: 'Seconds before the voice turn times out',
          description_zh: '语音轮次超时秒数',
        },
      },
    },
  };
}

function makeTransport(payload = realSnapshot()) {
  const calls = [];
  // Each mutation echoes the REAL HASHI envelope shape ({ ok, settings }),
  // like the server does: the hook normalizes it and advances the revision.
  // So the first reset returns rev-2 and the second reset must carry rev-2 -
  // a hardcoded 'rev-3' would let a stale-revision bug pass unnoticed.
  let nextRevision = 'rev-2';
  const transport = {
    fetch: async (context = {}) => { calls.push({ op: 'fetch', context }); return { ok: true, snapshot: payload }; },
    patch: async (context = {}) => { calls.push({ op: 'patch', context }); return { ok: true, snapshot: realSnapshot({ revision: nextRevision }) }; },
    reset: async (context = {}) => { calls.push({ op: 'reset', context }); return { ok: true, snapshot: realSnapshot({ revision: nextRevision }) }; },
  };
  return { transport, calls };
}



async function renderPanel(props = {}) {
  // A fresh container and root per test: a failed load leaves the panel
  // empty, and the next test must never read the previous test's DOM.
  const container = document.createElement('div');
  document.body.appendChild(container);
  const localRoot = createRoot(container);
  await act(async () => {
    localRoot.render(React.createElement(RuntimeSettingsPanel, {
      language: 'zh-CN',
      connectionId: 'hashi4', connectionScope: 'https://a.test',
      ...props,
    }));
  });
  return {
    container,
    buttons: (label) => [...container.querySelectorAll('button')].filter((node) => node.textContent === label),
    // React 19 ignores a bare value setter on a controlled input; going
    // through the prototype setter is the documented way to simulate an edit.
    async type(input, value) {
      const setter = Object.getOwnPropertyDescriptor(bootstrap.window.HTMLInputElement.prototype, 'value').set;
      await act(async () => {
        setter.call(input, value);
        input.dispatchEvent(new bootstrap.window.Event('input', { bubbles: true }));
      });
    },
    async click(button) { await act(async () => { button.dispatchEvent(new bootstrap.window.Event('click', { bubbles: true })); }); },
  };
}

test('renders the real HASHI schema: groups, localized labels, overridden badge', async () => {
  const { transport } = makeTransport();
  const page = await renderPanel({ transport });
  const labels = [...page.container.querySelectorAll('.runtime-settings-field-head span')]
    .map((node) => node.textContent);
  assert.ok(labels.includes('最大轮数'), 'zh label from specs');
  assert.ok(labels.includes('语音超时'));
  const text = page.container.textContent;
  assert.ok(text.includes('5–120s'), 'range hint from min/max/unit');
  assert.ok(text.includes('默认 30s'), 'default hint');
  assert.ok(!text.includes('已修改'), 'nothing overridden yet');
  assert.equal(page.container.querySelectorAll('input[inputmode]').length, 2);
});

test('edit + save PATCHes with expected_revision and connectionId', async () => {
  const { transport, calls } = makeTransport();
  const page = await renderPanel({ transport });
  await page.type(page.container.querySelector('input[inputmode]'), '12');
  const saveButton = page.buttons('保存修改')[0];
  assert.ok(saveButton, 'save button enabled once dirty');
  assert.equal(saveButton.disabled, false);
  await page.click(saveButton);
  const patch = calls.find((call) => call.op === 'patch');
  assert.ok(patch, 'PATCH issued');
  assert.equal(patch.context.expectedRevision, 'rev-1', 'carries the snapshot revision');
  assert.deepEqual(patch.context.updates, { 'agent.max_turns': 12 });
  assert.equal(patch.context.connectionId, 'hashi4', 'names the connection it was fenced to');
});

test('key reset works for overridden settings with a clean draft and for dirty keys', async () => {
  // `agent.max_turns` is overridden on the instance; the draft is clean.
  const { transport, calls } = makeTransport(realSnapshot({
    values: { 'agent.max_turns': 24, 'voice.timeout_s': 30 },
    overridden: ['agent.max_turns'],
  }));
  const page = await renderPanel({ transport });
  assert.ok(page.container.textContent.includes('已修改'), 'overridden badge shown');
  // The first field is the overridden `agent.max_turns`; its Reset is enabled
  // even with a clean draft (this was the QC finding).
  const overriddenReset = page.container.querySelectorAll('label.runtime-settings-field button')[0];
  assert.equal(overriddenReset.textContent, '重置');
  assert.equal(overriddenReset.disabled, false);
  await page.click(overriddenReset);
  assert.equal(calls.filter((call) => call.op === 'reset').length, 1);
  assert.deepEqual(calls.at(-1).context, {
    expectedRevision: 'rev-1', scope: 'key', target: 'agent.max_turns', connectionId: 'hashi4', connectionScope: 'https://a.test',
  });

  // Now dirty a clean key (voice, the second field) and reset it too.
  await page.type(page.container.querySelectorAll('input[inputmode]')[1], '45');
  const buttons = page.container.querySelectorAll('label.runtime-settings-field button');
  await page.click(buttons[1]);
  const resets = calls.filter((call) => call.op === 'reset');
  assert.equal(resets.length, 2, 'both key resets fire');
  // The second reset carries the revision from the first reset's snapshot.
  assert.deepEqual(resets.at(-1).context, {
    expectedRevision: 'rev-2', scope: 'key', target: 'voice.timeout_s', connectionId: 'hashi4', connectionScope: 'https://a.test',
  });
});

test('group reset and reset-all are enabled only while something is resettable', async () => {
  const { transport, calls } = makeTransport();
  const page = await renderPanel({ transport });
  const groupButtons = page.buttons('重置分组');
  assert.ok(groupButtons.every((node) => node.disabled), 'clean groups cannot reset');
  const resetAll = page.buttons('全部重置')[0];
  assert.equal(resetAll.disabled, true, 'nothing resettable yet');
  await page.type(page.container.querySelector('input[inputmode]'), '9');
  assert.equal(page.buttons('重置分组')[0].disabled, false, 'group with a dirty setting can reset');
  assert.equal(page.buttons('全部重置')[0].disabled, false, 'reset-all enabled with a dirty setting');
  await page.click(page.buttons('全部重置')[0]);
  assert.deepEqual(calls.at(-1).context, { expectedRevision: 'rev-1', scope: 'all', target: null, connectionId: 'hashi4', connectionScope: 'https://a.test' });
});

test('a 404 load shows the unsupported fallback, 401/403 the auth message', async () => {
  const unsupported = { fetch: async () => ({ ok: false, status: 404, code: 'settings_unsupported' }), patch: async () => {}, reset: async () => {} };
  let page = await renderPanel({ transport: unsupported });
  assert.ok(page.container.textContent.includes('不支持'), 'unsupported fallback for old instances');

  const unauthorized = { fetch: async () => ({ ok: false, status: 401, code: 'unauthorized' }), patch: async () => {}, reset: async () => {} };
  page = await renderPanel({ transport: unauthorized });
  assert.ok(page.container.textContent.includes('拒绝'), 'auth failure has its own message');
});

test('a save conflict shows the conflict banner with Refresh', async () => {
  const transport = {
    fetch: async () => ({ ok: true, snapshot: realSnapshot() }),
    patch: async () => ({ ok: false, status: 409, code: 'settings_revision_conflict' }),
    reset: async () => ({ ok: true, snapshot: realSnapshot() }),
  };
  const page = await renderPanel({ transport });
  await page.type(page.container.querySelector('input[inputmode]'), '12');
  await page.click(page.buttons('保存修改')[0]);
  const banner = page.container.querySelector('.system-settings-banner.is-error');
  assert.ok(banner, 'conflict banner shown');
  assert.ok(banner.textContent.includes('刷新'), 'banner offers refresh');
});

test('a 400/422 validation failure shows the backend message', async () => {
  const transport = {
    fetch: async () => ({ ok: true, snapshot: realSnapshot() }),
    patch: async () => ({ ok: false, status: 422, code: 'settings_constraint_failed', message: 'voice.timeout_s exceeds max' }),
    reset: async () => ({ ok: true, snapshot: realSnapshot() }),
  };
  const page = await renderPanel({ transport });
  await page.type(page.container.querySelector('input[inputmode]'), '11');
  await page.click(page.buttons('保存修改')[0]);
  const banner = page.container.querySelector('.system-settings-banner.is-error');
  assert.ok(banner.textContent.includes('voice.timeout_s exceeds max'), 'backend message passes through');
});

test('default transport fires exactly one GET on mount (no render loop)', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify(realSnapshot()), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    // No transport override: the hook's module-level default transport runs.
    const page = await renderPanel();
    assert.equal(calls, 1, 'exactly one GET per mount');
    assert.ok(page.container.textContent.includes('最大轮数'));
  } finally {
    globalThis.fetch = original;
  }
});

test('switching connectionId clears drafts and ignores stale in-flight responses', async () => {
  const calls = [];
  let resolveStaleOld = null;
  let resolveNew = null;
  let hashi4Calls = 0;
  const oldPayload = realSnapshot({ revision: 'old-rev', values: { 'agent.max_turns': 8, 'voice.timeout_s': 30 } });
  const staleOldPayload = realSnapshot({ revision: 'stale-rev', values: { 'agent.max_turns': 64, 'voice.timeout_s': 99 } });
  const newPayload = realSnapshot({ revision: 'new-rev', values: { 'agent.max_turns': 16, 'voice.timeout_s': 45 } });
  const transport = {
    fetch: (context = {}) => {
      calls.push(context.connectionId || '');
      if (context.connectionId === 'hashi4') {
        hashi4Calls += 1;
        if (hashi4Calls === 1) return Promise.resolve({ ok: true, snapshot: oldPayload });
        return new Promise((resolve) => {
          resolveStaleOld = () => resolve({ ok: true, snapshot: staleOldPayload });
        });
      }
      return new Promise((resolve) => {
        resolveNew = () => resolve({ ok: true, snapshot: newPayload });
      });
    },
    patch: async () => ({ ok: true, snapshot: newPayload }),
    reset: async () => ({ ok: true, snapshot: newPayload }),
  };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(React.createElement(RuntimeSettingsPanel, { language: 'zh-CN', connectionId: 'hashi4', connectionScope: 'https://a.test', transport }));
    });
    const input = container.querySelector('input[inputmode]');
    assert.ok(input, 'the settled old snapshot rendered the schema fields');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    await act(async () => {
      setter.call(input, '77');
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    assert.equal(input.value, '77', 'draft applied on old connection');

    // Start a slow refresh on hashi4 so an old-connection response is in flight.
    const refreshButton = [...container.querySelectorAll('button')].find((btn) => /刷新|Refresh/i.test(btn.textContent || ''));
    assert.ok(refreshButton, 'refresh button present');
    await act(async () => {
      refreshButton.click();
    });
    assert.equal(typeof resolveStaleOld, 'function', 'stale hashi4 fetch is in flight');

    // Switch connection before the stale hashi4 fetch settles: drafts clear and hashi5 loads.
    await act(async () => {
      root.render(React.createElement(RuntimeSettingsPanel, { language: 'zh-CN', connectionId: 'hashi5', transport }));
    });
    assert.equal(typeof resolveNew, 'function', 'hashi5 fetch started');

    // Settle hashi5 first, then let the stale hashi4 response arrive late - it must be ignored.
    await act(async () => { resolveNew(); });
    await act(async () => { resolveStaleOld(); });

    assert.deepEqual(calls, ['hashi4', 'hashi4', 'hashi5'], 'reloaded for the new connection');
    const inputs = [...container.querySelectorAll('input[inputmode]')];
    assert.deepEqual(inputs.map((node) => node.value), ['16', '45'], 'draft cleared, new snapshot rendered, stale old response ignored');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test('normalizeSettingsSnapshot maps the real envelope and rejects junk', async () => {
  const snapshot = api.normalizeSettingsSnapshot(realSnapshot());
  assert.equal(snapshot.revision, 'rev-1');
  assert.deepEqual(snapshot.groups.map((group) => group.id), ['agent', 'voice']);
  const spec = snapshot.settings[0];
  assert.equal(spec.type, 'int');
  assert.equal(spec.max, 64);
  assert.equal(spec.overridden, false);
  assert.equal(api.normalizeSettingsSnapshot({ ok: true, settings: null }), null);
  assert.equal(api.normalizeSettingsSnapshot(null), null);
  assert.equal(api.normalizeSettingsSnapshot({ ok: true }), null);
});

test('group reset and reset-all clear matching drafts and save clears submitted drafts', async () => {
  const calls = [];
  const transport = {
    fetch: async () => ({ ok: true, snapshot: realSnapshot({ revision: 'rev-1', values: { 'agent.max_turns': 8, 'voice.timeout_s': 30 } }) }),
    patch: async (ctx) => {
      calls.push({ op: 'patch', ...ctx });
      return { ok: true, snapshot: realSnapshot({ revision: 'rev-4', values: { 'agent.max_turns': 8, 'voice.timeout_s': 45 } }) };
    },
    reset: async (ctx) => {
      calls.push({ op: 'reset', ...ctx });
      return { ok: true, snapshot: realSnapshot({ revision: ctx.scope === 'group' ? 'rev-2' : 'rev-3', values: { 'agent.max_turns': 8, 'voice.timeout_s': 30 } }) };
    },
  };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(React.createElement(RuntimeSettingsPanel, { language: 'en', connectionId: 'hashi4', connectionScope: 'https://a.test', transport }));
    });
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    const typeInput = async (node, val) => {
      await act(async () => {
        setter.call(node, val);
        node.dispatchEvent(new window.Event('input', { bubbles: true }));
      });
    };
    const inputs = () => [...container.querySelectorAll('input[inputmode]')];
    await typeInput(inputs()[0], '16');
    await typeInput(inputs()[1], '45');
    assert.deepEqual(inputs().map((n) => n.value), ['16', '45']);

    // Group reset on 'agent' clears only agent.max_turns draft; voice.timeout_s draft remains.
    const groupResetButtons = [...container.querySelectorAll('button')].filter((b) => /Reset group/i.test(b.textContent || ''));
    await act(async () => { groupResetButtons[0].click(); });
    assert.deepEqual(inputs().map((n) => n.value), ['8', '45'], 'group reset cleared agent draft only');

    // Saving now submits ONLY voice.timeout_s (not the reset agent.max_turns).
    const saveButton = [...container.querySelectorAll('button')].find((b) => /^Save/i.test((b.textContent || '').trim()));
    await act(async () => { saveButton.click(); });
    assert.deepEqual(calls.find((c) => c.op === 'patch')?.updates, { 'voice.timeout_s': 45 }, 'reset key not re-submitted');

    // Reset all clears all drafts.
    await typeInput(inputs()[0], '20');
    await typeInput(inputs()[1], '60');
    const resetAllButton = [...container.querySelectorAll('button')].find((b) => /Reset all/i.test(b.textContent || ''));
    await act(async () => { resetAllButton.click(); });
    assert.deepEqual(inputs().map((n) => n.value), ['8', '30'], 'reset-all cleared every draft');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test('failed key reset (409) preserves draft and stale reset cannot clear new connection draft', async () => {
  let resolveStaleReset = null;
  const transport = {
    fetch: async (ctx) => ({
      ok: true,
      snapshot: realSnapshot({
        revision: ctx.connectionId === 'hashi5' ? 'rev-h5' : 'rev-h4',
        overridden: ['agent.max_turns'],
        values: { 'agent.max_turns': 8, 'voice.timeout_s': 30 },
      }),
    }),
    patch: async () => ({ ok: true, snapshot: realSnapshot() }),
    reset: (ctx) => {
      if (ctx.expectedRevision === 'rev-h4' && !resolveStaleReset) {
        return Promise.resolve({ ok: false, status: 409, code: 'runtime_settings_revision_conflict', message: 'stale' });
      }
      return new Promise((resolve) => {
        resolveStaleReset = () => resolve({ ok: true, snapshot: realSnapshot({ revision: 'rev-h4-after' }) });
      });
    },
  };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(React.createElement(RuntimeSettingsPanel, { language: 'en', connectionId: 'hashi4', connectionScope: 'https://a.test', transport }));
    });
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    const typeInput = async (node, val) => {
      await act(async () => {
        setter.call(node, val);
        node.dispatchEvent(new window.Event('input', { bubbles: true }));
      });
    };
    const firstInput = () => container.querySelector('input[inputmode]');
    await typeInput(firstInput(), '22');
    const keyResetButton = () => [...container.querySelectorAll('button')].find((b) => /^Reset$/i.test((b.textContent || '').trim()));

    // First reset returns 409: draft '22' must be preserved!
    await act(async () => { keyResetButton().click(); });
    assert.equal(firstInput().value, '22', 'failed 409 key reset preserved user draft');

    // Second reset stays in flight while switching to hashi5; typing '33' on hashi5
    // must survive when hashi4's stale reset later resolves ok.
    transport.reset = () => new Promise((resolve) => {
      resolveStaleReset = () => resolve({ ok: true, snapshot: realSnapshot({ revision: 'rev-h4-after' }) });
    });
    await act(async () => { keyResetButton().click(); });
    assert.equal(typeof resolveStaleReset, 'function', 'stale reset in flight');
    await act(async () => {
      root.render(React.createElement(RuntimeSettingsPanel, { language: 'en', connectionId: 'hashi5', transport }));
    });
    await typeInput(firstInput(), '33');
    await act(async () => { resolveStaleReset(); });
    assert.equal(firstInput().value, '33', 'stale reset from old connection did not clear new connection draft');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test('invalid input remains visible and blocks the entire save until corrected', async () => {
  const { transport, calls } = makeTransport();
  const page = await renderPanel({ transport });
  const [count, timeout] = page.container.querySelectorAll('input');
  await page.type(timeout, '45.5');
  for (const raw of ['', 'abc', '0x10', '1e999', '0', '65', '12.4']) {
    await page.type(count, raw);
    assert.equal(count.value, raw);
    assert.equal(count.getAttribute('aria-invalid'), 'true');
    assert.match(page.container.querySelector('[role=alert]').textContent, /整数/);
    assert.ok(page.buttons('保存修改')[0].disabled);
  }
  assert.equal(calls.length, 1);
  await page.type(count, '8');
  await page.click(page.buttons('保存修改')[0]);
  assert.deepEqual(calls.at(-1).context.updates, { 'voice.timeout_s': 45.5 });
});

test('a reverted field stays out of PATCH after a conflict and refresh', async () => {
  const { transport } = makeTransport();
  const patches = [];
  transport.patch = async (context) => {
    patches.push(context);
    return { ok: false, status: 409 };
  };
  const page = await renderPanel({ transport });
  const [count, timeout] = page.container.querySelectorAll('input');
  await page.type(count, '12');
  await page.type(count, '8');
  await page.type(timeout, '46');
  await page.click(page.buttons('保存修改')[0]);
  transport.fetch = async () => ({ ok: true, snapshot: realSnapshot({ revision: 'rev-2', values: { 'agent.max_turns': 23 } }) });
  await page.click(page.container.querySelector('[role=alert] button'));
  assert.equal(count.value, '23');
  assert.equal(timeout.value, '46');
  await page.click(page.buttons('保存修改')[0]);
  assert.equal(patches[1].expectedRevision, 'rev-2');
  assert.deepEqual(patches.map((p) => p.updates), [{ 'voice.timeout_s': 46 }, { 'voice.timeout_s': 46 }]);
});

test('refresh and writes exclude each other, including conflict refresh, and unlock after completion', async () => {
  const { transport } = makeTransport();
  const page = await renderPanel({ transport });
  const save = page.buttons('保存修改')[0];
  const refresh = page.container.querySelector('footer button:nth-child(2)');
  const field = page.container.querySelector('input');
  await page.type(field, '11');
  let finishGet;
  transport.fetch = () => new Promise((resolve) => { finishGet = resolve; });
  await page.click(refresh);
  assert.ok([...page.container.querySelectorAll('button')].every((b) => b.disabled));
  await act(async () => finishGet({ ok: true, snapshot: realSnapshot() }));
  assert.equal(save.disabled, false);
  transport.patch = async () => ({ ok: false, status: 409 });
  await page.click(save);
  let finishPatch;
  transport.patch = () => new Promise((resolve) => { finishPatch = resolve; });
  await page.click(save);
  assert.ok(refresh.disabled);
  assert.ok(page.container.querySelector('[role=alert] button').disabled);
  await act(async () => finishPatch({ ok: true, snapshot: realSnapshot({ values: { 'agent.max_turns': 11 } }) }));
  assert.equal(field.value, '11');
  assert.equal(refresh.disabled, false);
  await page.type(field, '12');
  assert.equal(save.disabled, false);
});

test('same connection ID with another endpoint clears drafts and reloads', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const scopes = [];
  const transport = {
    fetch: async ({ connectionScope }) => {
      scopes.push(connectionScope);
      return { ok: true, snapshot: realSnapshot({ values: { 'agent.max_turns': scopes.length === 1 ? 8 : 16 } }) };
    },
  };
  const show = (connectionScope) => act(async () => {
    root.render(React.createElement(RuntimeSettingsPanel, { connectionId: 'same', connectionScope, transport }));
  });
  try {
    await show('https://a.test');
    const field = container.querySelector('input');
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(field, '22');
      field.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    assert.equal(field.value, '22');
    await show('https://b.test');
    assert.deepEqual(scopes, ['https://a.test', 'https://b.test']);
    assert.equal(container.querySelector('input').value, '16');
    assert.ok(container.querySelector('footer button').disabled);
  } finally {
    await act(async () => root.unmount());
  }
});

test('default transport sends ID and endpoint fingerprint on reads and both writes', async () => {
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push(init);
    return Response.json(realSnapshot());
  };
  try {
    const context = { connectionId: 'same', connectionScope: 'https://a.test', expectedRevision: '' };
    await api.fetchRuntimeSettings(context);
    await api.patchRuntimeSettings({ ...context, updates: { k: 1 } });
    await api.resetRuntimeSettings({ ...context, scope: 'all' });
    assert.equal(requests.length, 3);
    for (const req of requests) {
      assert.equal(req.headers['X-Workbench-Connection-Id'], 'same');
      assert.equal(req.headers['X-Workbench-Connection-Scope'], fingerprintText(context.connectionScope));
      if (req.body) assert.equal(JSON.parse(req.body).expected_revision, '');
    }
  } finally {
    globalThis.fetch = original;
  }
});

test('pure policies: buildUpdates rejects invalid values; failure kinds classify', async () => {
  const snapshot = api.normalizeSettingsSnapshot(realSnapshot());
  const updates = api.buildUpdates({ 'agent.max_turns': '12.4', 'voice.timeout_s': '999' }, snapshot);
  assert.equal(updates, null);
  assert.deepEqual(api.buildUpdates({ 'agent.max_turns': '8', 'voice.timeout_s': '45.5' }, snapshot), { 'voice.timeout_s': 45.5 });
  assert.equal(api.classifyRuntimeSettingsFailure({ status: 404 }), 'unsupported');
  assert.equal(api.classifyRuntimeSettingsFailure({ status: 401 }), 'unauthorized');
  assert.equal(api.classifyRuntimeSettingsFailure({ status: 409 }), 'conflict');
  assert.equal(api.classifyRuntimeSettingsFailure({ status: 422 }), 'validation');
  assert.equal(api.classifyRuntimeSettingsFailure({ status: 503 }), 'unavailable');
});
