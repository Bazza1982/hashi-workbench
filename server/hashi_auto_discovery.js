import { connectionRouteKey, discoverConfiguredHashiRemotes } from './hashi_remote_discovery.js';
import { exchangeDirectoryConnections, localExchangeConnection } from './hashi_exchange_relay.js';

const ENABLED_VALUES = new Set(['1', 'true', 'yes', 'on']);

/**
 * Automatic discovery is opt-in: an unset or falsy flag means only manually
 * configured Remotes are used, which is why a fresh install looks offline.
 */
export function autoDiscoveryEnabled(env = {}) {
  return ENABLED_VALUES.has(
    String(env.HASHI_WORKBENCH_AUTO_DISCOVERY || '').trim().toLowerCase(),
  );
}

function boundedInterval(value) {
  return Math.max(100, Math.min(Number(value) || 60_000, 300_000));
}

const CONFIGURED_SCAN_INTERVAL_MS = 300_000;
const PEER_SCAN_INTERVAL_MS = 300_000;

function routeKey(status) {
  return `${String(status?.id || '').trim().toLowerCase()}|${String(status?.remote_url || '').trim()}`;
}

/**
 * What a change announcement is actually about: whether the route is online,
 * degraded or offline, and why. Transport trivia (http_status, error_type,
 * latency, LAN readiness) stays in the recorded payload, but it must not decide
 * whether two observations describe "a different state": the live gateway path
 * and the interval probe see the same route with different detail, and when
 * trivia decides, the same recovery is announced twice or not at all.
 */
function stateChangeSignature(status) {
  if (!status) return '';
  return JSON.stringify([
    status.instance_online ?? null,
    status.remote_authenticated ?? null,
    status.gateway_authenticated ?? null,
    status.gateway_status ?? null,
    status.workbench_online ?? null,
    status.reason_code ?? null,
  ]);
}

function connectionAuditView(connection) {
  if (!connection) return null;
  return {
    instance_id: connection.id,
    remote_url: connection.remote_url,
    enabled: connection.enabled,
  };
}

function connectionSnapshot(connections) {
  return JSON.stringify((connections || []).map((connection) => [
    connection.id,
    connection.display_name,
    connection.remote_url,
    Boolean(connection.enabled),
  ]));
}

function reasonForConnection(statuses, connection) {
  if (!connection) return null;
  return statuses.find((status) => status.id === connection.id
    && status.remote_url === connection.remote_url)?.reason_code
    || statuses.find((status) => status.id === connection.id)?.reason_code
    || 'discovery_reconciled';
}

export class HashiAutoDiscovery {
  constructor({
    registry,
    env = process.env,
    fetchImpl = null,
    advertisementSource = () => [],
    // Reads the paired-instance directory the local Remote publishes about the
    // Exchange account. Instances that no LAN probe can reach still have to
    // appear, so they are added from here instead of through discoverHashiRemotes.
    exchangeDirectory = null,
    onChange = () => {},
    onProbeResult = () => {},
    onError = () => {},
  } = {}) {
    if (!registry) throw new TypeError('HASHI connection registry is required.');
    this.registry = registry;
    this.env = env;
    this.fetchImpl = typeof fetchImpl === 'function' ? fetchImpl : null;
    this.advertisementSource = typeof advertisementSource === 'function'
      ? advertisementSource
      : () => [];
    this.exchangeDirectory = typeof exchangeDirectory === 'function' ? exchangeDirectory : null;
    this.onChange = onChange;
    this.onProbeResult = onProbeResult;
    this.onError = onError;
    this.enabled = autoDiscoveryEnabled(env);
    this.intervalMs = boundedInterval(env.HASHI_WORKBENCH_AUTO_DISCOVERY_INTERVAL_MS);
    this.inFlight = null;
    // Manual rechecks are single-flight per probe target. Repeated clicks on
    // the same target coalesce, but a recheck of another instance never joins
    // a run that is probing a different route: that run would report "probed"
    // for a target it never touched.
    this.manualInFlightByTarget = new Map();
    this.timer = null;
    this.failedRoutes = new Map();
    // Consecutive failures per route, driving the local-route backoff ladder.
    this.failedRouteStreaks = new Map();
    this.statusByRoute = new Map();
    // The single comparison baseline for every state-change decision: the last
    // state a real observation reported for a route. Backoff cooldown skips are
    // not observations, and this map is the only baseline both the interval
    // probe and the live gateway path compare against, so a route can never
    // recover (or fail) against a state that was never observed.
    this.observedStatusByRoute = new Map();
    this.lanReadinessByRoute = new Map();
    this.workbenchOfflineStreaks = new Map();
    this.lastSharedToken = null;
    this.nextConfiguredScanAt = Date.now() + CONFIGURED_SCAN_INTERVAL_MS;
    this.nextPeerScanAt = 0;
  }

