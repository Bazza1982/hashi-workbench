import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import {
  backendConnectionOptionDisabled,
  backendConnectionDisplayName,
  backendConnectionSavedOffline,
  backendConnectionNotMonitored,
  backendConnectionSelectorDisabled,
  backendConnectionStatusText,
  mergeProbeStatus,
  remoteDiagnosticsView,
} from './hashiConnectionPresentation.js';
import { loadJsxModule } from '../../../tests/helpers/jsx_loader.mjs';

const { default: HashiConnectionTransition } = await loadJsxModule({
  fromUrl: import.meta.url,
  contents: "export { default } from './HashiConnectionTransition.jsx';",
});

const ui = {
  connectionSwitchTitle: 'Switching to {target}',
  connectionSwitchConnecting: 'Connecting',
  connectionSwitchLoading: 'Loading',
  connectionSwitchPreparing: 'Preparing',
  connectionSwitchSlow: 'Slow',
  connectionSwitchFailed: 'Could not switch to {target}',
  connectionSwitchFailedDetail: 'Return to {previous}',
  connectionSwitchRecoveryFailed: 'Recovery failed for {previous}',
  connectionSwitchRetry: 'Retry',
  connectionSwitchReturn: 'Return to {previous}',
  backendGatewayUnavailable: 'Gateway unavailable',
  backendGatewayReady: 'Instance online · Workbench ready',
  backendWorkbenchOffline: 'Remote online · HASHI offline',
  backendGatewayTimeoutOnline: 'Instance online · Workbench connection timed out; retrying',
  backendGatewayTimeout: 'Connection timed out; retrying',
  backendGatewayRetrying: 'Connection not verified; retry scheduled',
  backendGatewayUnavailableOnline: 'Instance online · Workbench gateway unavailable',
  backendGatewayAuthenticationFailed: 'Instance online · gateway authentication failed',
  backendIdentityMismatch: 'Instance identity did not match',
  backendConnectionRetrying: 'Connection failed; retrying',
  backendGatewayConnectionFailedOnline: 'Instance online · Workbench connection failed; retrying',
  backendConnectionDisabled: 'Disabled by setting',
  backendGatewayError: 'Instance online · gateway returned an error',
};

test('connection presentation separates instance reachability from Workbench gateway readiness', () => {
  const timedOut = {
    enabled: true,
    discovery_status: { instance_online: true, gateway_authenticated: false, gateway_status: 'timeout' },
  };
  assert.equal(backendConnectionOptionDisabled(timedOut), false);
  assert.equal(backendConnectionStatusText(timedOut, ui), ui.backendGatewayTimeoutOnline);
  const slowWorkbench = {
    enabled: true,
    discovery_status: {
      instance_online: true,
      gateway_authenticated: true,
      gateway_status: 'ready',
      workbench_online: null,
      reason_code: 'authenticated_gateway_ready_workbench_slow',
    },
  };
  assert.equal(backendConnectionOptionDisabled(slowWorkbench), false);
  assert.equal(backendConnectionStatusText(slowWorkbench, ui), ui.backendGatewayTimeoutOnline);
  assert.equal(backendConnectionStatusText({
    enabled: true,
    discovery_status: { instance_online: true, gateway_authenticated: true, gateway_status: 'ready' },
  }, ui), '');
  const offlineWorkbench = {
    enabled: true,
    discovery_status: {
      instance_online: true,
      gateway_authenticated: true,
      gateway_status: 'ready',
      workbench_online: false,
    },
  };
  assert.equal(backendConnectionOptionDisabled(offlineWorkbench), false);
  assert.equal(backendConnectionStatusText(offlineWorkbench, ui), ui.backendWorkbenchOffline);
  assert.equal(backendConnectionDisplayName({ id: 'hashi3', display_name: 'HASHI3 Test' }), 'HASHI3 Test');
  assert.equal(backendConnectionDisplayName({ id: 'hub_ff26835b', display_name: 'Barry Li的虚拟机' }), 'Barry Li的虚拟机');
  assert.equal(backendConnectionDisplayName({ id: 'intel', display_name: '' }), 'INTEL');
  assert.equal(backendConnectionDisplayName({ id: 'hashi4' }), 'HASHI4');
  assert.equal(backendConnectionStatusText({
    enabled: true,
    discovery_status: { instance_online: true, gateway_authenticated: false, gateway_status: 'network_error' },
  }, ui), ui.backendGatewayConnectionFailedOnline);
  assert.equal(backendConnectionStatusText({
    enabled: false,
    discovery_status: { instance_online: true, gateway_status: 'unavailable' },
  }, ui), ui.backendGatewayUnavailableOnline);
  assert.equal(backendConnectionOptionDisabled({ enabled: false }), true);
  assert.equal(backendConnectionStatusText({
    enabled: false,
    discovery_status: { instance_online: true, gateway_authenticated: true, gateway_status: 'ready' },
  }, ui), ui.backendConnectionDisabled);
});

