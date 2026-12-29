export function backendConnectionDisplayName(connection) {
  const displayName = String(connection?.display_name || '').trim();
  if (displayName) return displayName;
  const instanceId = String(connection?.id || '').trim();
  return instanceId ? instanceId.toUpperCase() : '';
}

export function backendConnectionStatusText(connection, ui) {
  const status = connection?.discovery_status;
  // The actual path: a relay-only instance has no direct endpoint, and a
  // direct instance that just fell back carries the observed transport marker.
  const exchangeRelayed = connection?.transport === 'exchange'
    || connection?.transport_path === 'exchange_relay';
  // A relay-only instance also has its upstream live stream explicitly
  // disabled (the relay carries whole envelopes, not SSE): say so instead of
  // pretending it is just a slower direct link.
  const transportLabel = exchangeRelayed
    ? ((connection?.transport === 'exchange' && ui.backendConnectionTransportExchangeStream)
      ? ui.backendConnectionTransportExchangeStream
      : (ui.backendConnectionTransportExchange || ''))
    : '';
  if (!status) {
    // An Exchange-relayed instance has no LAN probe of its own to report. Say
    // how its traffic travels instead of leaving the option unlabelled or
    // pretending it was measured.
    if (exchangeRelayed) return transportLabel;
    return connection?.enabled ? '' : ui.backendGatewayUnavailable;
  }
  if (connection?.enabled === false
      && ['ready', 'timeout', 'retrying', 'network_error'].includes(status.gateway_status)) {
    return ui.backendConnectionDisabled;
  }

  if (status.reason_code === 'authenticated_gateway_ready_workbench_slow') {
    return ui.backendGatewayTimeoutOnline;
  }
  if (status.gateway_status === 'authentication_failed') return ui.backendGatewayAuthenticationFailed;
  // The LAN probe failed but the Exchange relay still answers this instance:
  // name the path that works instead of reporting the peer as offline.
  if (status.relay_active === true) return transportLabel || ui.backendConnectionTransportExchange || '';
  if (status.hashi_status === 'starting' || status.reason_code === 'hashi_starting') {
    return ui.backendHashiStarting || ui.backendConnectionRetrying || ui.backendWorkbenchOffline;
  }
  if (status.hashi_status === 'inactive' || status.reason_code === 'hashi_inactive') {
    return ui.backendHashiInactive || ui.backendWorkbenchOffline;
  }
  if (status.workbench_online === false) return ui.backendWorkbenchOffline;
  if (status.gateway_status === 'ready') return transportLabel;
  if (status.gateway_status === 'timeout') {
    return status.instance_online === true
      ? ui.backendGatewayTimeoutOnline
      : ui.backendGatewayTimeout;
  }
  if (status.gateway_status === 'retrying') {
    // Automatic discovery keeps a failed route in cooldown as `retrying`
    // (hashi_remote_discovery.js `retry_cooldown_active`). That is still a
    // saved connection that is not connected, so it gets the same copy as the
    // other never-connected states instead of promising an active retry.
    return status.instance_online === true
      ? ui.backendGatewayRetrying
      : (ui.backendConnectionSavedOffline || ui.backendConnectionRetrying);
  }
  if (status.gateway_status === 'unavailable') {
    return status.instance_online === true
      ? ui.backendGatewayUnavailableOnline
      : ui.backendGatewayUnavailable;
  }
  if (status.gateway_status === 'identity_mismatch') return ui.backendIdentityMismatch;
  if (status.gateway_status === 'offline') {
    // A saved connection that has never been reached is not "retrying": the
    // card must say it is saved but not connected.
    return status.instance_online === true
      ? ui.backendGatewayConnectionFailedOnline
      : (ui.backendConnectionSavedOffline || ui.backendConnectionRetrying);
  }
  if (status.gateway_status === 'network_error') {
    return status.instance_online === true
      ? ui.backendGatewayConnectionFailedOnline
      : ui.backendConnectionRetrying;
  }
  if (status.gateway_status === 'error') return ui.backendGatewayError;
  return connection?.enabled ? transportLabel : ui.backendGatewayUnavailable;
}

export function backendConnectionOptionDisabled(connection) {
  return connection?.enabled === false;
}