  captureLanReadiness(instanceId, remoteUrl, snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;
    const key = `${String(instanceId || '').trim().toLowerCase()}|${String(remoteUrl || '').trim()}`;
    if (this.lanReadinessByRoute.size >= 64 && !this.lanReadinessByRoute.has(key)) {
      const oldest = this.lanReadinessByRoute.keys().next().value;
      if (oldest !== undefined) this.lanReadinessByRoute.delete(oldest);
    }
    this.lanReadinessByRoute.set(key, { snapshot, captured_at: Date.now() });
  }

  discoveryStatus(instanceId, remoteUrl) {
    const key = `${String(instanceId || '').trim().toLowerCase()}|${String(remoteUrl || '').trim()}`;
    const status = this.statusByRoute.get(key);
    const cachedLan = this.lanReadinessByRoute.get(key)?.snapshot || null;
    if (!status && !cachedLan) return null;
    const { id: _id, remote_url: _remoteUrl, ...publicStatus } = (status || { id: instanceId, remote_url: remoteUrl });
    return { ...publicStatus, lan_readiness: cachedLan || publicStatus.lan_readiness || null };
  }

  /**
   * Immediately incorporate live liveness observations from Remote proxy fast-fail
   * responses (e.g. 503 hashi_inactive) or live 2xx recovery, without waiting for
   * the next 60s background discovery cycle.
   */
  observeGatewayLiveness(instanceId, remoteUrl, {
    hashiStatus = null,
    workbenchOnline = null,
    canStartHashi = null,
    reasonCode = null,
    httpStatus = null,
  } = {}) {
    const id = String(instanceId || '').trim().toLowerCase();
    const url = String(remoteUrl || '').trim();
    if (!id || !url) return false;
    const normalizedHashiStatus = ['active', 'starting', 'inactive'].includes(
      String(hashiStatus || '').trim().toLowerCase(),
    ) ? String(hashiStatus).trim().toLowerCase() : null;
    const key = `${id}|${url}`;
    // Compare against the last real observation, never against a cooldown
    // placeholder: a placeholder is not a state anyone was ever in, so using it
    // as the baseline either invents a transition or swallows the real one.
    const baseline = this.observedStatusByRoute.get(key) || null;
    const previous = baseline || this.statusByRoute.get(key) || null;
    const derivedOnline = typeof workbenchOnline === 'boolean'
      ? workbenchOnline
      : normalizedHashiStatus === 'active'
        ? true
        : (normalizedHashiStatus === 'inactive' || normalizedHashiStatus === 'starting')
          ? false
          : previous?.workbench_online ?? null;
    const current = {
      ...(previous || {}),
      id,
      remote_url: url,
      instance_online: true,
      remote_authenticated: true,
      gateway_authenticated: true,
      gateway_status: 'ready',
      workbench_online: derivedOnline,
      ...(normalizedHashiStatus ? { hashi_status: normalizedHashiStatus } : {}),
      ...(typeof canStartHashi === 'boolean' ? { can_start_hashi: canStartHashi } : {}),
      reason_code: reasonCode
        || (normalizedHashiStatus === 'inactive'
          ? 'hashi_inactive'
          : normalizedHashiStatus === 'starting'
            ? 'hashi_starting'
            : derivedOnline === true
              ? 'authenticated_gateway_ready'
              : previous?.reason_code || 'authenticated_gateway_ready'),
      http_status: httpStatus ?? previous?.http_status ?? 200,
      checked_at: new Date().toISOString(),
    };
    // A live answer that did not travel over the relay is proof the relay label
    // is no longer the path in use: drop the held flag so the card and the
    // selector stop saying "via Exchange relay" for a direct request. The next
    // LAN probe would only correct it one interval later.
    if (current.relay_active === true
        && this.registry.transportPathFor?.(id) !== 'exchange_relay') {
      delete current.relay_active;
      if (current.reason_code === 'exchange_relay_active') {
        current.reason_code = 'authenticated_gateway_ready';
      }
    }
    const stateChanged = stateChangeSignature(baseline) !== stateChangeSignature(current);
    this.statusByRoute.set(key, current);
    // A live gateway response is a real observation, so it moves the shared
    // baseline too. Without this, the next interval probe compares against a
    // stale state and announces the same recovery a second time.
    this.observedStatusByRoute.set(key, current);
    if (derivedOnline === true) this.workbenchOfflineStreaks.delete(key);
    // The live path got an answer from this route, so the route is reachable:
    // that ends its backoff, exactly as an interval probe that gets a connection
    // back does. Keeping the cooldown would make the next interval pass skip the
    // probe and overwrite the ready status with a stale "retrying" placeholder,
    // and the recovery the cooldown eventually observed would then be measured
    // against a baseline that is already ready, so it would never be announced.
    // Clearing the streak restarts the ladder at 5s if the route dies again.
    this.failedRoutes.delete(key);
    this.failedRouteStreaks.delete(key);
    // This handler runs only on a live, authenticated gateway answer, which is
    // the same evidence as a request reply: an instance that answers must not be
    // forgotten just because it is not the one currently selected.
    if (typeof this.registry?.touchSeen === 'function') this.registry.touchSeen(id);
    if (stateChanged) {
      this.onProbeResult({
        actor: 'gateway_liveness',
        trigger: 'gateway_response',
        previous: previous ? { ...previous } : null,
        current,
        previous_enabled: true,
        current_enabled: true,
        state_changed: true,
      });
    }
    return stateChanged;
  }