test('a saved connection that never answered is labelled, not shown as retrying', () => {
  const savedOffline = {
    enabled: true,
    discovery_status: { instance_online: false, gateway_status: 'offline', hashi_status: 'stopped' },
  };
  assert.equal(backendConnectionSavedOffline(savedOffline), true);
  assert.equal(
    backendConnectionStatusText(savedOffline, { ...ui, backendConnectionSavedOffline: 'Saved · Not connected' }),
    'Saved · Not connected',
  );
  // Automatic discovery keeps a failed route in cooldown as `retrying`; that
  // is the same "saved but not connected" fact and belongs in the same group.
  const cooldown = {
    enabled: true,
    discovery_status: {
      instance_online: null,
      gateway_status: 'retrying',
      reason_code: 'retry_cooldown_active',
    },
  };
  assert.equal(backendConnectionSavedOffline(cooldown), true);
  assert.equal(
    backendConnectionStatusText(cooldown, { ...ui, backendConnectionSavedOffline: 'Saved · Not connected' }),
    'Saved · Not connected',
  );
  // A live connection is never grouped away.
  assert.equal(backendConnectionSavedOffline({
    enabled: true,
    discovery_status: { instance_online: true, gateway_status: 'ready' },
  }), false);
  // Authentication and identity failures keep their specific copy and are not
  // folded into the generic saved-offline label.
  assert.equal(backendConnectionSavedOffline({
    enabled: true,
    discovery_status: { instance_online: true, gateway_status: 'authentication_failed' },
  }), false);
  assert.equal(
    backendConnectionStatusText({
      enabled: true,
      discovery_status: { instance_online: true, gateway_status: 'authentication_failed' },
    }, ui),
    ui.backendGatewayAuthenticationFailed,
  );
  // Disabled connections keep their explicit disabled copy.
  assert.equal(backendConnectionSavedOffline({ enabled: false }), false);
});

test('gateway and Core are separate rows that never contradict themselves', () => {
  const statusUi = {
    remoteDiagnosticsStateOk: 'OK',
    remoteDiagnosticsStateDegraded: 'Attention needed',
    remoteDiagnosticsStateUnknown: 'Unknown',
    remoteDiagnosticsStateOffline: 'Offline',
    remoteDiagnosticsScopeGateway: 'Workbench gateway',
    remoteDiagnosticsScopeCore: 'HASHI Core',
    remoteDiagnosticsScopeRoute: 'Directed route',
    remoteDiagnosticsNotProvided: 'Not provided',
  };
  const connection = {
    id: 'HASHI8',
    enabled: true,
    discovery_status: {
      instance_online: true,
      remote_authenticated: true,
      gateway_status: 'ready',
      workbench_online: false,
      hashi_status: 'stopped',
      checked_at: '2026-11-29T00:00:00.000Z',
    },
  };
  const view = remoteDiagnosticsView(connection, null, statusUi, Date.parse('2026-11-29T00:00:02.000Z'));
  const gateway = view.rows.find((row) => row.key === 'gateway');
  // The gateway authenticated. A stopped Core is reported on the Core row and
  // must never turn the gateway row into "attention needed": its state and its
  // sentence come from the gateway's own fact.
  assert.equal(gateway.state, 'ok');
  assert.equal(gateway.detail, 'OK');
  const core = view.rows.find((row) => row.key === 'core');
  assert.equal(core.state, 'offline');
  assert.equal(core.detail, 'Offline');
  assert.equal(view.severity, 'amber', 'a stopped Core keeps the panel off all-green');
  assert.equal(view.last_verified, '2026-11-29T00:00:00.000Z');

  // The discovery contract's real running value is `active`
  // (hashi_remote_discovery.js normalizeHashiStatus); it must project to OK
  // instead of "Unknown".
  const running = remoteDiagnosticsView({
    id: 'HASHI8',
    enabled: true,
    discovery_status: {
      instance_online: true,
      remote_authenticated: true,
      gateway_status: 'ready',
      workbench_online: true,
      hashi_status: 'active',
      checked_at: '2026-11-29T00:00:00.000Z',
    },
  }, null, statusUi, Date.parse('2026-11-29T00:00:02.000Z'));
  const runningCore = running.rows.find((row) => row.key === 'core');
  assert.equal(runningCore.state, 'ok');
  assert.equal(runningCore.detail, 'OK');
  assert.equal(running.severity, 'green');
});

