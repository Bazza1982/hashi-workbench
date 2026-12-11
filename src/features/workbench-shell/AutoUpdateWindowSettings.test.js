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

const { AutoUpdateWindowSettings } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { AutoUpdateWindowSettings } from './AutoUpdateWindowSettings.jsx';",
});
const {
  autoUpdateResultView,
  describeAutoWindowWindow,
  hhmmFromTimeInput,
  timeInputFromHhmm,
} = await import('./autoUpdateSettings.js');

function settings(overrides = {}) {
  return {
    enabled: false,
    start: '',
    end: '',
    invalid: false,
    unusable_reason: 'disabled',
    in_window: false,
    running: false,
    token_available: true,
    last: null,
    lastRun: null,
    loading: false,
    saving: false,
    request_error: '',
    save: async () => ({ ok: true }),
    refresh: async () => {},
    ...overrides,
  };
}

// React keeps its own value tracker on inputs, so a plain `input.value = x`
// is invisible to onChange. Going through the prototype setter is the
// documented way to simulate a user edit.
async function type(input, value) {
  const setter = Object.getOwnPropertyDescriptor(bootstrap.window.HTMLInputElement.prototype, 'value').set;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new bootstrap.window.Event('input', { bubbles: true }));
  });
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

test('time input values and the stored HHMM shape convert both ways', () => {
  assert.equal(hhmmFromTimeInput('23:30'), '2330');
  assert.equal(hhmmFromTimeInput('01:05'), '0105');
  assert.equal(hhmmFromTimeInput('9:30'), '0930');
  assert.equal(hhmmFromTimeInput(''), '');
  assert.equal(hhmmFromTimeInput('24:00'), '');
  // A numeric keypad produces four digits and no colon.
  assert.equal(hhmmFromTimeInput('2330'), '2330');
  assert.equal(hhmmFromTimeInput('0105'), '0105');
  assert.equal(hhmmFromTimeInput('2460'), '');
  assert.equal(hhmmFromTimeInput('23300'), '');
  assert.equal(timeInputFromHhmm('2330'), '23:30');
  assert.equal(timeInputFromHhmm('0130'), '01:30');
  assert.equal(timeInputFromHhmm(''), '');
  assert.equal(timeInputFromHhmm('9am'), '');
  assert.equal(describeAutoWindowWindow('2330', '0130'), '23:30 - 01:30');
  assert.equal(describeAutoWindowWindow('', '0130'), '');
});

test('the last automatic attempt is presented from server facts only', () => {
  assert.equal(autoUpdateResultView(settings()).key, 'autoUpdateResultNever');

  assert.equal(autoUpdateResultView(settings({
    last: { result: 'up_to_date', at: '2026-12-01T01:00:00.000Z' },
  })).key, 'autoUpdateResultUpToDate');

  assert.equal(autoUpdateResultView(settings({
    last: { result: 'token_missing', at: '2026-12-01T01:00:00.000Z' },
  })).key, 'autoUpdateResultTokenMissing');

  const failed = autoUpdateResultView(settings({
    last: { result: 'failed', at: '2026-12-01T01:00:00.000Z', detail: 'fetch_failed' },
  }));
  assert.equal(failed.key, 'autoUpdateResultFailed');
  assert.equal(failed.detail, 'fetch_failed');

  // Started, but the update record is not (yet) proof of success.
  assert.equal(autoUpdateResultView(settings({
    last: { result: 'started', at: '2026-12-01T01:00:00.000Z' },
  })).key, 'autoUpdateResultStarted');

  assert.equal(autoUpdateResultView(settings({
    last: { result: 'started', at: '2026-12-01T01:00:00.000Z' },
    lastRun: { phase: 'done', verified: true, to: 'b'.repeat(40), completedAt: '2026-12-01T01:06:00.000Z' },
  })).key, 'autoUpdateResultSuccess');

  assert.equal(autoUpdateResultView(settings({
    last: { result: 'started', at: '2026-12-01T01:00:00.000Z' },
    lastRun: { phase: 'failed', error: 'verify_failed', failedAt: '2026-12-01T01:05:00.000Z' },
  })).key, 'autoUpdateResultFailed');

  // A rolled-back update is a failure, never a success.
  assert.equal(autoUpdateResultView(settings({
    last: { result: 'started', at: '2026-12-01T01:00:00.000Z' },
    lastRun: { phase: 'rolled_back', rolledBackAt: '2026-12-01T01:05:00.000Z' },
  })).tone, 'error');

  // The server records the terminal state of THAT automatic attempt, so the
  // panel no longer has to infer it from a shared update record.
  assert.equal(autoUpdateResultView(settings({
    last: { result: 'succeeded', at: '2026-12-01T01:00:00.000Z', finishedAt: '2026-12-01T01:06:00.000Z', detail: '' },
  })).key, 'autoUpdateResultSuccess');

  assert.equal(autoUpdateResultView(settings({
    last: { result: 'cancelled', at: '2026-12-01T01:00:00.000Z', detail: '' },
  })).key, 'autoUpdateResultCancelled');

  // The window closed before the attempt could commit: nothing ran.
  assert.equal(autoUpdateResultView(settings({
    last: { result: 'not_run', at: '2026-12-01T01:00:00.000Z', detail: 'window_closed' },
  })).key, 'autoUpdateResultNotRun');

  assert.equal(autoUpdateResultView(settings({
    last: { result: 'rolled_back', at: '2026-12-01T01:00:00.000Z', detail: 'verify_failed' },
  })).key, 'autoUpdateResultFailed');
});

