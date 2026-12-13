import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { SELF_UPDATE_TEXT } from './selfUpdateText.js';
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

const { default: SelfUpdatePanel } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { default } from './SelfUpdatePanel.jsx';",
});

const ui = SELF_UPDATE_TEXT.en;

function statusPayload(overrides = {}) {
  return {
    configured: true,
    branch: 'main',
    commitShort: '7fd47f4c',
    commit: '7fd47f4c00000000000000000000000000000000',
    dirty: false,
    running: null,
    lastRun: null,
    ...overrides,
  };
}

function jsonResponse(payload, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    async json() { return payload; },
  };
}

/**
 * Records every request the panel makes. The start endpoint can be held
 * pending so a test can observe the panel mid-click.
 */
function installFetch({
  status, start = null, afterStart = null, statusFailuresAfterStart = 0,
  cancel = null, afterCancel = null, statusFailuresAfterCancel = 0,
}) {
  const calls = [];
  let releaseStart = null;
  let started = false;
  let cancelled = false;
  let pendingStatusFailures = statusFailuresAfterStart;
  let pendingStatusFailuresAfterCancel = statusFailuresAfterCancel;
  const startGate = start === 'pending'
    ? new Promise((resolve) => { releaseStart = resolve; })
    : null;
  const fetchImpl = async (url, options = {}) => {
    const target = String(url);
    const method = options.method || 'GET';
    calls.push({ url: target, method, body: options.body });
    if (target.includes('/api/self-update/status')) {
      // Simulates the server being briefly unreachable while the update it
      // already accepted keeps running.
      if (started && pendingStatusFailures > 0) {
        pendingStatusFailures -= 1;
        throw new Error('self_update_status_unavailable');
      }
      // A server that accepted the cancel request can still be unreachable
      // for a while: the update may be finishing behind a restart.
      if (cancelled && pendingStatusFailuresAfterCancel > 0) {
        pendingStatusFailuresAfterCancel -= 1;
        throw new Error('self_update_status_unavailable');
      }
      if (cancelled && afterCancel) return jsonResponse(afterCancel);
      return jsonResponse(started && afterStart ? afterStart : status);
    }
    if (target.includes('/api/self-update/cancel')) {
      if (cancel && cancel.error) {
        return jsonResponse({ error_code: 'cancel_unavailable' }, { ok: false, status: 503 });
      }
      cancelled = true;
      return jsonResponse({ ok: true });
    }
    if (target.includes('/api/self-update/start')) {
      started = true;
      if (startGate) { await startGate; return jsonResponse({ ok: true }); }
      if (start && typeof start === 'object' && start.error) {
        return jsonResponse(start.error, { ok: false, status: 409 });
      }
      return jsonResponse({ ok: true });
    }
    if (target.includes('/api/self-update/log')) return jsonResponse({ entries: [] });
    return jsonResponse({});
  };
  const saved = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  return {
    calls,
    startCalls: () => calls.filter((call) => call.url.includes('/api/self-update/start')),
    release: () => releaseStart?.(),
    restore: () => { globalThis.fetch = saved; },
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
  await act(async () => root.render(React.createElement(SelfUpdatePanel, { ui, ...props })));
  const document = dom.window.document;
  const click = async (element) => {
    await act(async () => {
      element.dispatchEvent(new dom.window.Event('click', { bubbles: true }));
    });
  };
  return {
    document,
    click,
    deployButton: () => document.querySelector('.self-update-deploy'),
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

test('one click on the deploy button starts exactly one update, with no confirmation step', async () => {
  const network = installFetch({ status: statusPayload(), start: 'pending' });
  const rendered = await render();
  try {
    const button = rendered.deployButton();
    assert.ok(button, 'the deploy button is present');
    assert.equal(button.disabled, false);

    await rendered.click(button);

    // Exactly one request went out, and it asked for the automatic mode.
    const startCalls = network.startCalls();
    assert.equal(startCalls.length, 1);
    assert.equal(startCalls[0].method, 'POST');
    assert.equal(JSON.parse(startCalls[0].body).mode, 'auto');

    // The old second confirmation never appears at any point in the flow.
    assert.equal(rendered.document.querySelector('[role="alertdialog"]'), null);
    assert.equal(rendered.document.querySelector('.self-update-confirm'), null);

    // The button is replaced by progress right away, so a second click cannot
    // queue a second task.
    assert.equal(rendered.deployButton(), null);
    const progress = rendered.document.querySelector('.self-update-progress');
    assert.ok(progress, 'progress replaces the deploy controls immediately');
    assert.ok(progress.textContent.includes(ui.deployConfirmEffect),
      'the former confirmation copy explains what is happening instead of gating it');

    await act(async () => { network.release(); await Promise.resolve(); });
    assert.equal(network.startCalls().length, 1, 'finishing the request adds no second request');
  } finally {
    network.restore();
    await rendered.close();
  }
});

test('a dirty worktree still asks how to handle local changes, then starts once', async () => {
  const network = installFetch({
    status: statusPayload({
      dirty: true,
      localChangesCheck: { requiresChoice: true, conflicting: [{ path: 'src/app.jsx' }] },
    }),
  });
  const rendered = await render();
  try {
    await rendered.click(rendered.deployButton());

    // Nothing is started before the user chooses a handling mode.
    assert.equal(network.startCalls().length, 0);

    const dialog = rendered.document.querySelector('[role="alertdialog"]');
    assert.ok(dialog, 'the local-changes choice is shown');
    assert.ok(dialog.closest('.self-update-overlay'),
      'the choice is anchored to the viewport, not to a block below the fold');
    assert.ok(dialog.textContent.includes('src/app.jsx'));

    const stash = [...dialog.querySelectorAll('button')]
      .find((button) => button.textContent === ui.localChangesOptionStash);
    assert.ok(stash, 'the stash option is reachable');
    await rendered.click(stash);

    const startCalls = network.startCalls();
    assert.equal(startCalls.length, 1);
    assert.equal(JSON.parse(startCalls[0].body).mode, 'stash');
    assert.equal(rendered.document.querySelector('[role="alertdialog"]'), null,
      'the dialog closes once the chosen mode is dispatched');
  } finally {
    network.restore();
    await rendered.close();
  }
});

test('a refused start reports next to the deploy controls', async () => {
  const network = installFetch({
    status: statusPayload(),
    start: { error: { error_code: 'update_in_progress' } },
  });
  const rendered = await render();
  try {
    await rendered.click(rendered.deployButton());
    assert.equal(network.startCalls().length, 1);

    const error = rendered.document.querySelector('.self-update-error');
    assert.ok(error, 'the refusal is shown');
    assert.equal(error.getAttribute('role'), 'alert');
    // Rendered directly after the deploy controls, never below them.
    assert.equal(error.previousElementSibling?.className, 'instance-restart-buttons');
    assert.ok(error.textContent.includes(ui.updateInProgress));
    assert.equal(rendered.deployButton()?.disabled, false, 'the button is usable again after the refusal');
  } finally {
    network.restore();
    await rendered.close();
  }
});

test('a status read that fails right after the 202 recovers by itself, without a second start', async () => {
  // The server accepted the update (202) and is building; the follow-up read
  // fails twice, exactly like a server that is briefly unreachable mid-cutover.
  const network = installFetch({
    status: statusPayload(),
    afterStart: statusPayload({ running: { phase: 'building', runId: 'run-1' } }),
    statusFailuresAfterStart: 2,
  });
  const rendered = await render({ statusRetry: { attempts: 4, delayMs: 50 } });
  try {
    await rendered.click(rendered.deployButton());
    assert.equal(network.startCalls().length, 1, 'the click still sends exactly one start');

    // While the read is failing the panel keeps the accepted state: progress
    // stays and the clickable deployment controls stay gone.
    assert.equal(Boolean(rendered.deployButton()), false, 'the deploy button does not come back');
    assert.ok(rendered.document.querySelector('.self-update-progress'),
      'progress remains on screen while the status read is failing');

    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)); });

    const progress = rendered.document.querySelector('.self-update-progress');
    assert.ok(progress, 'progress is still shown after the retry');
    assert.ok(progress.textContent.includes(ui.phaseBuilding),
      'the retried read reports the real server phase');
    assert.equal(network.startCalls().length, 1, 'no start request is ever re-sent');
    assert.equal(rendered.document.querySelector('.self-update-error'), null,
      'a recovered read leaves no stale error behind');
  } finally {
    network.restore();
    await rendered.close();
  }
});