test('a deep probe merge keeps a Core lifecycle the probe did not measure', () => {
  const saved = {
    instance_online: false,
    gateway_status: 'offline',
    hashi_status: 'inactive',
    workbench_online: false,
  };
  const probe = {
    instance_online: true,
    remote_authenticated: true,
    gateway_status: 'ready',
    workbench_online: null,
  };
  const merged = mergeProbeStatus(saved, probe);
  assert.equal(merged.gateway_status, 'ready', 'measured route evidence wins');
  assert.equal(merged.instance_online, true);
  assert.equal(merged.hashi_status, 'inactive', 'unmeasured Core state is preserved');
  assert.equal(merged.workbench_online, false);
  // When the probe did measure the Core, it wins.
  const measured = mergeProbeStatus(saved, { ...probe, hashi_status: 'active', workbench_online: true });
  assert.equal(measured.hashi_status, 'active');
  assert.equal(measured.workbench_online, true);
  // No probe leaves the saved status untouched.
  assert.equal(mergeProbeStatus(saved, null), saved);
  assert.equal(mergeProbeStatus(null, null), null);
});

test('offline read-only mode keeps backend recovery selection available', () => {
  const onChange = () => {};
  const connections = [{ id: 'hashi4', enabled: true }];
  assert.equal(backendConnectionSelectorDisabled({ onChange, selecting: false, connections }), false);
  assert.equal(backendConnectionSelectorDisabled({ onChange, selecting: true, connections }), true);
  assert.equal(backendConnectionSelectorDisabled({ selecting: false, connections }), true);
  assert.equal(backendConnectionSelectorDisabled({ onChange, selecting: false, connections: [] }), true);
});

function installDom() {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://workbench.test/' });
  const keys = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT'];
  const previous = Object.fromEntries(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  return {
    dom,
    restore() {
      dom.window.close();
      for (const [key, descriptor] of Object.entries(previous)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
      }
    },
  };
}

test('connection transition never freezes unrelated Workbench controls', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  const workspace = React.createElement('button', { id: 'workspace', type: 'button' }, 'Send');
  try {
    await act(async () => root.render(React.createElement('div', { className: 'app' }, workspace)));
    document.getElementById('workspace').focus();
    assert.equal(document.activeElement.id, 'workspace');

    await act(async () => root.render(React.createElement('div', { className: 'app' },
      workspace,
      React.createElement(HashiConnectionTransition, {
        transition: {
          status: 'switching', phase: 'loading', targetLabel: 'HASHI3', previousLabel: 'HASHI4', startedAt: Date.now(),
        },
        ui,
      }),
    )));
    assert.equal(document.getElementById('workspace').hasAttribute('inert'), false);
    assert.equal(document.activeElement.id, 'workspace', 'HASHI status must not steal input focus');
    assert.equal(document.querySelector('.hashi-connection-transition').getAttribute('role'), 'status');
    assert.equal(document.querySelector('.hashi-connection-transition').hasAttribute('aria-modal'), false);
    assert.equal(document.getElementById('hashi-transition-detail').textContent, 'Loading');

    await act(async () => root.render(React.createElement('div', { className: 'app' }, workspace)));
    assert.equal(document.getElementById('workspace').hasAttribute('inert'), false);
  } finally {
    await act(async () => root.unmount());
    environment.restore();
  }
});

test('failed transition exposes explicit retry and return actions', async () => {
  const environment = installDom();
  const root = createRoot(document.getElementById('root'));
  let retries = 0;
  let returns = 0;
  try {
    await act(async () => root.render(React.createElement('div', { className: 'app' },
      React.createElement('main', null, 'Former workspace'),
      React.createElement(HashiConnectionTransition, {
        transition: {
          status: 'failed', phase: 'failed', rollbackReady: true, targetLabel: 'HASHI3', previousLabel: 'HASHI4',
        },
        ui,
        onRetry: () => { retries += 1; },
        onReturn: () => { returns += 1; },
      }),
    )));
    const [retry, back] = document.querySelectorAll('.hashi-transition-actions button');
    await act(async () => retry.click());
    await act(async () => back.click());
    assert.equal(retries, 1);
    assert.equal(returns, 1);
    assert.equal(document.querySelector('h2').textContent, 'Could not switch to HASHI3');
  } finally {
    await act(async () => root.unmount());
    environment.restore();
  }
});