  async refresh({ trigger = 'refresh', manualProbe = false, manualProbeConnectionId = '' } = {}) {
    if (!this.enabled) return { added: [], discovered: null, probed: false };
    if (manualProbe) {
      const targetKey = this.manualProbeTargetKey(manualProbeConnectionId);
      // Only a duplicate request for the same probe target may reuse an
      // in-flight run. A run probes exactly one manual route, so handing its
      // promise to a recheck of another instance would report that instance
      // as "probed" while it was never contacted (and may still be inside its
      // retry cooldown). Different targets each get their own pass.
      const duplicate = this.manualInFlightByTarget.get(targetKey);
      if (duplicate) return duplicate;
      // An explicit manual recheck must produce a genuine fresh probe even
      // when another pass is already running: chain one bounded run after it.
      // Passes are serialized because each one reconciles shared registry
      // state; running two at once would interleave their results.
      const chained = this.inFlight
        ? this.inFlight.catch(() => {}).then(() => this._runManualRefresh(manualProbeConnectionId))
        : this._runManualRefresh(manualProbeConnectionId);
      this.manualInFlightByTarget.set(targetKey, chained);
      const settle = () => {
        if (this.manualInFlightByTarget.get(targetKey) === chained) {
          this.manualInFlightByTarget.delete(targetKey);
        }
      };
      chained.then(settle, settle);
      this.inFlight = chained;
      try {
        return await chained;
      } finally {
        if (this.inFlight === chained) this.inFlight = null;
      }
    }
    if (this.inFlight) return this.inFlight;
    const current = this._runRefresh({ trigger });
    this.inFlight = current;
    try {
      return await current;
    } finally {
      if (this.inFlight === current) this.inFlight = null;
    }
  }

  // The route a manual recheck will actually probe: the panel-selected
  // connection while it still exists, otherwise the active backend. Mirrors
  // the target resolution in _runRefresh so the coalescing key and the probe
  // target can never disagree.
  manualProbeTargetKey(connectionId = '') {
    const id = String(connectionId || '').trim();
    const connections = this.registry.list();
    const requested = id
      ? connections.find((connection) => connection.id === id) || null
      : null;
    const target = requested || this.registry.active() || null;
    return target ? connectionRouteKey(target) : '';
  }

  /**
   * Add the instances the local Remote reports as paired on the Exchange
   * account. They are already authenticated twice — by the Remote's own
   * Exchange session and by the signed loopback read — so no LAN probe is
   * needed (and none could succeed across networks). A verified LAN probe
   * still wins: matching IDs are left untouched, and connections the user
   * disabled stay disabled.
   */
  async _mergeExchangeDirectory(discovered, knownConnections) {
    if (!this.exchangeDirectory || !Array.isArray(discovered?.connections)) return null;
    let directory = null;
    try { directory = await this.exchangeDirectory(); } catch { directory = null; }
    if (!directory?.available) return null;
    const localConnection = localExchangeConnection(this.registry);
    const suppressed = new Set(knownConnections
      .filter((connection) => connection.enabled === false)
      .map((connection) => connection.id));
    const known = new Set(discovered.connections.map((connection) => connection.id));
    for (const connection of exchangeDirectoryConnections(directory, { localConnection })) {
      if (connection.id === localConnection?.id) continue;
      if (suppressed.has(connection.id) || known.has(connection.id)) continue;
      known.add(connection.id);
      discovered.connections.push(connection);
    }
    return directory;
  }