/**
 * A saved connection that is currently unreachable. Offline cards are grouped
 * under a collapsed "saved · not connected" section instead of competing with
 * live instances, and stay manually re-checkable.
 */
export function backendConnectionSavedOffline(connection) {
  const status = connection?.discovery_status;
  if (!status || connection?.enabled === false) return false;
  if (status.instance_online === true || status.relay_active === true) return false;
  // `retrying` is the failed-route cooldown status automatic discovery emits
  // after a failed probe; it is the same fact as offline (saved, not
  // connected) and must be grouped and labelled the same way. `timeout` is
  // what a powered-off PC or a stopped WSL reports, so a dead saved instance
  // never sits in the live list promising a retry that cannot happen.
  return ['offline', 'network_error', 'retrying', 'timeout'].includes(status.gateway_status);
}

/**
 * Target cards that must never compete with live instances: a saved connection
 * that is currently unreachable, and one the user explicitly ignored
 * (`enabled: false`). One predicate, so the panel and its tests cannot drift.
 */
/**
 * A saved connection the user ignored (or revoked). It still belongs in the
 * panel so it can be restored, but it must not share the folded group with a
 * merely unreachable instance: "not connected" and "ignored on purpose" are
 * different answers, and only the ignore list carries the way back.
 */
export function backendConnectionIgnored(connection) {
  return connection?.enabled === false;
}

export function backendConnectionNotMonitored(connection) {
  return connection?.enabled === false || backendConnectionSavedOffline(connection);
}

/**
 * Trusted route evidence: this PC authenticated to the selected instance and
 * it reported itself online. That is the only observation that withdraws the
 * one-click firewall repair — a rule whose name does not match the template
 * is not evidence of a missing rule when the route already answers.
 */
export function connectionRouteVerified(connection) {
  const status = connection?.discovery_status;
  return status?.gateway_status === 'ready' && status?.instance_online === true;
}

/**
 * Merge a fresh deep-probe status over the saved discovery status.
 *
 * A deep probe re-measures the route, not necessarily the Core lifecycle: a
 * probe payload without `hashi_status`/`can_start_hashi`/`workbench_online`
 * carries no evidence about those facts, so it must not erase the values the
 * panel already knows. Everything the probe did measure replaces the old
 * value.
 */
export function mergeProbeStatus(existing, probe) {
  if (!probe || typeof probe !== 'object') return existing || null;
  const merged = { ...(existing || {}), ...probe };
  for (const key of ['hashi_status', 'can_start_hashi', 'workbench_online']) {
    if ((probe[key] === undefined || probe[key] === null) && existing?.[key] !== undefined) {
      merged[key] = existing[key];
    }
  }
  return merged;
}

// Matches HASHI remote/api/lan_readiness.py STALE_AFTER_SECONDS: a cached
// observation older than this can never be presented as live verification.
export const LAN_STALE_AFTER_SECONDS = 3600;

const LAN_SCOPE_KEYS = ['process', 'listener', 'firewall', 'external_reachability'];
const MDNS_EXPLICIT_FAILURE_STATES = new Set(['degraded', 'failed']);

function lanScopeState(lan, scope) {
  const item = lan?.[scope];
  if (!item || typeof item !== 'object') return 'unknown';
  const state = String(item.state || '').trim().toLowerCase();
  return ['ok', 'degraded', 'unknown', 'disabled', 'unavailable'].includes(state) ? state : 'unknown';
}

const STATE_COPY_KEYS = {
  ok: 'remoteDiagnosticsStateOk',
  degraded: 'remoteDiagnosticsStateDegraded',
  unknown: 'remoteDiagnosticsStateUnknown',
  disabled: 'remoteDiagnosticsStateDisabled',
  unavailable: 'remoteDiagnosticsStateUnavailable',
  offline: 'remoteDiagnosticsStateOffline',
};