test('when the status stays unreadable the accepted state is kept, and Refresh re-reads it', async () => {
  const network = installFetch({
    status: statusPayload(),
    afterStart: statusPayload({ running: { phase: 'building', runId: 'run-1' } }),
    statusFailuresAfterStart: 99,
  });
  const rendered = await render({ statusRetry: { attempts: 3, delayMs: 0 } });
  try {
    await rendered.click(rendered.deployButton());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });

    const progress = rendered.document.querySelector('.self-update-progress');
    assert.ok(progress, 'the accepted update stays visible');
    assert.equal(Boolean(rendered.deployButton()), false, 'the deploy button is not re-opened on a stale snapshot');
    const error = rendered.document.querySelector('.self-update-error');
    assert.ok(error && error.textContent.includes(ui.acceptedProgressUnknown),
      'the panel says the update was accepted but its progress is unreadable');
    assert.equal(network.startCalls().length, 1);

    // The in-progress Refresh only re-reads the status; it never starts again.
    const refresh = [...progress.querySelectorAll('button')]
      .find((button) => button.textContent === ui.refreshVersion);
    assert.ok(refresh, 'the accepted state offers a Refresh action');
    await rendered.click(refresh);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
    assert.equal(network.startCalls().length, 1, 'Refresh never re-sends the start request');
    assert.ok(rendered.document.querySelector('.self-update-progress'), 'progress is still shown');
  } finally {
    network.restore();
    await rendered.close();
  }
});