  /**
   * A LAN probe measures the direct route only. When the last answered request
   * travelled over the Exchange relay and the directory still reports that
   * relay healthy, a direct failure means "the LAN route is gone", not "the
   * instance is offline": keep the relayed status so the selector neither
   * hides a live peer nor drops its transport label. When the relay is really
   * unavailable (or the directory is gone) nothing is held and the direct
   * failure stands.
   */
  _relayHeldStatus(status, connection, directory) {
    if (!connection || connection.transport === 'exchange') return null;
    if (status.gateway_status === 'ready') return null;
    if (this.registry.transportPathFor?.(connection.id) !== 'exchange_relay') return null;
    const relayHealthy = directory?.available === true
      && (directory.instances || []).some(
        (instance) => instance.instance_id === connection.id && instance.relay === true,
      );
    if (!relayHealthy) return null;
    return {
      ...status,
      gateway_status: 'ready',
      instance_online: true,
      workbench_online: null,
      hashi_status: null,
      reason_code: 'exchange_relay_active',
      relay_active: true,
    };
  }

  /**
   * A relay-only instance has no address of its own, so the authenticated
   * Exchange directory is its only reachability evidence. When that directory
   * explicitly reports the peer's relay unavailable, the saved connection
   * stays but its status has to say offline; when the relay is reported
   * healthy again, the ready status comes back. A directory that could not be
   * read is not evidence either way, so the last status is left alone.
   */
  _relayOnlyDirectoryStatuses(directory, connections) {
    if (directory?.available !== true) return [];
    const statuses = [];
    for (const connection of connections) {
      if (connection.enabled === false || connection.transport !== 'exchange') continue;
      const key = `${connection.id}|${connection.remote_url}`;
      const previous = this.observedStatusByRoute.get(key) || this.statusByRoute.get(key) || null;
      const instance = (directory.instances || [])
        .find((item) => item.instance_id === connection.id) || null;
      if (instance?.relay === true) {
        // Already reported reachable. Re-emitting "ready" every interval would
        // flap against the fields a live answer records for the same route.
        if (previous?.gateway_status === 'ready') continue;
        statuses.push({
          id: connection.id,
          remote_url: connection.remote_url,
          instance_online: true,
          remote_authenticated: true,
          gateway_authenticated: true,
          gateway_status: 'ready',
          workbench_online: null,
          reason_code: 'exchange_relay_available',
          http_status: 200,
          checked_at: new Date().toISOString(),
        });
        continue;
      }
      statuses.push({
        id: connection.id,
        remote_url: connection.remote_url,
        instance_online: false,
        remote_authenticated: false,
        gateway_authenticated: false,
        gateway_status: 'offline',
        workbench_online: null,
        reason_code: 'exchange_relay_unavailable',
        http_status: null,
        checked_at: new Date().toISOString(),
      });
    }
    return statuses;
  }

  _runManualRefresh(manualProbeConnectionId = '') {
    return this._runRefresh({
      trigger: 'manual',
      manualProbe: true,
      manualProbeConnectionId,
    });
  }