// HASHI Core lifecycle reported by the gateway, projected onto the same state
// vocabulary the panel already uses so Remote health and Core health can be
// shown as two separate rows. `active` is the value the Remote discovery
// contract actually emits for a running Core (hashi_remote_discovery.js
// normalizeHashiStatus); the other spellings are older/alias shapes.
const CORE_STATE_BY_STATUS = {
  active: 'ok',
  running: 'ok',
  ready: 'ok',
  starting: 'degraded',
  stopping: 'degraded',
  stopped: 'offline',
  inactive: 'offline',
  disabled: 'disabled',
};
const REASON_STATE = {
  ok: 'ok',
  authenticated_gateway_ready: 'ok',
  gateway_ready: 'ok',
  network_error: 'degraded',
  timeout: 'degraded',
  retrying: 'degraded',
  offline: 'unavailable',
};

function stateLabel(ui, state) {
  if (state === true) return stateLabel(ui, 'ok');
  if (state === false) return stateLabel(ui, 'disabled');
  const key = STATE_COPY_KEYS[String(state || '').trim().toLowerCase()];
  return String(ui?.[key] || ui?.remoteDiagnosticsStateUnknown || '—');
}

function reasonLabel(ui, code) {
  const normalized = String(code || '').trim();
  if (!normalized) return '';
  const explicit = ui?.[`remoteDiagnosticsReason_${normalized}`];
  if (explicit) return String(explicit);
  const mapped = REASON_STATE[normalized];
  if (mapped) return stateLabel(ui, mapped);
  const unmapped = ui?.remoteDiagnosticsReasonUnmapped;
  if (unmapped) return String(unmapped).replace('{code}', normalized);
  return normalized;
}

/**
 * Pure projection of the HASHI mDNS facts (advertising / browsing /
 * external_visibility). `lan.mdns.state` is not part of the v1 contract and
 * must not be assumed: the combined local-operation state is derived from the
 * two evidence fields, and external visibility never turns local mDNS success
 * into end-to-end reachability.
 */
export function lanMdnsState(lan) {
  const mdns = lan?.mdns;
  if (!mdns || typeof mdns !== 'object') return 'unknown';
  const values = [
    String(mdns.advertising ?? '').trim().toLowerCase(),
    String(mdns.browsing ?? '').trim().toLowerCase(),
  ];
  if (values.some((value) => MDNS_EXPLICIT_FAILURE_STATES.has(value))) return 'degraded';
  if (values.some((value) => value === 'unavailable')) return 'unavailable';
  if (values.some((value) => value === 'disabled')) return 'disabled';
  if (values.every((value) => value === 'ok')) return 'ok';
  return 'unknown';
}

export function lanMdnsDetail(lan, ui = {}) {
  const mdns = lan?.mdns;
  if (!mdns || typeof mdns !== 'object') return '';
  const label = (key, fallback) => String(ui?.[key] || fallback);
  const parts = [
    `${label('remoteDiagnosticsMdnsAdvertising', 'advertising')}: ${stateLabel(ui, mdns.advertising ?? 'unknown')}`,
    `${label('remoteDiagnosticsMdnsBrowsing', 'browsing')}: ${stateLabel(ui, mdns.browsing ?? 'unknown')}`,
    `${label('remoteDiagnosticsMdnsExternalVisibility', 'external visibility')}: ${stateLabel(ui, mdns.external_visibility ?? 'unknown')}`,
  ];
  const reasons = (lan?.reason_codes || [])
    .filter((code) => String(code).startsWith('mdns_'))
    .map((code) => reasonLabel(ui, code))
    .filter(Boolean);
  if (reasons.length > 0) parts.push(reasons.join(', '));
  return parts.join(' · ');
}

/**
 * Observation age computed from the snapshot's own observed_at (epoch
 * seconds). Missing, malformed or future timestamps never prove freshness.
 */
export function lanObservationInfo(lan, nowMs = Date.now()) {
  const raw = lan?.observed_at;
  const observed = typeof raw === 'number' ? raw : (raw === undefined || raw === null ? NaN : Number(raw));
  if (!Number.isFinite(observed)) {
    return { observed_at: null, age_seconds: null, verified: false, future: false };
  }
  const ageSeconds = nowMs / 1000 - observed;
  return { observed_at: observed, age_seconds: ageSeconds, verified: true, future: ageSeconds < 0 };
}

/**
 * Staleness is computed from the observation time, not only from the
 * previously received lan.stale flag: when a Remote becomes unreachable no
 * new /health response arrives, so a cached stale:false must not stay
 * visible as live evidence once its evidence has aged.
 */