function progressCancelButton(rendered) {
  const progress = rendered.document.querySelector('.self-update-progress');
  if (!progress) return null;
  return [...progress.querySelectorAll('button')]
    .find((button) => button.textContent === ui.cancelUpdate || button.textContent === ui.cancellingUpdate);
}

test('a cancel that never reached the server keeps the update on screen instead of re-opening it', async () => {
  // The cancel endpoint answers 503 and the status stays unreadable: the
  // update may well still be running, so the progress row must survive.
  const network = installFetch({
    status: statusPayload(),
    afterStart: statusPayload({ running: { phase: 'building', runId: 'run-1' } }),
    cancel: { error: true },
    statusFailuresAfterCancel: 99,
  });
  const rendered = await render({ statusRetry: { attempts: 3, delayMs: 0 } });
  try {
    await rendered.click(rendered.deployButton());
    assert.equal(network.startCalls().length, 1);

    const cancel = progressCancelButton(rendered);
    assert.ok(cancel, 'the running update offers Cancel');
    await rendered.click(cancel);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });

    assert.equal(Boolean(rendered.deployButton()), false,
      'a rejected cancel does not bring the deploy button back');
    assert.ok(rendered.document.querySelector('.self-update-progress'),
      'the running update stays on screen');
    const error = rendered.document.querySelector('.self-update-error');
    assert.ok(error && error.textContent.includes(ui.cancelUpdateFailed),
      'the failed cancel is reported instead of silently ignored');
    assert.equal(network.startCalls().length, 1, 'no second update is ever started');

    // Once the status is readable again the real phase comes back, not an idle
    // panel with a live button.
    const refresh = [...rendered.document.querySelectorAll('.self-update-progress button')]
      .find((button) => button.textContent === ui.refreshVersion);
    await rendered.click(refresh);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
    assert.ok(rendered.document.querySelector('.self-update-progress'), 'progress is still shown');
    assert.equal(Boolean(rendered.deployButton()), false);
  } finally {
    network.restore();
    await rendered.close();
  }
});

test('an accepted cancel keeps progress while the status is still unreadable', async () => {
  const network = installFetch({
    status: statusPayload(),
    afterStart: statusPayload({ running: { phase: 'building', runId: 'run-1' } }),
    statusFailuresAfterCancel: 99,
  });
  const rendered = await render({ statusRetry: { attempts: 3, delayMs: 0 } });
  try {
    await rendered.click(rendered.deployButton());
    await rendered.click(progressCancelButton(rendered));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)); });

    assert.equal(Boolean(rendered.deployButton()), false,
      'a cancel receipt alone does not unlock the deploy button');
    assert.ok(rendered.document.querySelector('.self-update-progress'),
      'the accepted cancel keeps the progress row on screen');
    const notice = rendered.document.querySelector('.self-update-notice');
    assert.ok(notice && notice.textContent.includes(ui.cancelRequestedWaiting),
      'waiting for the update to stop is stated explicitly');
    const error = rendered.document.querySelector('.self-update-error');
    assert.ok(error && error.textContent.includes(ui.acceptedProgressUnknown),
      'the unreadable status is reported, not guessed');
    assert.equal(network.startCalls().length, 1);
  } finally {
    network.restore();
    await rendered.close();
  }
});

