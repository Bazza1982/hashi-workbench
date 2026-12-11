import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';

import {
  backendConnectionNotMonitored,
  backendConnectionSelectable,
  remoteDiagnosticsView,
} from './hashiConnectionPresentation.js';
import { WORKBENCH_UI_TEXT } from './workbenchText.js';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

const { default: HashiRemoteDiagnostics, remoteDiagnosticsTargetKey } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { default, remoteDiagnosticsTargetKey } from './HashiRemoteDiagnostics.jsx';",
});

const ui = WORKBENCH_UI_TEXT.en;

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' });
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  dom.window.confirm = () => true;
  return {
    dom,
    restore() {
      for (const key of Object.keys(globals)) delete globalThis[key];
    },
  };
}

async function waitFor(predicate, { timeout = 2000, interval = 10 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error('waitFor timed out');
}

function buttonWithText(text) {
  return Array.from(document.querySelectorAll('button')).find((button) => button.textContent.includes(text));
}

async function openPanel(root, element) {
  await act(async () => { root.render(element); });
  await act(async () => buttonWithText(ui.remoteDiagnosticsOpen).click());
  await act(async () => {});
  // Deep diagnostics are on demand: opening the panel only shows the state
  // that already exists, so tests that need the full report ask for it here.
  const run = document.querySelector('[data-ui-action="deep-diagnostics"]');
  if (run) await act(async () => run.click());
  await act(async () => {});
}

async function openPanelWithoutRun(root, element) {
  await act(async () => { root.render(element); });
  await act(async () => buttonWithText(ui.remoteDiagnosticsOpen).click());
  await act(async () => {});
}

const connection = (overrides = {}) => ({
  id: 'hashi6',
  display_name: 'HASHI6',
  remote_url: 'http://127.0.0.1:8766',
  enabled: true,
  ...overrides,
});

const verifiedReport = (overrides = {}) => ({
  ok: true,
  local: true,
  diagnostics_available: true,
  repair_requested: false,
  repair_refused: false,
  reason_code: 'binding_verified',
  binding: { ok: true, verdict: 'verified', reason_code: 'binding_verified' },
  diagnostics: {
    lan_readiness: {
      observed_at: Date.now() / 1000,
      stale: false,
      process: { state: 'ok' },
      listener: { state: 'ok', port: 8766 },
      firewall: { state: 'ok', reason_code: 'firewall_ok', effective_policy_checked: true },
      mdns: { state: 'unknown', reason_code: 'mdns_unverified' },
    },
  },
  probe_status: {
    checked_at: new Date().toISOString(),
    gateway_status: 'ready',
    instance_online: true,
    remote_authenticated: true,
    gateway_authenticated: true,
    workbench_online: true,
    reason_code: 'authenticated_gateway_ready',
    latency_ms: 4,
  },
  repair_applicable: false,
  repair_reason: 'nothing_to_repair',
  guidance: null,
  ...overrides,
});

test('the toggle renders and the panel opens with a live or dead target, listing every saved instance', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: String(options.method || 'GET'), body: options.body ? String(options.body) : '' });
    return { ok: true, json: async () => verifiedReport() };
  };
  try {
    const offline = connection({
      id: 'hashi3',
      display_name: 'HASHI3',
      remote_url: 'http://127.0.0.1:8767',
      enabled: true,
      discovery_status: { gateway_status: 'offline', reason_code: 'hashi_connection_unreachable' },
    });
    const disabled = connection({ id: 'hashi5', display_name: 'HASHI5', enabled: false });
    await openPanel(root, React.createElement(HashiRemoteDiagnostics, {
      connections: [offline, disabled, connection()],
      activeConnectionId: '',
      ui,
    }));
    await waitFor(() => buttonWithText(ui.remoteDiagnosticsRecheck));
    assert.ok(document.querySelector('.hashi-diagnostics-panel'), 'panel opened without any active connection');
    assert.ok(buttonWithText('HASHI3'), 'offline instance listed');
    assert.ok(buttonWithText('HASHI5'), 'disabled instance listed');
    assert.ok(buttonWithText('HASHI6'), 'normal instance listed');
    await waitFor(() => document.body.textContent.includes(ui.remoteDiagnosticsStateOk));
    assert.equal(calls.filter((call) => call.url.includes('/diagnostics')).length, 1, 'exactly one bounded diagnostics run');
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('rapid open/close/open coalesces onto the single in-flight run and its payload lands on reopen', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  let releaseDiagnostics = null;
  let diagnosticsCalls = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/diagnostics')) {
      diagnosticsCalls += 1;
      await new Promise((resolve) => { releaseDiagnostics = resolve; });
      return { ok: true, json: async () => verifiedReport() };
    }
    return { ok: true, json: async () => ({}) };
  };
  try {
    await openPanel(root, React.createElement(HashiRemoteDiagnostics, { connections: [connection()], activeConnectionId: '', ui }));
    await waitFor(() => diagnosticsCalls === 1);
    await act(async () => buttonWithText(ui.remoteDiagnosticsOpen).click());
    await act(async () => buttonWithText(ui.remoteDiagnosticsOpen).click());
    await act(async () => {});
    assert.equal(diagnosticsCalls, 1, 'reopening while in flight must not start a second run');
    await act(async () => releaseDiagnostics());
    await act(async () => {});
    await waitFor(() => document.body.textContent.includes(ui.remoteDiagnosticsStateOk));
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('a run that finishes after close is discarded and never rendered', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  let releaseDiagnostics = null;
  let diagnosticsCalls = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/diagnostics')) {
      diagnosticsCalls += 1;
      await new Promise((resolve) => { releaseDiagnostics = resolve; });
      return { ok: true, json: async () => verifiedReport() };
    }
    return { ok: true, json: async () => ({}) };
  };
  try {
    await openPanel(root, React.createElement(HashiRemoteDiagnostics, { connections: [connection()], activeConnectionId: '', ui }));
    await waitFor(() => diagnosticsCalls === 1);
    await act(async () => buttonWithText(ui.remoteDiagnosticsOpen).click());
    await act(async () => releaseDiagnostics());
    await act(async () => {});
    assert.ok(!document.querySelector('.hashi-diagnostics-panel'), 'panel is closed');
    assert.ok(!document.body.textContent.includes(ui.remoteDiagnosticsScopeProcess), 'discarded payload never rendered');
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('two rapid Recheck clicks coalesce into exactly one lightweight discovery refresh, never a deep run', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  const calls = [];
  let releaseRecheck = null;
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes('/discovery/recheck')) {
      await new Promise((resolve) => { releaseRecheck = resolve; });
      return { ok: true, json: async () => ({ ok: true, probed: false }) };
    }
    if (String(url).includes('/diagnostics')) return { ok: true, json: async () => verifiedReport() };
    return { ok: true, json: async () => ({}) };
  };
  try {
    await openPanel(root, React.createElement(HashiRemoteDiagnostics, { connections: [connection()], activeConnectionId: '', ui }));
    await waitFor(() => calls.filter((url) => url.includes('/diagnostics')).length === 1);
    const recheckButton = buttonWithText(ui.remoteDiagnosticsRecheck);
    await act(async () => recheckButton.click());
    await act(async () => recheckButton.click());
    releaseRecheck();
    await act(async () => {});
    await waitFor(() => calls.filter((url) => url.includes('/discovery/recheck')).length >= 1);
    const recheckCalls = calls.filter((url) => url.includes('/discovery/recheck'));
    const diagnosticsCalls = calls.filter((url) => url.includes('/diagnostics'));
    assert.equal(recheckCalls.length, 1, 'rapid repeat clicks coalesce onto one discovery recheck');
    // Recheck is a lightweight re-probe of the selected target: the 11-second
    // Windows doctor stays behind its own explicit button, so the only
    // diagnostics call is the one the panel opened with.
    assert.equal(diagnosticsCalls.length, 1, 'recheck never launches the deep doctor');
    assert.ok(document.body.textContent.includes(ui.remoteDiagnosticsRecheckNoProbe), 'unprobed recheck is never reported as a fresh probe');
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('a lightweight recheck applies the fresh connection state without a deep run', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes('/discovery/recheck')) {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          probed: true,
          connections: [connection({
            discovery_status: {
              instance_online: true,
              remote_authenticated: true,
              gateway_status: 'ready',
              workbench_online: true,
              hashi_status: 'inactive',
              checked_at: new Date().toISOString(),
            },
          })],
        }),
      };
    }
    if (String(url).includes('/diagnostics')) return { ok: true, json: async () => verifiedReport() };
    return { ok: true, json: async () => ({}) };
  };
  try {
    const offline = connection({
      discovery_status: { instance_online: false, gateway_status: 'offline', hashi_status: 'inactive' },
    });
    await openPanel(root, React.createElement(HashiRemoteDiagnostics, {
      connections: [offline],
      activeConnectionId: '',
      ui,
    }));
    await waitFor(() => document.querySelector('.hashi-diagnostics-offline'));
    const before = calls.filter((url) => url.includes('/diagnostics')).length;
    await act(async () => buttonWithText(ui.remoteDiagnosticsRecheck).click());
    await act(async () => {});
    // The freshly observed connection replaces the stale offline card...
    await waitFor(() => !document.querySelector('.hashi-diagnostics-offline'));
    // ...without running the deep doctor again.
    assert.equal(calls.filter((url) => url.includes('/diagnostics')).length, before, 'recheck runs no deep diagnostics');
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('a recheck probes the instance the panel is showing, not the active backend', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  const recheckBodies = [];
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).includes('/discovery/recheck')) {
      recheckBodies.push(options.body ? String(options.body) : '');
      return { ok: true, json: async () => ({ ok: true, probed: true }) };
    }
    if (String(url).includes('/diagnostics')) return { ok: true, json: async () => verifiedReport() };
    return { ok: true, json: async () => ({}) };
  };
  try {
    const active = connection({ id: 'hashi6', display_name: 'HASHI6', remote_url: 'http://127.0.0.1:8766' });
    const offline = connection({
      id: 'hashi7',
      display_name: 'HASHI7',
      remote_url: 'http://192.0.2.7:8774',
      discovery_status: {
        instance_online: false,
        gateway_status: 'offline',
        reason_code: 'hashi_connection_unreachable',
      },
    });
    await openPanelWithoutRun(root, React.createElement(HashiRemoteDiagnostics, {
      connections: [active, offline],
      activeConnectionId: 'hashi6',
      ui,
    }));
    // The panel is showing the saved-but-offline instance, while the
    // conversation backend remains the active connection above.
    await act(async () => buttonWithText('HASHI7').click());
    await act(async () => buttonWithText(ui.remoteDiagnosticsRecheck).click());
    await waitFor(() => recheckBodies.length === 1);
    assert.deepEqual(
      JSON.parse(recheckBodies[0]),
      { connection_id: 'hashi7' },
      'recheck must probe the displayed connection instead of the active backend',
    );
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('a recheck that proves the route answers withdraws the advertised repair', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  const offlineProbe = {
    checked_at: new Date().toISOString(),
    gateway_status: 'offline',
    instance_online: false,
    remote_authenticated: false,
    gateway_authenticated: false,
    workbench_online: null,
    reason_code: 'hashi_connection_unreachable',
    latency_ms: 25,
  };
  globalThis.fetch = async (url) => {
    if (String(url).includes('/discovery/recheck')) {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          probed: true,
          connections: [connection({
            discovery_status: {
              instance_online: true,
              remote_authenticated: true,
              gateway_status: 'ready',
              workbench_online: true,
              hashi_status: 'active',
              checked_at: new Date().toISOString(),
            },
          })],
        }),
      };
    }
    if (String(url).includes('/diagnostics')) {
      return {
        ok: true,
        json: async () => verifiedReport({
          repair_applicable: true,
          repair_reason: 'repairable_firewall_issue',
          probe_status: offlineProbe,
          diagnostics: {
            lan_readiness: {
              observed_at: Date.now() / 1000,
              stale: false,
              firewall: { state: 'degraded', reason_code: 'firewall_rule_missing', effective_policy_checked: true },
            },
          },
        }),
      };
    }
    return { ok: true, json: async () => ({}) };
  };
  try {
    await openPanel(root, React.createElement(HashiRemoteDiagnostics, {
      connections: [connection({ discovery_status: { instance_online: false, gateway_status: 'offline' } })],
      activeConnectionId: 'hashi6',
      ui,
    }));
    await waitFor(() => buttonWithText(ui.remoteDiagnosticsRepair));
    // The lightweight recheck now observes the route answering from this PC.
    await act(async () => buttonWithText(ui.remoteDiagnosticsRecheck).click());
    await act(async () => {});
    await waitFor(() => !buttonWithText(ui.remoteDiagnosticsRepair));
    assert.ok(
      document.body.textContent.includes(ui.remoteDiagnosticsRouteVerifiedNoRepair),
      'the withdrawn button is explained by the fresh route evidence',
    );
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('a declined UAC repair shows a notice and never retries on its own', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  environment.dom.window.confirm = () => false;
  const bodies = [];
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).includes('/diagnostics')) {
      bodies.push(options.body ? String(options.body) : '');
      return {
        ok: true,
        json: async () => verifiedReport({
          repair_applicable: true,
          repair_reason: 'repairable_firewall_issue',
          // Repair is only advertised for a target that does not answer from
          // this PC; a verified route withdraws the button by design.
          probe_status: {
            checked_at: new Date().toISOString(),
            gateway_status: 'offline',
            instance_online: false,
            remote_authenticated: false,
            gateway_authenticated: false,
            workbench_online: null,
            reason_code: 'hashi_connection_unreachable',
            latency_ms: 20,
          },
          diagnostics: {
            lan_readiness: {
              observed_at: Date.now() / 1000,
              stale: false,
              firewall: { state: 'degraded', reason_code: 'firewall_rule_missing', effective_policy_checked: true },
            },
          },
        }),
      };
    }
    return { ok: true, json: async () => ({}) };
  };
  try {
    await openPanel(root, React.createElement(HashiRemoteDiagnostics, { connections: [connection()], activeConnectionId: '', ui }));
    await waitFor(() => buttonWithText(ui.remoteDiagnosticsRepair));
    await act(async () => buttonWithText(ui.remoteDiagnosticsRepair).click());
    await act(async () => {});
    assert.ok(document.body.textContent.includes(ui.remoteDiagnosticsRepairDeclined), 'decline notice shown');
    assert.ok(!bodies.some((body) => body.includes('"repair":true')), 'no repair request was ever sent');
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('repair is offered only for a confirmed fixable firewall fault and a real click sends exactly one repair', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  const bodies = [];
  let calls = 0;
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).includes('/diagnostics')) {
      calls += 1;
      bodies.push(options.body ? String(options.body) : '');
      if (calls === 1) {
        return {
          ok: true,
          json: async () => verifiedReport({
            diagnostics: {
              lan_readiness: {
                observed_at: Date.now() / 1000,
                stale: false,
                firewall: { state: 'ok', reason_code: 'firewall_ok', effective_policy_checked: true },
              },
            },
          }),
        };
      }
      return {
        ok: true,
        json: async () => verifiedReport({
          repair_requested: true,
          repair_outcome: { repaired: true, elevated: true },
          repair_applicable: false,
          repair_reason: 'nothing_to_repair',
          diagnostics: {
            lan_readiness: {
              observed_at: Date.now() / 1000,
              stale: false,
              firewall: { state: 'ok', reason_code: 'firewall_ok', effective_policy_checked: true },
            },
          },
        }),
      };
    }
    return { ok: true, json: async () => ({}) };
  };
  try {
    // First payload has a healthy firewall: no repair button may be offered.
    await openPanel(root, React.createElement(HashiRemoteDiagnostics, { connections: [connection()], activeConnectionId: '', ui }));
    await waitFor(() => document.body.textContent.includes(ui.remoteDiagnosticsStateOk));
    assert.ok(!buttonWithText(ui.remoteDiagnosticsRepair), 'healthy firewall must not advertise repair');

    // A deep run now returns a repairable firewall fault. Recheck itself is
    // lightweight and never re-runs the doctor, so the deep button is the
    // explicit action that refreshes the report.
    globalThis.fetch = async (url, options = {}) => {
      if (String(url).includes('/discovery/recheck')) return { ok: true, json: async () => ({ ok: true, probed: true }) };
      if (String(url).includes('/diagnostics')) {
        bodies.push(options.body ? String(options.body) : '');
        if (bodies[bodies.length - 1].includes('"repair":true')) {
          return {
            ok: true,
            json: async () => verifiedReport({
              repair_requested: true,
              repair_outcome: { repaired: true, elevated: true },
              repair_applicable: false,
              repair_reason: 'nothing_to_repair',
            }),
          };
        }
        return {
          ok: true,
          json: async () => verifiedReport({
            repair_applicable: true,
            repair_reason: 'repairable_firewall_issue',
            // A repair is only ever advertised for a target that does not
            // answer from this PC: a verified route withdraws the button.
            probe_status: {
              checked_at: new Date().toISOString(),
              gateway_status: 'offline',
              instance_online: false,
              remote_authenticated: false,
              gateway_authenticated: false,
              workbench_online: null,
              reason_code: 'hashi_connection_unreachable',
              latency_ms: 30,
            },
            diagnostics: {
              lan_readiness: {
                observed_at: Date.now() / 1000,
                stale: false,
                firewall: { state: 'degraded', reason_code: 'firewall_rule_missing', effective_policy_checked: true },
              },
            },
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    };
    const deepRun = document.querySelector('[data-ui-action="deep-diagnostics"]');
    await act(async () => deepRun.click());
    await act(async () => {});
    await waitFor(() => buttonWithText(ui.remoteDiagnosticsRepair));
    await act(async () => buttonWithText(ui.remoteDiagnosticsRepair).click());
    await act(async () => {});
    await waitFor(() => document.body.textContent.includes(ui.remoteDiagnosticsRepairDone));
    const repairBodies = bodies.filter((body) => body.includes('"repair":true'));
    assert.equal(repairBodies.length, 1, 'exactly one real repair request');
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('a firewall fault that repair cannot fix is reported honestly without a repair button', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  globalThis.fetch = async (url) => {
    if (String(url).includes('/diagnostics')) {
      return {
        ok: true,
        json: async () => verifiedReport({
          repair_applicable: false,
          repair_reason: 'firewall_issue_not_auto_repairable',
          diagnostics: {
            lan_readiness: {
              observed_at: Date.now() / 1000,
              stale: false,
              firewall: { state: 'degraded', reason_code: 'firewall_local_rules_ignored_by_policy', effective_policy_checked: true },
            },
          },
        }),
      };
    }
    return { ok: true, json: async () => ({}) };
  };
  try {
    await openPanel(root, React.createElement(HashiRemoteDiagnostics, { connections: [connection()], activeConnectionId: '', ui }));
    await waitFor(() => document.body.textContent.includes(ui.remoteDiagnosticsRepairNotFixable));
    assert.ok(!buttonWithText(ui.remoteDiagnosticsRepair), 'non-fixable firewall fault must not advertise repair');
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('selecting another target mid-flight discards the old payload and never chains a deep run onto the new target', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  const calls = [];
  let releaseA = null;
  let releaseB = null;
  const base = verifiedReport();
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: String(options.method || 'GET'), body: options.body ? String(options.body) : '' });
    if (String(url).includes('hashi5/diagnostics')) {
      await new Promise((resolve) => { releaseA = resolve; });
      const report = structuredClone(base);
      report.diagnostics.lan_readiness.firewall = {
        state: 'degraded',
        reason_code: 'OLD-TARGET-MARKER',
        effective_policy_checked: true,
      };
      return { ok: true, json: async () => report };
    }
    if (String(url).includes('hashi6/diagnostics')) {
      await new Promise((resolve) => { releaseB = resolve; });
      const report = structuredClone(base);
      report.diagnostics.lan_readiness.firewall = {
        state: 'degraded',
        reason_code: 'NEW-TARGET-MARKER',
        effective_policy_checked: true,
      };
      return { ok: true, json: async () => report };
    }
    return { ok: true, json: async () => ({}) };
  };
  try {
    const targetA = connection({ id: 'hashi5', display_name: 'HASHI5', remote_url: 'http://127.0.0.1:8767' });
    const targetB = connection({ id: 'hashi6', display_name: 'HASHI6', remote_url: 'http://127.0.0.1:8766' });
    await openPanel(root, React.createElement(HashiRemoteDiagnostics, {
      connections: [targetA, targetB],
      activeConnectionId: 'hashi5',
      ui,
    }));
    await waitFor(() => calls.some((call) => call.url.includes('hashi5/diagnostics')));
    await act(async () => buttonWithText('HASHI6').click());
    await act(async () => {});
    await act(async () => releaseA());
    await act(async () => {});
    // Switching only updates the overview: the in-flight result is fenced
    // away and the old run's completion never launches a deep run for the
    // newly selected target.
    assert.equal(
      calls.filter((call) => call.url.includes('hashi6/diagnostics')).length,
      0,
      'a target switch never auto-runs the deep doctor for the new target',
    );
    assert.ok(!document.body.textContent.includes('OLD-TARGET-MARKER'), 'stale target payload was fenced away');
    // The deep run stays an explicit per-target action.
    const deepRun = document.querySelector('[data-ui-action="deep-diagnostics"]');
    await act(async () => deepRun.click());
    await waitFor(() => calls.some((call) => call.url.includes('hashi6/diagnostics')));
    await act(async () => releaseB());
    await act(async () => {});
    await waitFor(() => document.body.textContent.includes('NEW-TARGET-MARKER'));
    assert.ok(!document.body.textContent.includes('OLD-TARGET-MARKER'), 'stale target payload was fenced away');
    const switchCalls = calls.filter((call) => !call.url.includes('/diagnostics') && !call.url.includes('/discovery/recheck'));
    assert.equal(switchCalls.length, 0, 'selecting a diagnostic target never switches the Backend');
    assert.equal(remoteDiagnosticsTargetKey(targetB), 'hashi6|http://127.0.0.1:8766', 'target key covers id and URL');
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('a deep run that measured only the route keeps the known Core lifecycle', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  globalThis.fetch = async (url) => {
    if (String(url).includes('/diagnostics')) {
      // The probe payload carries route evidence only: no hashi_status.
      return { ok: true, json: async () => verifiedReport() };
    }
    return { ok: true, json: async () => ({}) };
  };
  try {
    const stoppedCore = connection({
      discovery_status: {
        instance_online: false,
        remote_authenticated: false,
        gateway_status: 'offline',
        hashi_status: 'inactive',
        checked_at: new Date().toISOString(),
      },
    });
    await openPanel(root, React.createElement(HashiRemoteDiagnostics, {
      connections: [stoppedCore],
      activeConnectionId: '',
      ui,
    }));
    await waitFor(() => document.body.textContent.includes(ui.remoteDiagnosticsStateOffline));
    assert.ok(
      !document.body.textContent.includes(ui.remoteDiagnosticsNotProvided),
      'a probe that did not measure the Core must not claim the version lacks it',
    );
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('a binding conflict is never applied and never advertised as repair-ready', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  globalThis.fetch = async (url) => {
    if (String(url).includes('/diagnostics')) {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          local: true,
          diagnostics_available: true,
          repair_requested: false,
          repair_refused: false,
          reason_code: 'instance_binding_mismatch',
          binding: { ok: false, reason_code: 'instance_binding_mismatch', detail: 'The controller governs hashi5.' },
          diagnostics: null,
          probe_status: null,
          repair_applicable: false,
          repair_reason: 'repair_unavailable_conflicting',
          guidance: null,
        }),
      };
    }
    return { ok: true, json: async () => ({}) };
  };
  try {
    await openPanel(root, React.createElement(HashiRemoteDiagnostics, { connections: [connection()], activeConnectionId: '', ui }));
    await waitFor(() => document.body.textContent.includes(ui.remoteDiagnosticsBindingFailed));
    assert.ok(!buttonWithText(ui.remoteDiagnosticsRepair), 'conflicting report must not advertise repair');
    assert.ok(!document.body.textContent.includes(ui.remoteDiagnosticsStateOk), 'conflicting report shows no green rows');
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('an unverified local diagnosis shows the local report and never offers repair', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  globalThis.fetch = async (url) => {
    if (String(url).includes('/diagnostics')) {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          local: true,
          diagnostics_available: true,
          repair_requested: false,
          repair_refused: false,
          unverified_local: true,
          reason_code: 'health_unreachable',
          binding: { ok: false, verdict: 'unverified_local', reason_code: 'health_unreachable' },
          diagnostics: {
            lan_readiness: {
              observed_at: Date.now() / 1000,
              stale: false,
              process: { state: 'degraded', reason_code: 'remote_process_down' },
              listener: { state: 'unknown', reason_code: 'listener_unverified' },
              firewall: { state: 'degraded', reason_code: 'firewall_rule_missing', effective_policy_checked: true },
            },
          },
          probe_status: {
            checked_at: new Date().toISOString(),
            gateway_status: 'offline',
            instance_online: false,
            remote_authenticated: false,
            gateway_authenticated: false,
            workbench_online: null,
            reason_code: 'hashi_connection_unreachable',
          },
          repair_applicable: false,
          repair_reason: 'repair_unavailable_unverified',
          guidance: null,
        }),
      };
    }
    return { ok: true, json: async () => ({}) };
  };
  try {
    await openPanel(root, React.createElement(HashiRemoteDiagnostics, { connections: [connection()], activeConnectionId: '', ui }));
    await waitFor(() => document.body.textContent.includes(ui.remoteDiagnosticsUnverifiedLocal));
    assert.ok(document.body.textContent.includes(ui.remoteDiagnosticsStateDegraded), 'offline local diagnosis still renders the real report');
    assert.ok(!buttonWithText(ui.remoteDiagnosticsRepair), 'unverified identity must never advertise repair');
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('opening the panel shows existing Remote and Core state without running the deep doctor', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return { ok: true, json: async () => verifiedReport() };
  };
  try {
    await openPanelWithoutRun(root, React.createElement(HashiRemoteDiagnostics, {
      connections: [connection({
        discovery_status: {
          instance_online: true,
          remote_authenticated: true,
          gateway_status: 'ready',
          workbench_online: true,
          hashi_status: 'stopped',
          checked_at: '2026-11-29T00:00:00.000Z',
        },
      })],
      activeConnectionId: '',
      ui,
    }));
    assert.equal(calls.filter((url) => url.includes('/diagnostics')).length, 0,
      'opening the panel never runs the 11-second deep doctor');
    assert.ok(document.body.textContent.includes(ui.remoteDiagnosticsScopeCore), 'Core is its own row');
    assert.ok(document.body.textContent.includes(ui.remoteDiagnosticsStateOffline), 'a stopped Core shows as offline');
    assert.ok(document.body.textContent.includes(ui.remoteDiagnosticsLastVerified), 'the last check time is shown');
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('guidance is collapsed by default, template commands are labelled, and remote targets never advertise one-click repair', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  globalThis.fetch = async (url) => {
    if (String(url).includes('/diagnostics')) {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          local: false,
          reason_code: 'remote_target_or_non_windows',
          diagnostics: null,
          probe_status: {
            checked_at: new Date().toISOString(),
            gateway_status: 'ready',
            instance_online: true,
            remote_authenticated: true,
            gateway_authenticated: true,
            workbench_online: true,
            reason_code: 'authenticated_gateway_ready',
          },
          repair_applicable: false,
          repair_reason: 'repair_unavailable_manual_only',
          guidance: {
            diagnose_command: 'powershell.exe -File C:\\path\\to\\HASHI\\bin\\hashi_remote_ctl.ps1 doctor -OutputFormat Json -Port 8767',
            repair_command: 'powershell.exe -File C:\\path\\to\\HASHI\\bin\\hashi_remote_ctl.ps1 doctor -Repair -OutputFormat Json -Port 8767',
            command_is_template: true,
            note: 'Run on the machine that hosts this HASHI instance.',
          },
        }),
      };
    }
    return { ok: true, json: async () => ({}) };
  };
  try {
    await openPanel(root, React.createElement(HashiRemoteDiagnostics, { connections: [connection()], activeConnectionId: '', ui }));
    await waitFor(() => document.body.textContent.includes(ui.remoteDiagnosticsLocalOnly));
    const details = document.querySelector('.hashi-diagnostics-guidance');
    assert.ok(details, 'manual instructions available for a remote target');
    assert.equal(details.open, false, 'PowerShell guidance is collapsed by default');
    assert.ok(document.body.textContent.includes(ui.remoteDiagnosticsCommandTemplateNote), 'placeholder commands are labelled as templates');
    assert.ok(details.textContent.includes('C:\\path\\to\\HASHI'), 'template stays visible inside the collapsed guidance');
    assert.ok(!buttonWithText(ui.remoteDiagnosticsRepair), 'remote targets never advertise one-click repair');
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('with zero saved instances the panel still opens and only offers discovery', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes('/discovery/recheck')) return { ok: true, json: async () => ({ ok: true, probed: true }) };
    return { ok: true, json: async () => ({}) };
  };
  try {
    await openPanel(root, React.createElement(HashiRemoteDiagnostics, { connections: [], activeConnectionId: '', ui }));
    assert.ok(document.body.textContent.includes(ui.remoteDiagnosticsNoConnections), 'empty state explained');
    await act(async () => buttonWithText(ui.remoteDiagnosticsRecheck).click());
    await act(async () => {});
    await waitFor(() => calls.some((url) => url.includes('/discovery/recheck')));
    assert.equal(calls.filter((url) => url.includes('/diagnostics')).length, 0, 'no target means no diagnostics fetch');
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('a connection-changed response surfaces the discard notice', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  globalThis.fetch = async (url) => {
    if (String(url).includes('/diagnostics')) {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          local: true,
          diagnostics_available: true,
          connection_changed: true,
          reason_code: 'connection_changed',
          diagnostics: null,
          probe_status: null,
          repair_applicable: false,
          repair_reason: 'repair_unavailable_conflicting',
          guidance: null,
        }),
      };
    }
    return { ok: true, json: async () => ({}) };
  };
  try {
    await openPanel(root, React.createElement(HashiRemoteDiagnostics, { connections: [connection()], activeConnectionId: '', ui }));
    await waitFor(() => document.body.textContent.includes(ui.remoteDiagnosticsConnectionChanged));
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('guidance copy buttons write the real commands and open/recheck never auto-repair', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  const bodies = [];
  const clipboard = [];
  const previousNavigator = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', {
    value: { clipboard: { writeText: async (text) => clipboard.push(text) } },
    configurable: true,
    writable: true,
  });
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).includes('/diagnostics')) {
      bodies.push(options.body ? String(options.body) : '');
      return {
        ok: true,
        json: async () => verifiedReport({
          guidance: {
            diagnose_command: 'powershell.exe -File hashi_remote_ctl.ps1 doctor -OutputFormat Json -Port 8766',
            repair_command: 'powershell.exe -File hashi_remote_ctl.ps1 doctor -Repair -OutputFormat Json -Port 8766',
            command_is_template: false,
            note: 'Run on the machine that hosts this HASHI instance.',
          },
        }),
      };
    }
    return { ok: true, json: async () => ({}) };
  };
  try {
    await openPanel(root, React.createElement(HashiRemoteDiagnostics, { connections: [connection()], activeConnectionId: '', ui }));
    await waitFor(() => document.body.textContent.includes(ui.remoteDiagnosticsManualTitle));
    await act(async () => buttonWithText(ui.remoteDiagnosticsCopyCommand).click());
    await act(async () => buttonWithText(ui.remoteDiagnosticsCopyRepairCommand).click());
    await act(async () => {});
    assert.equal(clipboard.length, 2, 'both commands copied');
    assert.ok(clipboard[0].includes('doctor -OutputFormat Json'), 'diagnose command copied verbatim');
    assert.ok(clipboard[1].includes('-Repair'), 'repair command copied verbatim');
    for (const body of bodies) {
      assert.ok(!body.includes('"repair":true'), 'no automatic repair may be requested on open or recheck');
    }
  } finally {
    Object.defineProperty(globalThis, 'navigator', {
      value: previousNavigator,
      configurable: true,
      writable: true,
    });
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('target key distinguishes URLs and ports under the same connection id', () => {
  const base = remoteDiagnosticsTargetKey({ id: 'hashi3', remote_url: 'http://127.0.0.1:8767' });
  assert.equal(remoteDiagnosticsTargetKey({ id: 'hashi3', remote_url: 'http://127.0.0.1:8767/' }), base);
  assert.equal(remoteDiagnosticsTargetKey({ id: 'HASHI3', remote_url: 'http://127.0.0.1:8767' }), base);
  assert.notEqual(remoteDiagnosticsTargetKey({ id: 'hashi3', remote_url: 'http://127.0.0.1:8768' }), base);
  assert.notEqual(remoteDiagnosticsTargetKey({ id: 'hashi3', remote_url: 'http://192.168.1.20:8767' }), base);
  assert.notEqual(remoteDiagnosticsTargetKey({ id: 'hashi5', remote_url: 'http://127.0.0.1:8767' }), base);
});

test('stale observations are flagged so yesterday is never live proof', () => {
  const view = remoteDiagnosticsView({
    id: 'hashi6',
    enabled: true,
    discovery_status: {
      gateway_status: 'ready',
      workbench_online: true,
      instance_online: true,
      remote_authenticated: true,
      reason_code: 'authenticated_gateway_ready',
      checked_at: '2026-11-19T10:00:00.000Z',
      lan_readiness: { stale: true, state: 'ok', observed_at: Date.now() / 1000 - 100 },
    },
  }, null, ui);
  assert.equal(view.lan_stale, true);
});

test('an observation just below the threshold is still fresh', () => {
  const now = Date.now();
  const view = remoteDiagnosticsView({ id: 'hashi3', enabled: true }, {
    lan_readiness: { observed_at: now / 1000 - 100, stale: false, state: 'ok' },
  }, ui, now);
  assert.equal(view.lan_state, 'ok');
  assert.equal(view.lan_stale, false);
});

test('unverified rows render neutrally and raw facts stay visible', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  globalThis.fetch = async (url) => {
    if (String(url).includes('/diagnostics')) {
      return {
        ok: true,
        json: async () => verifiedReport({
          diagnostics: {
            lan_readiness: {
              observed_at: Date.now() / 1000 + 999999,
              stale: false,
              process: { state: 'ok' },
              listener: { state: 'ok', port: 8766 },
              firewall: { state: 'ok' },
            },
          },
        }),
      };
    }
    return { ok: true, json: async () => ({}) };
  };
  try {
    await openPanel(root, React.createElement(HashiRemoteDiagnostics, { connections: [connection()], activeConnectionId: '', ui }));
    await waitFor(() => document.body.textContent.includes(ui.remoteDiagnosticsStateUnknown));
    assert.ok(document.body.textContent.includes(ui.remoteDiagnosticsStateUnknown), 'rows render neutrally');
    assert.ok(document.body.textContent.includes('Last known: OK'), 'raw facts preserved for inspection');
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

// The state column already carries the verdict, so repeating it in the detail
// printed "OK OK" - and "正常 正常" in Chinese - under every healthy row.
test('a healthy row states its verdict once instead of repeating it in the detail', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  globalThis.fetch = async (url) => (String(url).includes('/diagnostics')
    ? { ok: true, json: async () => verifiedReport() }
    : { ok: true, json: async () => ({}) });
  try {
    await openPanel(root, React.createElement(HashiRemoteDiagnostics, {
      connections: [connection()], activeConnectionId: '', ui,
    }));
    await waitFor(() => document.querySelector('.hashi-diagnostics-row'));
    const rows = Array.from(document.querySelectorAll('.hashi-diagnostics-row'));
    assert.ok(rows.length >= 3, 'the healthy report renders its scope rows');
    for (const row of rows) {
      const state = (row.querySelector('.hashi-diagnostics-row-state')?.textContent || '').trim();
      const detail = (row.querySelector('.hashi-diagnostics-row-detail')?.textContent || '').trim();
      assert.notEqual(detail, state, `${row.querySelector('.hashi-diagnostics-row-label')?.textContent || 'row'}: the detail repeats the state "${state}"`);
    }
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('a timed-out instance folds away and can be ignored and restored with one click', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  const patches = [];
  let list = [
    connection(),
    connection({
      id: 'hashi1',
      display_name: 'HASHI1',
      remote_url: 'http://127.0.0.1:8768',
      discovery_status: { gateway_status: 'timeout', reason_code: 'connection_timeout', instance_online: false },
    }),
    connection({ id: 'hashi2', display_name: 'HASHI2', remote_url: 'http://127.0.0.1:8769' }),
  ];
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (options.method === 'PATCH') {
      const body = JSON.parse(String(options.body || '{}'));
      const id = decodeURIComponent(path.split('/').pop());
      patches.push({ id, body });
      list = list.map((item) => (item.id === id ? { ...item, ...body } : item));
      return {
        ok: true,
        json: async () => ({ ok: true, connection: list.find((item) => item.id === id), connections: list }),
      };
    }
    return { ok: true, json: async () => verifiedReport() };
  };
  try {
    await openPanel(root, React.createElement(HashiRemoteDiagnostics, {
      connections: list,
      activeConnectionId: 'hashi2',
      ui,
    }));
    await waitFor(() => buttonWithText(ui.remoteDiagnosticsRecheck));

    const rowFor = (name) => Array.from(document.querySelectorAll('.hashi-diagnostics-target-row'))
      .find((row) => row.querySelector('.hashi-diagnostics-target-name')?.textContent === name);
    const liveNames = () => Array.from(document.querySelectorAll('.hashi-diagnostics-targets > .hashi-diagnostics-target-row'))
      .map((row) => row.querySelector('.hashi-diagnostics-target-name').textContent);

    // A timed-out saved instance is folded without any click: it never competes
    // with the live list or keeps promising a retry.
    assert.deepEqual(liveNames(), ['HASHI6', 'HASHI2']);
    const folded = document.querySelector('details.hashi-diagnostics-offline');
    assert.ok(folded, 'the folded section exists');
    assert.equal(folded.querySelector('[data-target="hashi1"]')?.textContent.includes('HASHI1'), true);

    // The backend this Workbench is running on never offers the action.
    assert.equal(rowFor('HASHI2').querySelector('[data-ui-action]'), null);

    const ignore = rowFor('HASHI1').querySelector('[data-ui-action="ignore-instance"]');
    assert.ok(ignore, 'a non-active instance offers "ignore"');
    await act(async () => ignore.click());
    await waitFor(() => patches.length === 1);
    assert.deepEqual(patches[0], { id: 'hashi1', body: { enabled: false } });
    await waitFor(() => rowFor('HASHI1')?.querySelector('[data-ui-action="resume-instance"]'));
    assert.equal(
      rowFor('HASHI1').querySelector('.hashi-diagnostics-target-status').textContent,
      ui.backendConnectionDisabled,
    );
    assert.ok(document.body.textContent.includes(ui.remoteDiagnosticsIgnored));

    const resume = rowFor('HASHI1').querySelector('[data-ui-action="resume-instance"]');
    await act(async () => resume.click());
    await waitFor(() => patches.length === 2);
    assert.deepEqual(patches[1], { id: 'hashi1', body: { enabled: true } });
    await waitFor(() => rowFor('HASHI1')?.querySelector('[data-ui-action="ignore-instance"]'));
    assert.ok(document.body.textContent.includes(ui.remoteDiagnosticsResumed));
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('ignoring the instance whose detail is open drops its fault instead of reporting it', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  const patches = [];
  let list = [
    connection({ id: 'hashi6', display_name: 'HASHI6' }),
    connection({
      id: 'hashi1',
      display_name: 'HASHI1',
      remote_url: 'http://127.0.0.1:8768',
      discovery_status: { gateway_status: 'timeout', reason_code: 'connection_timeout', instance_online: false },
    }),
    connection({ id: 'hashi2', display_name: 'HASHI2', remote_url: 'http://127.0.0.1:8769' }),
  ];
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (options.method === 'PATCH') {
      const body = JSON.parse(String(options.body || '{}'));
      const id = decodeURIComponent(target.split('/').pop());
      patches.push({ id, body });
      list = list.map((item) => (item.id === id ? { ...item, ...body } : item));
      return {
        ok: true,
        json: async () => ({ ok: true, connection: list.find((item) => item.id === id), connections: list }),
      };
    }
    return { ok: true, json: async () => verifiedReport() };
  };
  try {
    await openPanel(root, React.createElement(HashiRemoteDiagnostics, {
      connections: list,
      activeConnectionId: 'hashi2',
      ui,
    }));
    await waitFor(() => buttonWithText(ui.remoteDiagnosticsRecheck));

    const panel = () => document.querySelector('.hashi-diagnostics-panel');
    const rows = () => Array.from(document.querySelectorAll('.hashi-diagnostics-rows li'));
    const rowFor = (name) => Array.from(document.querySelectorAll('.hashi-diagnostics-target-row'))
      .find((row) => row.querySelector('.hashi-diagnostics-target-name')?.textContent === name);

    // Selecting the dead instance reports its timeout, which is exactly what
    // makes the user ignore it.
    await act(async () => rowFor('HASHI1').querySelector('.hashi-diagnostics-target').click());
    await act(async () => {});
    assert.equal(panel().classList.contains('is-red'), true, 'a monitored timeout is reported in red');
    assert.ok(rows().length > 0, 'the monitored timeout lists its scope rows');

    // Ignoring a different instance must not blank the detail being shown.
    await act(async () => rowFor('HASHI6').querySelector('[data-ui-action="ignore-instance"]').click());
    await waitFor(() => patches.length === 1);
    await act(async () => {});
    assert.equal(panel().classList.contains('is-red'), true, 'another instance folding away keeps the shown detail');
    assert.ok(rows().length > 0);

    // Ignoring the instance on screen stops reporting its fault: the panel
    // shows the neutral ignored state and the folded row keeps the way back.
    await act(async () => rowFor('HASHI1').querySelector('[data-ui-action="ignore-instance"]').click());
    await waitFor(() => patches.length === 2);
    await waitFor(() => rowFor('HASHI1')?.querySelector('[data-ui-action="resume-instance"]'));
    assert.deepEqual(patches[1], { id: 'hashi1', body: { enabled: false } });
    assert.equal(panel().classList.contains('is-red'), false, 'an ignored instance no longer reports red');
    assert.equal(panel().classList.contains('is-unknown'), true, 'the ignored state is neutral');
    assert.deepEqual(rows(), [], 'no stale timeout rows survive the ignore');
    assert.equal(document.querySelector('[data-ui-action="deep-diagnostics"]'), null, 'an ignored instance is not re-probed');
    assert.ok(document.body.textContent.includes(ui.remoteDiagnosticsIgnoredDetail));
    assert.ok(document.body.textContent.includes(ui.remoteDiagnosticsIgnored));
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('a diagnostic answer that lands after the ignore never re-reports the fault', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  const patches = [];
  const held = [];
  let list = [
    connection({ id: 'hashi6', display_name: 'HASHI6' }),
    connection({
      id: 'hashi1',
      display_name: 'HASHI1',
      remote_url: 'http://127.0.0.1:8768',
      discovery_status: { gateway_status: 'timeout', reason_code: 'connection_timeout', instance_online: false },
    }),
    connection({ id: 'hashi2', display_name: 'HASHI2', remote_url: 'http://127.0.0.1:8769' }),
  ];
  globalThis.fetch = (url, options = {}) => {
    const target = String(url);
    if (options.method === 'PATCH') {
      const body = JSON.parse(String(options.body || '{}'));
      const id = decodeURIComponent(target.split('/').pop());
      patches.push({ id, body });
      list = list.map((item) => (item.id === id ? { ...item, ...body } : item));
      return Promise.resolve({
        ok: true,
        json: async () => ({ ok: true, connection: list.find((item) => item.id === id), connections: list }),
      });
    }
    if (target.includes('/diagnostics')) {
      // The deep run is still on the wire while the user ignores its target.
      return new Promise((resolve) => {
        held.push(() => resolve({
          ok: false,
          status: 503,
          json: async () => ({ ok: false, reason_code: 'connection_timeout' }),
        }));
      });
    }
    return Promise.resolve({ ok: true, json: async () => verifiedReport() });
  };
  try {
    await openPanelWithoutRun(root, React.createElement(HashiRemoteDiagnostics, {
      connections: list,
      activeConnectionId: 'hashi2',
      ui,
    }));
    await waitFor(() => buttonWithText(ui.remoteDiagnosticsRecheck));

    const panel = () => document.querySelector('.hashi-diagnostics-panel');
    const rows = () => Array.from(document.querySelectorAll('.hashi-diagnostics-rows li'));
    const notes = () => Array.from(document.querySelectorAll('.hashi-diagnostics-note'));
    const noteText = () => notes().map((note) => note.textContent).join(' | ');
    const rowFor = (name) => Array.from(document.querySelectorAll('.hashi-diagnostics-target-row'))
      .find((row) => row.querySelector('.hashi-diagnostics-target-name')?.textContent === name);

    // The reviewer's order: pick the timed-out instance, start its deep run and
    // ignore the target while its answer is still on the wire.
    await act(async () => rowFor('HASHI1').querySelector('.hashi-diagnostics-target').click());
    await act(async () => {});
    await act(async () => document.querySelector('[data-ui-action="deep-diagnostics"]').click());
    await act(async () => {});
    assert.equal(held.length, 1, 'the deep run reached the wire');
    assert.ok(noteText().includes(ui.remoteDiagnosticsRun), 'the pending run is announced');

    await act(async () => rowFor('HASHI1').querySelector('[data-ui-action="ignore-instance"]').click());
    await waitFor(() => patches.length === 1);
    await waitFor(() => rowFor('HASHI1')?.querySelector('[data-ui-action="resume-instance"]'));
    assert.deepEqual(patches[0], { id: 'hashi1', body: { enabled: false } });
    assert.equal(panel().classList.contains('is-red'), false, 'the ignored instance stops reporting');
    assert.ok(noteText().includes(ui.remoteDiagnosticsIgnored), 'the ignore is acknowledged');
    // Measured before the answer lands: the ignore must retire the run's busy
    // state right away instead of leaving the run announced for ever.
    const runNoticeCleared = !noteText().includes(ui.remoteDiagnosticsRun);

    // The answer issued before the ignore lands now. It describes an instance
    // that is no longer monitored, so it must be dropped: no timeout alert, no
    // error, and the ignore receipt stays put.
    await act(async () => {
      held[0]();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await act(async () => {});
    assert.equal(panel().classList.contains('is-unknown'), true, 'the ignored detail stays neutral');
    assert.equal(rows().length, 0, 'a late answer never restores the fault rows');
    assert.equal(document.querySelector('.hashi-diagnostics-note.is-error')?.textContent || '', '', 'a late failure is not reported');
    assert.ok(noteText().includes(ui.remoteDiagnosticsIgnored), 'the ignore receipt survives the late answer');
    assert.equal(runNoticeCleared, true, 'ignoring clears the pending-run notice');
    assert.equal(Boolean(document.querySelector('[data-ui-action="deep-diagnostics"]')), false, 'no deep run is offered while ignored');

    // The folded row still offers the one-click way back.
    await act(async () => rowFor('HASHI1').querySelector('[data-ui-action="resume-instance"]').click());
    await waitFor(() => patches.length === 2);
    assert.deepEqual(patches[1], { id: 'hashi1', body: { enabled: true } });
    await waitFor(() => rowFor('HASHI1')?.querySelector('[data-ui-action="ignore-instance"]'));
    assert.ok(noteText().includes(ui.remoteDiagnosticsResumed), 'resuming is acknowledged');
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('ignoring during a lightweight recheck releases the busy state and the recheck is usable again', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  const patches = [];
  const held = [];
  let list = [
    connection({ id: 'hashi6', display_name: 'HASHI6' }),
    connection({
      id: 'hashi1',
      display_name: 'HASHI1',
      remote_url: 'http://127.0.0.1:8768',
      discovery_status: { gateway_status: 'timeout', reason_code: 'connection_timeout', instance_online: false },
    }),
    connection({ id: 'hashi2', display_name: 'HASHI2', remote_url: 'http://127.0.0.1:8769' }),
  ];
  globalThis.fetch = (url, options = {}) => {
    const target = String(url);
    if (options.method === 'PATCH') {
      const body = JSON.parse(String(options.body || '{}'));
      const id = decodeURIComponent(target.split('/').pop());
      patches.push({ id, body });
      list = list.map((item) => (item.id === id ? { ...item, ...body } : item));
      return Promise.resolve({
        ok: true,
        json: async () => ({ ok: true, connection: list.find((item) => item.id === id), connections: list }),
      });
    }
    if (target.includes('/discovery/recheck')) {
      // The lightweight recheck is still on the wire while the user ignores it.
      return new Promise((resolve) => { held.push(resolve); });
    }
    return Promise.resolve({ ok: true, json: async () => verifiedReport() });
  };
  try {
    await openPanelWithoutRun(root, React.createElement(HashiRemoteDiagnostics, {
      connections: list,
      activeConnectionId: 'hashi2',
      ui,
    }));
    await waitFor(() => buttonWithText(ui.remoteDiagnosticsRecheck));

    const panel = () => document.querySelector('.hashi-diagnostics-panel');
    const rowFor = (name) => Array.from(document.querySelectorAll('.hashi-diagnostics-target-row'))
      .find((row) => row.querySelector('.hashi-diagnostics-target-name')?.textContent === name);
    const deepButton = () => document.querySelector('[data-ui-action="deep-diagnostics"]');
    // Only the busy note counts: the label of a button is not a pending run.
    const busyNotice = () => Array.from(document.querySelectorAll('.hashi-diagnostics-panel p[role="status"]'))
      .some((note) => [ui.remoteDiagnosticsRun, ui.remoteDiagnosticsRechecking].includes(note.textContent));

    // The reviewer's order: pick the timed-out instance and start the
    // lightweight recheck, which marks itself in flight as `__recheck__`.
    await act(async () => rowFor('HASHI1').querySelector('.hashi-diagnostics-target').click());
    await act(async () => {});
    await act(async () => buttonWithText(ui.remoteDiagnosticsRecheck).click());
    await act(async () => {});
    assert.equal(held.length, 1, 'the lightweight recheck reached the wire');
    assert.equal(busyNotice(), true, 'the pending recheck is announced');
    assert.equal(deepButton().disabled, true, 'the pending recheck holds the actions');

    await act(async () => rowFor('HASHI1').querySelector('[data-ui-action="ignore-instance"]').click());
    await waitFor(() => patches.length === 1);
    await waitFor(() => rowFor('HASHI1')?.querySelector('[data-ui-action="resume-instance"]'));
    assert.deepEqual(patches[0], { id: 'hashi1', body: { enabled: false } });
    assert.equal(busyNotice(), false, 'the ignore releases the recheck busy state');
    assert.equal(panel().classList.contains('is-unknown'), true, 'the ignored instance stays neutral');

    // The answer lands after the ignore: dropped, and the busy state stays off.
    await act(async () => {
      held[0]({ ok: false, status: 503, json: async () => ({ ok: false, error: 'connection_timeout' }) });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await act(async () => {});
    assert.equal(busyNotice(), false, 'a late recheck answer cannot re-hold the panel');
    assert.equal(document.querySelector('.hashi-diagnostics-note.is-error')?.textContent || '', '');
    assert.equal(panel().classList.contains('is-unknown'), true, 'the late answer never repaints the detail');

    // Resuming brings the footer back with both actions usable.
    await act(async () => rowFor('HASHI1').querySelector('[data-ui-action="resume-instance"]').click());
    await waitFor(() => patches.length === 2);
    await waitFor(() => deepButton());
    await act(async () => {});
    assert.equal(deepButton().disabled, false, 'the deep run is usable after resuming');
    assert.equal(buttonWithText(ui.remoteDiagnosticsRecheck).disabled, false, 'the recheck is usable after resuming');

    // And it really issues a new run instead of coalescing onto the dead one.
    await act(async () => buttonWithText(ui.remoteDiagnosticsRecheck).click());
    await act(async () => {});
    await waitFor(() => held.length === 2);
    assert.equal(busyNotice(), true, 'the second recheck runs');
    await act(async () => {
      held[1]({ ok: true, json: async () => ({ ok: true, probed: true, connections: list }) });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await act(async () => {});
    assert.equal(busyNotice(), false, 'the second recheck releases the actions when it answers');
    assert.equal(deepButton().disabled, false);
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('a late recheck answer never frees the next recheck: ignore/resume works twice in a row', async () => {
  // The reviewer's order: recheck A is on the wire, ignore it, resume, start
  // recheck B, then let A's 503 land. The shared marker must still belong to B,
  // so the second ignore can release the panel and resuming leaves it usable.
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  const patches = [];
  const held = [];
  let list = [
    connection({ id: 'hashi6', display_name: 'HASHI6' }),
    connection({
      id: 'hashi1',
      display_name: 'HASHI1',
      remote_url: 'http://127.0.0.1:8768',
      discovery_status: { gateway_status: 'timeout', reason_code: 'connection_timeout', instance_online: false },
    }),
  ];
  globalThis.fetch = (url, options = {}) => {
    const target = String(url);
    if (options.method === 'PATCH') {
      const body = JSON.parse(String(options.body || '{}'));
      const id = decodeURIComponent(target.split('/').pop());
      patches.push({ id, body });
      list = list.map((item) => (item.id === id ? { ...item, ...body } : item));
      return Promise.resolve({
        ok: true,
        json: async () => ({ ok: true, connection: list.find((item) => item.id === id), connections: list }),
      });
    }
    if (target.includes('/discovery/recheck')) {
      return new Promise((resolve) => { held.push(resolve); });
    }
    return Promise.resolve({ ok: true, json: async () => verifiedReport() });
  };
  try {
    await openPanelWithoutRun(root, React.createElement(HashiRemoteDiagnostics, {
      connections: list,
      activeConnectionId: 'hashi6',
      ui,
    }));
    await waitFor(() => buttonWithText(ui.remoteDiagnosticsRecheck));

    const panel = () => document.querySelector('.hashi-diagnostics-panel');
    const rowFor = (name) => Array.from(document.querySelectorAll('.hashi-diagnostics-target-row'))
      .find((row) => row.querySelector('.hashi-diagnostics-target-name')?.textContent === name);
    const deepButton = () => document.querySelector('[data-ui-action="deep-diagnostics"]');
    const busyNotice = () => Array.from(document.querySelectorAll('.hashi-diagnostics-panel p[role="status"]'))
      .some((note) => [ui.remoteDiagnosticsRun, ui.remoteDiagnosticsRechecking].includes(note.textContent));
    const settle = async () => {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
      await act(async () => {});
    };

    await act(async () => rowFor('HASHI1').querySelector('.hashi-diagnostics-target').click());
    await act(async () => {});

    // Check A starts and stays on the wire.
    await act(async () => buttonWithText(ui.remoteDiagnosticsRecheck).click());
    await act(async () => {});
    assert.equal(held.length, 1, 'the first recheck reached the wire');
    assert.equal(busyNotice(), true, 'the first recheck is announced');

    await act(async () => rowFor('HASHI1').querySelector('[data-ui-action="ignore-instance"]').click());
    await waitFor(() => patches.length === 1);
    await waitFor(() => rowFor('HASHI1')?.querySelector('[data-ui-action="resume-instance"]'));
    assert.equal(busyNotice(), false, 'ignoring the first recheck releases the panel');

    await act(async () => rowFor('HASHI1').querySelector('[data-ui-action="resume-instance"]').click());
    await waitFor(() => patches.length === 2);
    await waitFor(() => deepButton());
    await act(async () => {});
    assert.equal(deepButton().disabled, false, 'the actions are usable again after resuming');

    // Check B starts while A is still unanswered.
    await act(async () => buttonWithText(ui.remoteDiagnosticsRecheck).click());
    await act(async () => {});
    assert.equal(held.length, 2, 'the second recheck reached the wire');
    assert.equal(busyNotice(), true, 'the second recheck holds the actions');

    // A's late 503 must not free B's marker.
    await act(async () => {
      held[0]({ ok: false, status: 503, json: async () => ({ ok: false, error: 'connection_timeout' }) });
    });
    await settle();
    assert.equal(busyNotice(), true, 'the retired recheck never releases the run that replaced it');

    // The second ignore must still be able to release the panel.
    await act(async () => rowFor('HASHI1').querySelector('[data-ui-action="ignore-instance"]').click());
    await waitFor(() => patches.length === 3);
    await waitFor(() => rowFor('HASHI1')?.querySelector('[data-ui-action="resume-instance"]'));
    assert.equal(busyNotice(), false, 'the second ignore releases the recheck it retired');

    // B's own answer is dropped too and leaves the panel alone.
    await act(async () => {
      held[1]({ ok: false, status: 503, json: async () => ({ ok: false, error: 'connection_timeout' }) });
    });
    await settle();
    assert.equal(busyNotice(), false, 'the late second answer cannot re-hold the panel');
    assert.equal(panel().classList.contains('is-unknown'), true, 'the ignored instance stays neutral');
    assert.equal(document.querySelector('.hashi-diagnostics-note.is-error')?.textContent || '', '');

    await act(async () => rowFor('HASHI1').querySelector('[data-ui-action="resume-instance"]').click());
    await waitFor(() => patches.length === 4);
    await waitFor(() => deepButton());
    await act(async () => {});
    assert.equal(deepButton().disabled, false, 'the deep run is usable after the second resume');
    assert.equal(buttonWithText(ui.remoteDiagnosticsRecheck).disabled, false, 'the recheck is usable after the second resume');

    // And a fresh run really goes out instead of coalescing onto a dead marker.
    await act(async () => buttonWithText(ui.remoteDiagnosticsRecheck).click());
    await act(async () => {});
    await waitFor(() => held.length === 3);
    assert.equal(busyNotice(), true, 'a third recheck runs');
    await act(async () => {
      held[2]({ ok: true, json: async () => ({ ok: true, probed: true, connections: list }) });
    });
    await settle();
    assert.equal(busyNotice(), false, 'the third recheck releases the actions when it answers');
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('an ignored instance leaves the switcher while the active one stays listed', () => {
  const rows = [
    { id: 'live', display_name: 'LIVE', enabled: true },
    { id: 'gone', display_name: 'GONE', enabled: false },
    { id: 'unset', display_name: 'UNSET' },
  ];
  assert.deepEqual(
    backendConnectionSelectable(rows, 'live').map((row) => row.id),
    ['live', 'unset'],
    'the ignored instance is not offered as a pickable target',
  );
  assert.deepEqual(
    backendConnectionSelectable(rows, 'gone').map((row) => row.id),
    ['live', 'gone', 'unset'],
    'the active connection stays so the select can show its own value',
  );
  assert.deepEqual(backendConnectionSelectable(undefined, 'live'), [], 'no connections means no options');
});

test('the header feeds the switcher through the ignore-aware selector', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./WorkbenchHeader.jsx', import.meta.url), 'utf8');
  assert.match(
    source,
    /backendConnectionSelectable\(hashi\?\.connections, hashi\?\.active_connection\)/,
    'the switcher must not be handed the raw connection list any more',
  );
  // The panel must keep the raw list: an ignored instance is saved with
  // `enabled: false`, so handing it the filtered options would empty the folded
  // group and remove the only one-click way back. Both halves are pinned here
  // because they are two different props built from the same source.
  assert.match(
    source,
    /const diagnostics=<HashiRemoteDiagnostics[\s\S]{0,120}?connections=\{hashi\?\.connections\}/,
    'the diagnostics panel must keep receiving every saved connection',
  );
  assert.doesNotMatch(
    source,
    /connections=\{backendConnections\}/,
    'the filtered options must not be handed to the diagnostics panel',
  );
  const sample = [
    { id: 'live', display_name: 'LIVE', enabled: true },
    { id: 'gone', display_name: 'GONE', enabled: false },
  ];
  const folded = sample.filter((row) => backendConnectionNotMonitored(row)).map((row) => row.id);
  assert.deepEqual(folded, ['gone'], 'the ignored instance is exactly what the folded group lists');
  assert.equal(
    backendConnectionSelectable(sample, 'live').some((row) => row.id === 'gone'),
    false,
    'and it is exactly what the switcher filter drops, so the two props cannot share one list',
  );
});

test('an ignored instance gets its own section instead of the not-connected group', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      probe_status: 'ready',
      repair_applicable: false,
      repair_reason: 'nothing_to_repair',
      message_key: '',
    }),
  });
  try {
    const offline = connection({
      id: 'hashi3',
      display_name: 'HASHI3',
      enabled: true,
      discovery_status: {
        gateway_status: 'offline',
        reason_code: 'hashi_connection_unreachable',
      },
    });
    const ignored = connection({ id: 'hashi5', display_name: 'HASHI5', enabled: false });
    await act(async () => {
      root.render(React.createElement(HashiRemoteDiagnostics, {
        connections: [offline, ignored, connection({ id: 'hashi6', display_name: 'HASHI6' })],
        activeConnectionId: 'hashi6',
        ui,
      }));
    });
    await act(async () => buttonWithText(ui.remoteDiagnosticsOpen).click());
    await act(async () => {});

    const groups = [...document.querySelectorAll('.hashi-diagnostics-targets details')];
    assert.equal(groups.length, 2, 'not-connected and ignored are separate sections');
    const [offlineGroup, ignoredGroup] = groups;
    assert.match(
      offlineGroup.querySelector('summary').textContent,
      /Saved · Not connected \(1\)/,
      'the merely-unreachable instance keeps the saved · not connected section',
    );
    assert.match(
      ignoredGroup.querySelector('summary').textContent,
      /Ignored instances \(1\)/,
      'the ignored instance is counted in its own section',
    );
    assert.ok(offlineGroup.textContent.includes('HASHI3'), 'offline row stays under not-connected');
    assert.ok(!offlineGroup.textContent.includes('HASHI5'), 'ignored row is not filed as merely not connected');
    assert.ok(ignoredGroup.textContent.includes('HASHI5'), 'ignored row lives in the ignore section');
    assert.equal(groups[groups.length - 1], ignoredGroup, 'the ignore section sits at the bottom of the panel');
    assert.ok(
      document.body.textContent.includes('HASHI6'),
      'the live instance still renders in the main list',
    );
  } finally {
    await act(async () => root.unmount());
    environment.restore();
    delete globalThis.fetch;
  }
});

test('an ignored instance is called ignored, never disabled, in every language', () => {
  const languages = Object.entries(WORKBENCH_UI_TEXT)
    .filter(([, text]) => Boolean(text?.remoteDiagnosticsIgnore));
  assert.ok(languages.length >= 4, 'the four shipped languages are checked');
  for (const [language, text] of languages) {
    assert.doesNotMatch(text.backendConnectionDisabled, /disabled|\u7981\u7528|\u505c\u7528|\u7121\u52b9/iu,
      `${language} must not call an ignored instance disabled`);
    assert.match(text.backendConnectionDisabled, /ignored|\u7121\u8996|\u5ffd\u7565/iu,
      `${language} says the instance is ignored`);
    assert.ok(text.remoteDiagnosticsRemove, `${language} names the remove action`);
    assert.ok(text.remoteDiagnosticsRemoved, `${language} confirms a removal`);
    assert.notEqual(text.remoteDiagnosticsRemove, text.remoteDiagnosticsIgnore,
      `${language} keeps removing and ignoring apart`);
  }
});