export function lanStale(lan, nowMs = Date.now()) {
  if (!lan || typeof lan !== 'object') return false;
  if (lan.stale === true) return true;
  const info = lanObservationInfo(lan, nowMs);
  if (!info.verified) return false;
  return info.age_seconds > LAN_STALE_AFTER_SECONDS;
}

/**
 * Verification level of a LAN observation, used to decide whether a scope row
 * may render green at all:
 *
 * - `current`:       verified timestamp, not in the future, within threshold.
 * - `stale`:         verified timestamp but aged past the threshold, or the
 *                    contract explicitly says stale. Last-known facts remain
 *                    inspectable but are never live proof.
 * - `unverified`:    missing, malformed or future timestamp. Raw facts remain
 *                    inspectable but must be labelled unverified, never green.
 * - `not_provided`:  no lan_readiness object at all (older HASHI).
 */
export function lanObservationVerification(lan, nowMs = Date.now()) {
  if (!lan || typeof lan !== 'object') return 'not_provided';
  const info = lanObservationInfo(lan, nowMs);
  if (!info.verified || info.future) return 'unverified';
  if (lan.stale === true) return 'stale';
  return info.age_seconds > LAN_STALE_AFTER_SECONDS ? 'stale' : 'current';
}

function lanDisplayState(lan, nowMs) {
  if (!lan || typeof lan !== 'object') return 'not_provided';
  const info = lanObservationInfo(lan, nowMs);
  if (!info.verified || info.future) return 'unknown';
  return String(lan.state || 'unknown');
}

/**
 * Pure severity + scope-row projection for the Remote detail panel.
 * Green only for named-scope success evidence whose observation is actually
 * current; unknown/stale/unverified observations keep their raw facts (in
 * `state` / `raw_state`) but never render as green. Offline saved connections
 * keep their known card. `options.unverifiedAttribution` marks a doctor
 * report that Workbench could not bind to a verified instance identity (the
 * Remote was unreachable), which downgrades every LAN row to unverified no
 * matter how fresh its timestamp is.
 */