test('an accepted cancel that the server has not stopped yet keeps progress', async () => {
  // The cancel endpoint only records the request; the update is still
  // building. The panel must keep showing it, and say it is waiting.
  const network = installFetch({
    status: statusPayload(),
    afterStart: statusPayload({ running: { phase: 'building', runId: 'run-1' } }),
  });
  const rendered = await render({ statusRetry: { attempts: 3, delayMs: 0 } });
  try {
    await rendered.click(rendered.deployButton());
    await rendered.click(progressCancelButton(rendered));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });

    const progress = rendered.document.querySelector('.self-update-progress');
    assert.ok(progress, 'the still-running update stays visible');
    assert.ok(progress.textContent.includes(ui.phaseBuilding), 'the real phase is shown');
    assert.ok(rendered.document.querySelector('.self-update-notice').textContent
      .includes(ui.cancelRequestedWaiting));
    assert.equal(Boolean(rendered.deployButton()), false);
    assert.equal(network.startCalls().length, 1);
  } finally {
    network.restore();
    await rendered.close();
  }
});

test('once the server reports the cancelled run, progress clears and the button returns', async () => {
  // The guard against the opposite failure: keeping the progress row must not
  // become a panel that never lets go after the update really stopped.
  const network = installFetch({
    status: statusPayload(),
    afterStart: statusPayload({ running: { phase: 'building', runId: 'run-1' } }),
    afterCancel: statusPayload({
      lastRun: { phase: 'cancelled', cancelledAt: new Date().toISOString(), runId: 'run-1' },
    }),
  });
  const rendered = await render({ statusRetry: { attempts: 3, delayMs: 0 } });
  try {
    await rendered.click(rendered.deployButton());
    await rendered.click(progressCancelButton(rendered));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });

    assert.equal(rendered.document.querySelector('.self-update-progress'), null,
      'progress goes away once the server confirms the update stopped');
    assert.ok(rendered.deployButton(), 'the deploy button is usable again');
    const notice = rendered.document.querySelector('.self-update-notice');
    assert.ok(notice && notice.textContent.includes(ui.updateCancelled),
      'the terminal cancelled result is presented');
  } finally {
    network.restore();
    await rendered.close();
  }
});

test('the local-changes overlay is a fixed, viewport-anchored layer', () => {
  const cssPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'self-update.css');
  const css = fs.readFileSync(cssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const overlay = /\.self-update-overlay\s*\{([^}]*)\}/.exec(css);
  assert.ok(overlay, '.self-update-overlay is defined');
  assert.match(overlay[1], /position:\s*fixed/,
    'the overlay must be fixed, otherwise it scrolls away with the panel');
  assert.match(overlay[1], /z-index:\s*var\(--ui-z-index-modal\)/);
});

test('hubManaged mode renders a clean read-only version card with zero Windows-service warning or update controls', async () => {
  const network = installFetch({
    status: statusPayload({
      branch: 'main',
      commitShort: 'c98c79d',
      dirty: true,
      trackedChanges: [{ path: 'README.md' }],
      supervisor: { gateCapable: false },
    }),
  });
  const rendered = await render({ hubManaged: true });
  try {
    const text = rendered.document.body.textContent || '';
    assert.ok(text.includes(ui.selfUpdateSection), 'keeps Updates & deployment heading');
    assert.ok(text.includes(ui.selfUpdateHubManagedNote), 'shows Hub-managed note');
    assert.ok(text.includes('main · c98c79d'), 'shows current version');
    assert.equal(text.includes(ui.supervisorLegacyNotice), false, 'hides Windows-service legacy notice');
    assert.equal(text.includes(ui.dirtyWorktree), false, 'hides dirty worktree details');
    assert.equal(rendered.document.querySelector('input[type="password"]'), null, 'hides GitHub token input');
    assert.equal(rendered.deployButton(), null, 'hides deploy button');
    assert.equal(rendered.document.querySelector('.self-update-log-toggle'), null, 'hides log toggle');
  } finally {
    network.restore();
    await rendered.close();
  }
});

test('standalone mode (hubManaged false) keeps token input, supervisor notice, and update controls intact', async () => {
  const network = installFetch({
    status: statusPayload({
      branch: 'main',
      commitShort: 'c98c79d',
      supervisor: { gateCapable: false },
    }),
  });
  const rendered = await render({ hubManaged: false });
  try {
    const text = rendered.document.body.textContent || '';
    assert.ok(text.includes(ui.supervisorLegacyNotice), 'standalone preserves legacy supervisor notice');
    assert.ok(rendered.document.querySelector('input[type="password"]'), 'standalone preserves token input');
    assert.ok(rendered.deployButton(), 'standalone preserves deploy button');
    assert.equal(text.includes(ui.selfUpdateHubManagedNote), false, 'standalone hides Hub-managed note');
  } finally {
    network.restore();
    await rendered.close();
  }
});