  async _runRefresh({ trigger = 'refresh', manualProbe = false, manualProbeConnectionId = '' } = {}) {
    const knownConnections = this.registry.list();
    const knownSnapshot = connectionSnapshot(knownConnections);
    const previousByRoute = new Map(knownConnections.map((connection) => [
      `${connection.id}|${connection.remote_url}`,
      connection,
    ]));
    const activeConnection = this.registry.active() || null;
    const activeConnectionId = activeConnection?.id || '';
    // An explicit recheck belongs to the connection the user is inspecting,
    // not to whichever connection the conversation happens to use. Without
    // this, a panel opened on an offline instance bypasses the cooldown for
    // the active backend and can leave the selected instance unprobed.
    const requestedTarget = manualProbe && manualProbeConnectionId
      ? knownConnections.find((connection) => connection.id === manualProbeConnectionId) || null
      : null;
    const targetConnection = requestedTarget || activeConnection;
    const manualRouteKey = manualProbe && targetConnection ? connectionRouteKey(targetConnection) : '';
    const manualProbeRoutes = manualRouteKey ? new Set([manualRouteKey]) : null;
    // Relay-only connections borrow the local loopback URL as their egress;
    // LAN discovery must never treat that URL as their own endpoint (it would
    // probe the local instance under the peer's id and fail the identity
    // check). They are kept in the registry and merged from the Exchange
    // directory below instead.
    const lanKnownConnections = knownConnections.filter((connection) => connection.transport !== 'exchange');
    const directoryConnections = [
      ...lanKnownConnections.filter((connection) => connection.id === activeConnectionId),
      ...lanKnownConnections.filter((connection) => connection.id !== activeConnectionId),
    ];
    const now = Date.now();
    const includeConfiguredCandidates = !directoryConnections.length
      || now >= this.nextConfiguredScanAt;
    if (includeConfiguredCandidates) {
      this.nextConfiguredScanAt = now + CONFIGURED_SCAN_INTERVAL_MS;
    }
    const fetchImpl = this.fetchImpl || globalThis.fetch;
    if (typeof fetchImpl !== 'function') throw new TypeError('HASHI discovery network transport is unavailable.');
    const sharedToken = this.registry.sharedToken();
    if (sharedToken !== this.lastSharedToken) {
      this.failedRoutes.clear();
      this.failedRouteStreaks.clear();
      this.lastSharedToken = sharedToken;
      this.nextPeerScanAt = 0;
    }
    const includePeerCandidates = now >= this.nextPeerScanAt;
    if (includePeerCandidates) this.nextPeerScanAt = now + PEER_SCAN_INTERVAL_MS;
    const discovered = await discoverConfiguredHashiRemotes({
      env: this.env,
      sharedToken,
      fetchImpl,
      directoryConnections,
      // An ignored connection keeps its saved entry but is never probed, so a
      // powered-off machine cannot be re-measured and re-reported behind the
      // user's back. Restoring monitoring puts it back in this list.
      suppressedInstanceIds: knownConnections
        .filter((connection) => connection.enabled === false)
        .map((connection) => connection.id),
      advertisedRemotes: this.advertisementSource(),
      includeConfiguredCandidates,
      includePeerCandidates,
      failedRoutes: this.failedRoutes,
      failedRouteStreaks: this.failedRouteStreaks,
      manualProbeRoutes,
    });
    const exchangeDirectory = await this._mergeExchangeDirectory(discovered, knownConnections);
    // Relay-only connections are never LAN-probed, so without this their last
    // success would outlive a relay the directory has already withdrawn.
    const relayOnlyStatuses = this._relayOnlyDirectoryStatuses(exchangeDirectory, knownConnections);
    // Whether the selected manual route received a genuine network probe
    // (a cooldown skip or a disabled discovery never counts as a probe).
    const probed = Boolean(manualRouteKey && (discovered?.probedRoutes || []).includes(manualRouteKey));
    // A manual connection correction can arrive while network probes are in
    // flight. Never reconcile a result derived from the older route over the
    // newer persisted state; the next interval will probe that fresh state.
    if (connectionSnapshot(this.registry.list()) !== knownSnapshot) {
      return {
        added: [],
        updated: [],
        removed: [],
        discovered,
        skipped: 'connection_state_changed',
        probed,
      };
    }
    const changes = this.registry.reconcileDiscovered(discovered.connections, {
      // Discovery is an availability observation, not ownership of the
      // user's saved topology. A cold restart must not delete the selected
      // route merely because another instance remained reachable.
      pruneMissing: false,
    });
    const currentConnections = this.registry.list();
    const currentByRoute = new Map(currentConnections.map((connection) => [
      `${connection.id}|${connection.remote_url}`,
      connection,
    ]));
    for (const status of [...(discovered.statuses || []), ...relayOnlyStatuses]) {
      // A backoff cooldown skip is not an observation: the route was never
      // contacted. It is still reported as "retrying" (callers ask for it), but
      // it must not be compared against the last real probe result, or every
      // cooldown boundary reads as offline -> retrying -> offline and announces
      // the same long-dead instance again, thousands of times a day.
      const cooldownSkip = status.reason_code === 'retry_cooldown_active';
      const key = routeKey(status);
      // One baseline for every path: the last real observation. A cooldown
      // placeholder is deliberately not a fallback here.
      const previous = this.observedStatusByRoute.get(key) || null;
      const currentConnection = currentByRoute.get(key) || null;
      const previousConnection = previousByRoute.get(key) || null;
      let current = { ...status };
      if (current.gateway_status === 'ready' && current.workbench_online === false) {
        const explicitState = current.hashi_status === 'inactive' || current.hashi_status === 'starting';
        const streak = (this.workbenchOfflineStreaks.get(key) || 0) + 1;
        this.workbenchOfflineStreaks.set(key, streak);
        // Newer Remotes explicitly broadcast hashi_status='inactive' / 'starting'
        // after confirming local PID + loopback health; surface that immediately
        // instead of masking it for 60s. Retain single-miss grace only for older
        // Remotes that do not report hashi_status.
        if (!explicitState && streak === 1) {
          current = {
            ...current,
            workbench_online: null,
            reason_code: 'authenticated_gateway_ready_workbench_slow',
          };
        }
      } else {
        this.workbenchOfflineStreaks.delete(key);
      }
      // A direct probe that answers is proof the LAN route is back, so the
      // relay transport label drops automatically. A direct probe that failed
      // while the relay still answers keeps the relayed status instead of
      // reporting the instance offline.
      const relayed = this._relayHeldStatus(current, currentConnection, exchangeDirectory);
      if (relayed) current = relayed;
      else if (currentConnection && currentConnection.transport !== 'exchange'
          && current.gateway_status === 'ready'
          && typeof this.registry.noteTransportPath === 'function') {
        this.registry.noteTransportPath(currentConnection.id, 'direct');
      }
      const stateChanged = !cooldownSkip && stateChangeSignature(previous) !== stateChangeSignature(current);
      this.onProbeResult({
        actor: 'automatic_discovery',
        trigger,
        previous: previous ? { ...previous } : null,
        current,
        previous_enabled: previousConnection?.enabled ?? null,
        current_enabled: currentConnection?.enabled ?? null,
        state_changed: stateChanged,
      });
      if (currentConnection) {
        this.statusByRoute.set(key, current);
        // Only a real probe becomes the baseline for the next comparison.
        if (!cooldownSkip) this.observedStatusByRoute.set(key, current);
        if (current.lan_readiness) {
          this.captureLanReadiness(current.id, current.remote_url, current.lan_readiness);
        }
      }
    }
    for (const key of this.statusByRoute.keys()) {
      if (!currentByRoute.has(key)) {
        this.statusByRoute.delete(key);
        this.observedStatusByRoute.delete(key);
        this.workbenchOfflineStreaks.delete(key);
      }
    }
    if (changes.added.length > 0 || changes.updated.length > 0 || changes.removed.length > 0) {
      const byId = new Map(knownConnections.map((connection) => [connection.id, connection]));
      const afterById = new Map(currentConnections.map((connection) => [connection.id, connection]));
      const auditChanges = {
        added: changes.added.map((connection) => ({
          previous: null,
          current: connectionAuditView(afterById.get(connection.id) || connection),
          reason_code: reasonForConnection(discovered.statuses || [], afterById.get(connection.id) || connection),
        })),
        updated: changes.updated.map((connection) => ({
          previous: connectionAuditView(byId.get(connection.id)),
          current: connectionAuditView(afterById.get(connection.id) || connection),
          reason_code: reasonForConnection(discovered.statuses || [], afterById.get(connection.id) || connection),
        })),
        removed: changes.removed.map((connection) => ({
          previous: connectionAuditView(byId.get(connection.id) || connection),
          current: null,
          reason_code: 'absent_from_authenticated_discovery',
        })),
      };
      this.onChange({ ...changes, auditChanges, discovered, trigger });
    }
    return { ...changes, discovered, probed };
  }

  manualRecheck({ connectionId = '' } = {}) {
    return this.refresh({
      trigger: 'manual',
      manualProbe: true,
      manualProbeConnectionId: String(connectionId || '').trim(),
    });
  }

  start() {
    if (!this.enabled || this.timer) return false;
    const run = () => {
      this.refresh({ trigger: 'interval' }).catch((error) => this.onError(error));
    };
    run();
    this.timer = setInterval(run, this.intervalMs);
    this.timer.unref?.();
    return true;
  }

  stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }
}