test('a saved instance that times out folds away like the other unreachable states', () => {
  // A powered-off PC or a stopped WSL answers with a timeout, not "offline".
  const timedOut = {
    enabled: true,
    discovery_status: { instance_online: false, gateway_status: 'timeout', reason_code: 'connection_timeout' },
  };
  assert.equal(backendConnectionSavedOffline(timedOut), true);
  assert.equal(backendConnectionNotMonitored(timedOut), true);
  // A timeout reported by a host that is up is a live instance with a slow
  // gateway: it keeps its place in the live list and its retry copy.
  const liveButSlow = {
    enabled: true,
    discovery_status: { instance_online: true, gateway_status: 'timeout' },
  };
  assert.equal(backendConnectionSavedOffline(liveButSlow), false);
  assert.equal(backendConnectionNotMonitored(liveButSlow), false);
  // An ignored connection folds away even though it answered a minute ago.
  assert.equal(backendConnectionNotMonitored({
    enabled: false,
    discovery_status: { instance_online: true, gateway_status: 'ready' },
  }), true);
});

test('an Exchange-only instance is labelled as relayed instead of unmeasured', () => {
  const uiLabels = { ...ui, backendConnectionTransportExchange: 'Via Exchange relay' };
  const relayed = { id: 'studio', enabled: true, remote_url: 'http://127.0.0.1:8765', transport: 'exchange' };
  assert.equal(backendConnectionStatusText(relayed, uiLabels), 'Via Exchange relay');
  assert.equal(backendConnectionSavedOffline(relayed), false);
  assert.equal(backendConnectionNotMonitored(relayed), false);
  // A direct connection is unchanged.
  assert.equal(backendConnectionStatusText({ id: 'hashi5', enabled: true }, uiLabels), '');
  // With the boundary copy shipped, the relay-only option says the live stream
  // is unavailable instead of implying a transparent full-feature link.
  const uiWithBoundary = {
    ...uiLabels, backendConnectionTransportExchangeStream: 'Via Exchange relay · live events unavailable',
  };
  assert.equal(backendConnectionStatusText(relayed, uiWithBoundary), 'Via Exchange relay · live events unavailable');
});

test('the relay label follows the actual transport path and disappears on direct recovery', () => {
  const uiLabels = { ...ui, backendConnectionTransportExchange: 'Via Exchange relay' };
  const ready = {
    instance_online: true, gateway_authenticated: true, gateway_status: 'ready',
  };
  // A direct instance that fell back over the relay shows the relay path even
  // though its saved discovery status still says ready.
  const fallback = { id: 'hashi5', enabled: true, transport_path: 'exchange_relay', discovery_status: ready };
  assert.equal(backendConnectionStatusText(fallback, uiLabels), 'Via Exchange relay');
  // When the LAN answers again the marker returns to direct and the label clears.
  const recovered = { ...fallback, transport_path: 'direct' };
  assert.equal(backendConnectionStatusText(recovered, uiLabels), '');
  // Normal direct traffic is unlabelled; a real error still wins over the label.
  assert.equal(backendConnectionStatusText({ id: 'hashi5', enabled: true, discovery_status: ready }, uiLabels), '');
  const failed = {
    ...fallback,
    discovery_status: {
      instance_online: true, gateway_authenticated: false, gateway_status: 'authentication_failed',
    },
  };
  assert.equal(backendConnectionStatusText(failed, uiLabels), ui.backendGatewayAuthenticationFailed);
});

test('a relay-held status is labelled by path, never folded into saved-offline', () => {
  const uiLabels = { ...ui, backendConnectionTransportExchange: 'Via Exchange relay' };
  // The LAN probe failed but the relay still answers: discovery keeps the
  // relayed status, so the card must show the path that works.
  const held = {
    id: 'hashi5',
    enabled: true,
    transport_path: 'exchange_relay',
    discovery_status: {
      instance_online: true,
      gateway_status: 'ready',
      relay_active: true,
      reason_code: 'exchange_relay_active',
    },
  };
  assert.equal(backendConnectionStatusText(held, uiLabels), 'Via Exchange relay');
  assert.equal(backendConnectionSavedOffline(held), false);
  // A relay that is really gone holds nothing: the direct failure stands and
  // the instance folds into the saved-offline group again.
  const gone = {
    ...held,
    discovery_status: { instance_online: false, gateway_status: 'offline' },
  };
  assert.equal(backendConnectionSavedOffline(gone), true);
});
