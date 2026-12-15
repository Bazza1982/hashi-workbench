import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

const bootstrap = new JSDOM('<div></div>', { url: 'http://localhost/' });
for (const [key, value] of Object.entries({
  window: bootstrap.window,
  document: bootstrap.window.document,
  navigator: bootstrap.window.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
const ReactModule = await import('react');
const React = ReactModule.default;
const { act } = ReactModule;
const { createRoot } = await import('react-dom/client');

const { RuntimeSettingsPanel } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { RuntimeSettingsPanel } from './RuntimeSettingsPanel.jsx';",
});
const api = await import('./runtimeSettingsApi.js');

function snapshot(overrides = {}) {
  return {
    ok: true,
    revision: 'rev-1',
    groups: [
      { id: 'agent', label_en: 'Agent', label_zh: '代理' },
      { id: 'gpu', label_en: 'GPU', label_zh: 'GPU' },
    ],
    settings: [
      {
        key: 'agent.max_turns', group: 'agent', type: 'int', value: 8, default: 8,
        min: 1, max: 64, unit: '', hot_reload: true, overridden: false,
        label_en: 'Max turns', label_zh: '最大轮数',
        description_en: 'Upper bound of turns', description_zh: '轮数上限',
      },
      {
        key: 'gpu.poll_interval', group: 'gpu', type: 'float', value: 2.5, default: 2,
        min: 0.5, max: 10, unit: 's', hot_reload: false, overridden: true,
        label_en: 'Poll interval', label_zh: '轮询间隔',
        description_en: 'Telemetry poll period', description_zh: '遥测轮询周期',
      },
    ],
    ...overrides,
  };
}

function transport(overrides = {}) {
  return {
    fetchCalls: 0,
    patches: [],
    resets: [],
    fetchResult: { ok: true, status: 200, snapshot: snapshot() },
    patchResult: { ok: true, status: 200, snapshot: snapshot({ revision: 'rev-2' }) },
    resetResult: { ok: true, status: 200, snapshot: snapshot({ revision: 'rev-3' }) },
    async fetch() { this.fetchCalls += 1; return this.fetchResult; },
    async patch(args) { this.patches.push(args); return this.patchResult; },
    async reset(args) { this.resets.push(args); return this.resetResult; },
    ...overrides,
  };
}

async function type(input, value) {
  const setter = Object.getOwnPropertyDescriptor(bootstrap.window.HTMLInputElement.prototype, 'value').set;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new bootstrap.window.Event('input', { bubbles: true }));
  });
}

async function click(button) {
  await act(async () => { button.dispatchEvent(new bootstrap.window.Event('click', { bubbles: true })); });
}

async function render(element) {
  const host = bootstrap.window.document.createElement('div');
  bootstrap.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(element); });
  return {
    host,
    text: () => host.textContent,
    cleanup: async () => { await act(async () => { root.unmount(); }); host.remove(); },
  };
}

function flush() {
  return act(async () => { await Promise.resolve(); });
}

test('renders groups and fields purely from the snapshot schema', async () => {
  const t = transport();
  const view = await render(React.createElement(RuntimeSettingsPanel, {
    connectionId: 'hashi4', language: 'zh-CN', transport: t,
  }));
  try {
    await flush();
    assert.ok(view.host.querySelector('[data-testid="runtime-settings-panel"]'));
    // Both schema groups appear, with zh labels from the snapshot.
    assert.match(view.text(), /代理/);
    assert.match(view.text(), /最大轮数/);
    assert.match(view.text(), /轮询间隔/);
    assert.match(view.text(), /遥测轮询周期/);
    // Numeric inputs carry the schema's step/min/max/unit.
    const turnsInput = view.host.querySelector('#runtime-setting-input-agent\\.max_turns')
      || view.host.querySelector('[id="runtime-setting-input-agent.max_turns"]');
    const pollInput = view.host.querySelector('[id="runtime-setting-input-gpu.poll_interval"]');
    assert.ok(turnsInput && pollInput, 'one input per schema setting');
    assert.equal(turnsInput.step, '1');
    assert.equal(turnsInput.min, '1');
    assert.equal(turnsInput.max, '64');
    assert.equal(pollInput.step, 'any');
    assert.equal(pollInput.min, '0.5');
    assert.equal(pollInput.max, '10');
    assert.match(view.text(), /范围/);
    assert.match(view.text(), /默认/);
    // The overridden badge rides on the schema flag, not a hardcoded key.
    const pollField = view.host.querySelector('[data-testid="runtime-setting-gpu.poll_interval"]');
    assert.match(pollField.textContent, /已修改/);
    const turnsField = view.host.querySelector('[data-testid="runtime-setting-agent.max_turns"]');
    assert.doesNotMatch(turnsField.textContent, /已修改/);
  } finally {
    await view.cleanup();
  }
});