export function remoteDiagnosticsView(connection, diagnostics, ui = {}, nowMs = Date.now(), options = {}) {
  const status = connection?.discovery_status || null;
  const lan = diagnostics?.lan_readiness
    || status?.lan_readiness
    || null;
  // Gateway authentication is its own fact: a stopped Core is reported on the
  // Core row and must not turn a healthy gateway into "attention needed".
  // The panel's overall severity stays stricter and still requires a healthy
  // Core as well.
  const gatewayAuthenticated = status?.gateway_status === 'ready';
  const overallHealthy = gatewayAuthenticated && status?.workbench_online !== false;
  const routeReachable = status?.instance_online === true && status?.remote_authenticated === true;
  const lanState = lanDisplayState(lan, nowMs);
  const stale = lanStale(lan, nowMs);
  const verification = lanObservationVerification(lan, nowMs);
  const attributionUnverified = options?.unverifiedAttribution === true;
  const rowVerification = attributionUnverified ? 'unverified' : verification;

  let severity = 'red';
  if (overallHealthy) severity = 'green';
  else if (routeReachable) severity = 'amber';
  else if (status && ['timeout', 'retrying', 'network_error', 'offline'].includes(status.gateway_status)) severity = 'red';
  else if (connection?.enabled === false) severity = 'amber';
  else if (!status) severity = 'unknown';

  const rows = [];
  if (lan && typeof lan === 'object') {
    for (const scope of LAN_SCOPE_KEYS) {
      if (scope === 'external_reachability') {
        const mdnsState = lanMdnsState(lan);
        rows.push({
          key: 'lan_mdns',
          label: ui.remoteDiagnosticsScopeMdns || 'mDNS discovery',
          state: mdnsState,
          raw_state: mdnsState,
          verification: rowVerification,
          display_state: rowVerification === 'current' ? mdnsState : 'unknown',
          detail: lanMdnsDetail(lan, ui) || (lan.mdns ? ui.remoteDiagnosticsStateUnknown : ''),
          source: lan?.source || '',
        });
      }
      const state = lanScopeState(lan, scope);
      const reason = lan?.[scope]?.reason_code || '';
      rows.push({
        key: `lan_${scope}`,
        label: scope === 'external_reachability'
          ? (ui.remoteDiagnosticsScopeExternal || 'External reachability')
          : (ui[`remoteDiagnosticsScope${scope.charAt(0).toUpperCase() + scope.slice(1)}`] || scope),
        state,
        raw_state: state,
        verification: rowVerification,
        display_state: rowVerification === 'current' ? state : 'unknown',
        detail: state === 'ok'
          ? ui.remoteDiagnosticsStateOk
          : (reason ? reasonLabel(ui, reason) : (state === 'unknown' ? ui.remoteDiagnosticsStateUnknown : stateLabel(ui, state))),
        source: lan?.source || '',
      });
    }
  }
  rows.push({
    key: 'route',
    label: ui.remoteDiagnosticsScopeRoute || 'Directed route',
    state: gatewayAuthenticated ? 'ok' : routeReachable ? 'ok' : (status ? 'degraded' : 'unknown'),
    raw_state: gatewayAuthenticated ? 'ok' : routeReachable ? 'ok' : (status ? 'degraded' : 'unknown'),
    verification: 'current',
    display_state: gatewayAuthenticated ? 'ok' : routeReachable ? 'ok' : (status ? 'degraded' : 'unknown'),
    // A working route must not be explained by a Core-lifecycle code like
    // `hashi_inactive`; the reason belongs under the row that is not OK.
    detail: (gatewayAuthenticated || routeReachable)
      ? (status ? stateLabel(ui, 'ok') : ui.remoteDiagnosticsNeverVerified)
      : (reasonLabel(ui, status?.reason_code) || (status ? ui.remoteDiagnosticsStateDegraded : ui.remoteDiagnosticsNeverVerified)),
    last_verified: status?.checked_at || null,
  });
  // Gateway and Core are separate facts and must never impersonate each
  // other: a reachable gateway proves nothing about a stopped Core, and the
  // sentence under a row is derived from the same value as the row itself so
  // "Attention needed" can no longer be described as "OK".
  const gatewayState = gatewayAuthenticated ? 'ok' : (status ? 'degraded' : 'unknown');
  rows.push({
    key: 'gateway',
    label: ui.remoteDiagnosticsScopeGateway || 'Workbench gateway',
    state: gatewayState,
    raw_state: gatewayState,
    verification: 'current',
    display_state: gatewayState,
    detail: status?.gateway_status ? stateLabel(ui, gatewayState) : '',
  });

  const coreRaw = String(status?.hashi_status || '').trim().toLowerCase();
  const coreState = CORE_STATE_BY_STATUS[coreRaw] || 'unknown';
  rows.push({
    key: 'core',
    label: ui.remoteDiagnosticsScopeCore || 'HASHI Core',
    state: coreState,
    raw_state: coreState,
    verification: 'current',
    display_state: coreState,
    detail: coreRaw
      ? (coreState === 'ok'
        ? stateLabel(ui, 'ok')
        : (ui[`remoteDiagnosticsCore_${coreRaw}`] || stateLabel(ui, coreState)))
      : (ui.remoteDiagnosticsNotProvided || ''),
  });

  return {
    severity,
    lan_state: lanState,
    lan_stale: stale,
    lan_verification: verification,
    attribution_unverified: attributionUnverified,
    last_verified: status?.checked_at || null,
    rows,
  };
}

export function backendConnectionSelectorDisabled({ onChange, selecting, connections } = {}) {
  return typeof onChange !== 'function'
    || selecting === true
    || !Array.isArray(connections)
    || connections.length === 0;
}

/**
 * Connections the instance switcher may offer. An ignored instance is persisted as
 * `enabled: false`; leaving it in the dropdown lets the user pick a host that is
 * deliberately not monitored. The active connection stays listed so the control can
 * still show the current value instead of silently falling back to the first option.
 */
export function backendConnectionSelectable(connections, activeConnectionId = '') {
  if (!Array.isArray(connections)) return [];
  return connections.filter(
    (connection) => connection?.enabled !== false || connection?.id === activeConnectionId,
  );
}