test('the block shows the saved window, the switch and the result', async () => {
  const view = await render(React.createElement(AutoUpdateWindowSettings, {
    language: 'en',
    settings: settings({
      enabled: true, start: '2330', end: '0130', in_window: true,
      last: { result: 'up_to_date', at: '2026-12-01T01:00:00.000Z' },
    }),
  }));
  try {
    const text = view.text();
    assert.match(text, /Automatic upgrade/u);
    assert.match(text, /23:30 - 01:30/u);
    assert.match(text, /currently inside the window/u);
    assert.match(text, /Last automatic attempt: already up to date, no restart/u);
    const toggle = view.host.querySelector('input[type="checkbox"]');
    assert.equal(toggle.checked, true);
    assert.equal(view.host.querySelector('#system-settings-auto-start').value, '23:30');
    assert.equal(view.host.querySelector('#system-settings-auto-end').value, '01:30');
  } finally {
    await view.cleanup();
  }
});

test('a missing GitHub token does not mark an automatic window unavailable', async () => {
  const view = await render(React.createElement(AutoUpdateWindowSettings, {
    language: 'en',
    settings: settings({ enabled: true, start: '0900', end: '1700', token_available: false }),
  }));
  try {
    assert.doesNotMatch(view.text(), /token.*unavailable/iu);
  } finally {
    await view.cleanup();
  }
});

test('saving posts the window in the stored HHMM shape', async () => {
  const calls = [];
  const view = await render(React.createElement(AutoUpdateWindowSettings, {
    language: 'en',
    settings: settings({ enabled: false, save: async (value) => { calls.push(value); return { ok: true }; } }),
  }));
  try {
    const toggle = view.host.querySelector('input[type="checkbox"]');
    // React publishes checkbox changes through a click event.
    await act(async () => {
      toggle.dispatchEvent(new bootstrap.window.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(toggle.checked, true);
    const start = view.host.querySelector('#system-settings-auto-start');
    const end = view.host.querySelector('#system-settings-auto-end');
    assert.equal(start.disabled, false, 'times become editable once the switch is on');
    await type(start, '22:45');
    await type(end, '02:15');
    const save = Array.from(view.host.querySelectorAll('button'))
      .find((button) => /Save window/u.test(button.textContent || ''));
    assert.ok(save, 'the save button is present');
    await act(async () => { save.dispatchEvent(new bootstrap.window.MouseEvent('click', { bubbles: true })); });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], { enabled: true, start: '2245', end: '0215' });
  } finally {
    await view.cleanup();
  }
});

// The reported defect: the fields ask for the numeric keypad, whose digits have
// no colon, so four digits used to be turned into an empty value and the real
// route answered `auto_window_invalid`. The same four digits must save the same
// stored value a colon input produces.
test('a numeric keypad completes the entry and saves the stored HHMM value', async () => {
  const calls = [];
  const view = await render(React.createElement(AutoUpdateWindowSettings, {
    language: 'en',
    settings: settings({
      enabled: true,
      start: '0900',
      end: '1700',
      save: async (value) => { calls.push(value); return { ok: true }; },
    }),
  }));
  try {
    const start = view.host.querySelector('#system-settings-auto-start');
    const end = view.host.querySelector('#system-settings-auto-end');
    assert.equal(start.value, '09:00', 'the stored value reads back in 24-hour form');
    // What a numeric keypad can actually produce: digits only.
    await type(start, '2330');
    await type(end, '0130');
    const save = Array.from(view.host.querySelectorAll('button'))
      .find((button) => /Save window/u.test(button.textContent || ''));
    await act(async () => { save.dispatchEvent(new bootstrap.window.MouseEvent('click', { bubbles: true })); });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], { enabled: true, start: '2330', end: '0130' });
    // Leaving the field shows the digits back in the panel's own form.
    await act(async () => {
      start.dispatchEvent(new bootstrap.window.FocusEvent('focusout', { bubbles: true }));
    });
    assert.equal(start.value, '23:30');
  } finally {
    await view.cleanup();
  }
});

test('the editor stays usable when the page is only showing a cached view', async () => {
  // The window belongs to this Workbench, so being offline must not silently
  // grey it out: the operator can still change when upgrades happen.
  const view = await render(React.createElement(AutoUpdateWindowSettings, {
    language: 'en',
    settings: settings({ enabled: true, start: '0900', end: '1700' }),
  }));
  try {
    assert.equal(view.host.querySelector('input[type="checkbox"]').disabled, false);
    assert.equal(view.host.querySelector('#system-settings-auto-start').disabled, false);
  } finally {
    await view.cleanup();
  }
});