test('edit + save sends a PATCH payload with expected_revision', async () => {
  const t = transport();
  const view = await render(React.createElement(RuntimeSettingsPanel, {
    connectionId: 'hashi4', language: 'zh-CN', transport: t,
  }));
  try {
    await flush();
    const input = view.host.querySelector('[id="runtime-setting-input-agent.max_turns"]');
    await type(input, '12');
    const saveButton = [...view.host.querySelectorAll('button')]
      .find((button) => button.textContent.includes('保存修改'));
    assert.ok(saveButton);
    assert.equal(saveButton.disabled, false);
    await click(saveButton);
    await flush();
    assert.equal(t.patches.length, 1);
    assert.deepEqual(t.patches[0], {
      expectedRevision: 'rev-1',
      updates: { 'agent.max_turns': 12 },
    });
    assert.match(view.text(), /已保存/);
  } finally {
    await view.cleanup();
  }
});

test('reset buttons send the scoped POST payloads with expected_revision', async () => {
  const t = transport();
  const view = await render(React.createElement(RuntimeSettingsPanel, {
    connectionId: 'hashi4', language: 'zh-CN', transport: t,
  }));
  try {
    await flush();
    const keyButtons = [...view.host.querySelectorAll('button')]
      .filter((button) => button.textContent.trim() === '重置' && !button.disabled);
    const allButtons = [...view.host.querySelectorAll('button')]
      .filter((button) => button.textContent.trim() === '重置');
    assert.equal(allButtons.length, 2, 'per-key reset rendered for every schema setting');
    // Both start disabled: no dirty drafts means there is nothing to reset.
    assert.equal(keyButtons.length, 0, 'per-key reset stays disabled while clean');
    // Each reset returns the next revision so we can prove every later call
    // carries the revision from the snapshot the previous reset produced.
    let resetRev = 1;
    t.reset = async (args) => {
      t.resets.push(args);
      resetRev += 1;
      return { ok: true, status: 200, snapshot: snapshot({ revision: `rev-${resetRev}` }) };
    };
    const input = view.host.querySelector('[id="runtime-setting-input-agent.max_turns"]');
    await type(input, '9');
    await flush();
    const dirtyKeyButton = [...view.host.querySelectorAll('button')]
      .filter((button) => button.textContent.trim() === '重置' && !button.disabled);
    assert.equal(dirtyKeyButton.length, 1, 'per-key reset enables once its draft is dirty');
    await click(dirtyKeyButton[0]);
    await flush();
    const groupButton = [...view.host.querySelectorAll('button')]
      .find((button) => button.textContent.includes('重置分组'));
    await click(groupButton);
    await flush();
    const allButton = [...view.host.querySelectorAll('button')]
      .find((button) => button.textContent.includes('全部重置'));
    await click(allButton);
    await flush();
    assert.equal(t.resets.length, 3, 'key, group and all resets all fired');
    // Each call rides the revision of the snapshot its previous reset returned.
    assert.deepEqual(t.resets[0], { expectedRevision: 'rev-1', scope: 'key', target: 'agent.max_turns' });
    assert.deepEqual(t.resets[1], { expectedRevision: 'rev-2', scope: 'group', target: 'agent' });
    assert.deepEqual(t.resets[2], { expectedRevision: 'rev-3', scope: 'all', target: null });
  } finally {
    await view.cleanup();
  }
});

test('409 conflict shows a refresh banner and 404 shows the unsupported fallback', async () => {
  const conflict = transport({
    patchResult: { ok: false, status: 409, code: 'settings_revision_conflict' },
  });
  const view = await render(React.createElement(RuntimeSettingsPanel, {
    connectionId: 'hashi4', language: 'zh-CN', transport: conflict,
  }));
  try {
    await flush();
    const input = view.host.querySelector('[id="runtime-setting-input-gpu.poll_interval"]');
    await type(input, '3');
    const saveButton = [...view.host.querySelectorAll('button')]
      .find((button) => button.textContent.includes('保存修改'));
    await click(saveButton);
    await flush();
    assert.match(view.text(), /其他会话中变更/);
    assert.match(view.text(), /刷新/);
  } finally {
    await view.cleanup();
  }

  const unsupported = transport({
    fetchResult: { ok: false, status: 404, code: 'runtime_settings_http_404' },
  });
  const fallback = await render(React.createElement(RuntimeSettingsPanel, {
    connectionId: 'hashi4', language: 'zh-CN', transport: unsupported,
  }));
  try {
    await flush();
    assert.match(fallback.text(), /暂不支持/);
  } finally {
    await fallback.cleanup();
  }
});

test('pure policies: buildUpdates clamps to schema bounds, dirtyKeys tracks drafts', async () => {
  const snap = snapshot();
  assert.deepEqual(
    api.buildUpdates({ 'agent.max_turns': '999', 'gpu.poll_interval': '0.1' }, snap),
    { 'agent.max_turns': 64, 'gpu.poll_interval': 0.5 },
  );
  assert.deepEqual(api.dirtyKeys({}, snap), new Set());
  assert.deepEqual(
    [...api.dirtyKeys({ 'agent.max_turns': '12' }, snap)],
    ['agent.max_turns'],
  );
  assert.equal(api.classifyRuntimeSettingsFailure({ status: 404 }), 'unsupported');
  assert.equal(api.classifyRuntimeSettingsFailure({ status: 409 }), 'conflict');
  assert.equal(api.classifyRuntimeSettingsFailure({ status: 422 }), 'validation');
  assert.equal(api.classifyRuntimeSettingsFailure({ status: 503 }), 'unavailable');
});