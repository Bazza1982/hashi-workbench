import { buildHashiAuthHeaders } from './hashi_gateway_auth.js';

const DEFAULT_RECONNECT_BASE_MS = 1_500;
const DEFAULT_RECONNECT_MAX_MS = 30_000;
const INACTIVE_RECONNECT_BASE_MS = 10_000;
// The HASHI upstream sends a `ready` frame immediately after connect and a
// keepalive comment every 25s (max 60s). These bounds detect a never-ready
// endpoint and a silently stalled stream without adding extra traffic.
const HEADERS_TIMEOUT_MS = 15_000;
const READY_TIMEOUT_MS = 15_000;
const STALL_TIMEOUT_MS = 90_000;
// Older HASHI backends without the stream endpoint are remembered so we stop
// hammering them. A one-shot slow re-probe recovers automatically after the
// backend is upgraded; any liveness-active signal also clears the mark.
const UNSUPPORTED_REPROBE_MS = 300_000;
// A relay-only instance has no direct endpoint of its own: its connection URL
// is the local Remote's egress. The relay envelope is request/response, not a
// stream, so the upstream SSE subscription stays explicitly disabled and the
// boundary is reported instead of subscribing to the local instance.
const EXCHANGE_STREAM_BOUNDARY = 'exchange_relay_stream_unsupported';
const STREAM_PATH = '/workbench/v1/proxy/api/v2/frontend/events/stream';
const DIRECT_STREAM_PATH = '/api/v2/frontend/events/stream';
const INSTANCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function connectionKey(connection, legacyBaseUrl) {
  if (connection?.id && connection?.remote_url) {
    return `${connection.id}|${connection.remote_url}`;
  }
  if (legacyBaseUrl) return `legacy|${legacyBaseUrl}`;
  return '';
}

function validInstanceId(value) {
  const normalized = String(value || '').trim();
  return INSTANCE_ID_PATTERN.test(normalized) ? normalized : null;
}

/**
 * Maintains a single upstream SSE subscription from Workbench BFF to the
 * active HASHI instance (direct or via HASHI Remote proxy) and fans out
 * lightweight invalidation signals onto the existing browser `/api/workbench/events`
 * SSE bus. A connection only counts as `connected` after the upstream `ready`
 * frame with the expected instance identity is validated; HTTP 200 alone is
 * never treated as a working stream. Gracefully degrades to `'unsupported'`
 * for older HASHI backends and re-probes them slowly so an upgrade recovers.
 */
export class HashiSseBridge {
  constructor({
    registry,
    events,
    fetchImpl = null,
    fromInstance = 'WORKBENCH',
    legacyApiBaseUrl = '',
    onHashiLiveness = null,
    onStateChange = null,
    onSessionChange = null,
    debugLog = null,
    reconnectBaseMs = DEFAULT_RECONNECT_BASE_MS,
    reconnectMaxMs = DEFAULT_RECONNECT_MAX_MS,
    headersTimeoutMs = HEADERS_TIMEOUT_MS,
    readyTimeoutMs = READY_TIMEOUT_MS,
    stallTimeoutMs = STALL_TIMEOUT_MS,
    unsupportedReprobeMs = UNSUPPORTED_REPROBE_MS,
    relayStreamSupported = false,
  } = {}) {
    this.registry = registry;
    this.events = events;
    this.fetchImpl = typeof fetchImpl === 'function' ? fetchImpl : null;
    this.fromInstance = String(fromInstance || 'WORKBENCH').trim().toUpperCase();
    this.legacyApiBaseUrl = String(legacyApiBaseUrl || '').trim().replace(/\/+$/u, '');
    this.onHashiLiveness = typeof onHashiLiveness === 'function' ? onHashiLiveness : null;
    this.onStateChange = typeof onStateChange === 'function' ? onStateChange : null;
    this.onSessionChange = typeof onSessionChange === 'function' ? onSessionChange : null;
    this.debugLog = debugLog;
    this.reconnectBaseMs = Math.max(50, Number(reconnectBaseMs) || DEFAULT_RECONNECT_BASE_MS);
    this.reconnectMaxMs = Math.max(this.reconnectBaseMs, Number(reconnectMaxMs) || DEFAULT_RECONNECT_MAX_MS);
    this.headersTimeoutMs = Math.max(100, Number(headersTimeoutMs) || HEADERS_TIMEOUT_MS);
    this.readyTimeoutMs = Math.max(100, Number(readyTimeoutMs) || READY_TIMEOUT_MS);
    this.stallTimeoutMs = Math.max(100, Number(stallTimeoutMs) || STALL_TIMEOUT_MS);
    this.unsupportedReprobeMs = Math.max(100, Number(unsupportedReprobeMs) || UNSUPPORTED_REPROBE_MS);

    this.running = false;
    this.generation = 0;
    this.controller = null;
    this.retryTimer = null;
    this.unsupportedTimer = null;
    this.failureCount = 0;
    this.currentKey = '';
    this.currentConnectionId = null;
    this.unsupportedKeys = new Set();
    this.hasConnectedOnce = false;
    this.state = 'disconnected';
    this.stateReason = '';
    this.stateTransport = '';
    this.relayStreamSupported = relayStreamSupported === true;
  }

  publicState() {
    return {
      state: this.state,
      connection_id: this.currentConnectionId,
      supported: this.state !== 'unsupported',
      ...(this.stateReason ? { reason: this.stateReason } : {}),
      ...(this.stateTransport ? { transport: this.stateTransport } : {}),
    };
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.syncActiveConnection({ force: true });
  }

  stop() {
    this.running = false;
    this.generation += 1;
    this.#clearRetry();
    this.#clearUnsupportedTimer();
    this.#abortStream();
    this.#setState('disconnected', null);
  }

  notifyConnectionActive(connectionId = null) {
    if (!this.running) return;
    if (this.state === 'unsupported') {
      // Fresh evidence that the backend is reachable again (upgrade or
      // recovery). Clear the unsupported mark and reconnect immediately so an
      // upgraded HASHI can never stay permanently unsupported.
      this.unsupportedKeys.clear();
      this.#clearUnsupportedTimer();
      this.failureCount = 0;
      this.#clearRetry();
      this.syncActiveConnection({ force: true });
      return;
    }
    if (connectionId && this.currentConnectionId && String(connectionId).toLowerCase() !== this.currentConnectionId) {
      return;
    }
    if (this.state === 'connected' || this.state === 'connecting') return;
    this.failureCount = 0;
    this.#clearRetry();
    this.syncActiveConnection({ force: true });
  }

  syncActiveConnection({ force = false } = {}) {
    if (!this.running) return;
    let active = null;
    try {
      active = this.registry?.active?.() || null;
    } catch {
      active = null;
    }
    const nextKey = connectionKey(active, this.legacyApiBaseUrl);
    if (!force && nextKey === this.currentKey && (this.controller || this.retryTimer || this.state === 'unsupported')) {
      return;
    }
    this.generation += 1;
    const myGeneration = this.generation;
    this.#clearRetry();
    this.#abortStream();
    this.currentKey = nextKey;
    this.currentConnectionId = active?.id || (this.legacyApiBaseUrl ? 'default' : null);
    this.failureCount = 0;

    if (!nextKey) {
      this.#setState('disconnected', null);
      return;
    }
    if (active?.transport === 'exchange' && !this.relayStreamSupported) {
      this.#setState('unsupported', this.currentConnectionId, {
        reason: EXCHANGE_STREAM_BOUNDARY, transport: 'exchange',
      });
      return;
    }
    if (this.unsupportedKeys.has(nextKey)) {
      this.#setState('unsupported', this.currentConnectionId);
      return;
    }
    void this.#connectLoop(myGeneration, active, nextKey);
  }

  #clearRetry() {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  #clearUnsupportedTimer() {
    if (this.unsupportedTimer !== null) {
      clearTimeout(this.unsupportedTimer);
      this.unsupportedTimer = null;
    }
  }

  #abortStream() {
    if (this.controller) {
      try { this.controller.abort(); } catch { /* ignore */ }
      this.controller = null;
    }
  }

  #setState(nextState, connectionId = this.currentConnectionId, extra = {}) {
    const nextReason = typeof extra.reason === 'string' ? extra.reason : '';
    const nextTransport = typeof extra.transport === 'string' ? extra.transport : '';
    const changed = this.state !== nextState
      || this.currentConnectionId !== connectionId
      || this.stateReason !== nextReason
      || this.stateTransport !== nextTransport;
    this.state = nextState;
    this.currentConnectionId = connectionId;
    this.stateReason = nextReason;
    this.stateTransport = nextTransport;
    if (!changed) return;
    const payload = {
      type: 'hashi.sse_state',
      connection_id: connectionId,
      state: nextState,
      supported: nextState !== 'unsupported',
      ...(nextReason ? { reason: nextReason } : {}),
      ...(nextTransport ? { transport: nextTransport } : {}),
      ...extra,
    };
    this.#safePublish(payload, 'sse_state');
    try { this.onStateChange?.(payload); } catch { /* ignore */ }
  }

  #safePublish(payload, label) {
    try {
      this.events?.publish?.(payload);
    } catch (error) {
      // A single rejected event must never break the upstream stream or the
      // reconnect state machine. Record and continue.
      this.debugLog?.record?.(`hashi.sse_bridge.publish_rejected.${label}`, {
        connection_id: this.currentConnectionId,
        error: String(error?.message || error).slice(0, 200),
      }, { severity: 'warning' });
    }
  }

  #markUnsupported(key) {
    this.unsupportedKeys.add(key);
    this.#setState('unsupported', this.currentConnectionId);
    this.#clearUnsupportedTimer();
    this.unsupportedTimer = setTimeout(() => {
      this.unsupportedTimer = null;
      if (!this.running) return;
      this.unsupportedKeys.delete(key);
      this.debugLog?.record?.('hashi.sse_bridge.unsupported_reprobe', {
        connection_id: this.currentConnectionId,
      }, { severity: 'info' });
      this.syncActiveConnection({ force: true });
    }, this.unsupportedReprobeMs);
    this.unsupportedTimer.unref?.();
  }

  #scheduleReconnect(myGeneration, active, key, { inactive = false } = {}) {
    if (!this.running || myGeneration !== this.generation) return;
    this.#clearRetry();
    const base = inactive
      ? Math.max(this.reconnectBaseMs, INACTIVE_RECONNECT_BASE_MS)
      : this.reconnectBaseMs;
    const delay = Math.min(this.reconnectMaxMs, base * (2 ** Math.min(this.failureCount, 4)));
    this.failureCount += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.running || myGeneration !== this.generation) return;
      void this.#connectLoop(myGeneration, active, key);
    }, delay);
    this.retryTimer.unref?.();
  }

  async #connectLoop(myGeneration, active, key) {
    if (!this.running || myGeneration !== this.generation) return;
    if (active?.transport === 'exchange' && !this.relayStreamSupported) {
      this.#setState('unsupported', this.currentConnectionId, {
        reason: EXCHANGE_STREAM_BOUNDARY, transport: 'exchange',
      });
      return;
    }
    const fetchFn = this.fetchImpl || globalThis.fetch;
    if (typeof fetchFn !== 'function') {
      this.#setState('disconnected', this.currentConnectionId);
      return;
    }

    let url = '';
    const headers = { Accept: 'text/event-stream' };
    if (active?.remote_url) {
      const token = this.registry?.sharedToken?.() || '';
      if (!token) {
        this.#setState('disconnected', active.id);
        this.#scheduleReconnect(myGeneration, active, key);
        return;
      }
      url = `${active.remote_url}${STREAM_PATH}`;
      Object.assign(headers, buildHashiAuthHeaders({
        sharedToken: token,
        method: 'GET',
        target: STREAM_PATH,
        fromInstance: this.fromInstance,
        body: Buffer.alloc(0),
      }));
    } else if (this.legacyApiBaseUrl) {
      url = `${this.legacyApiBaseUrl}${DIRECT_STREAM_PATH}`;
    } else {
      this.#setState('disconnected', null);
      return;
    }

    this.#setState('connecting', this.currentConnectionId);
    const controller = new AbortController();
    this.controller = controller;
    // A peer that accepts the socket but never answers must not hold the bridge
    // in `connecting` for ever. Bound only the headers phase; once headers
    // arrive the stream has its own ready and stall bounds.
    let headersTimedOut = false;
    const headersTimer = setTimeout(() => {
      headersTimedOut = true;
      controller.abort();
    }, this.headersTimeoutMs);
    headersTimer.unref?.();

    try {
      const response = await fetchFn(url, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: controller.signal,
      });
      clearTimeout(headersTimer);
      if (!this.running || myGeneration !== this.generation) return;

      if ([404, 405, 501].includes(response.status)) {
        this.#markUnsupported(key);
        return;
      }

      if (response.status === 503) {
        const bodyTimer = setTimeout(() => controller.abort(), this.headersTimeoutMs);
        bodyTimer.unref?.();
        const body = await response.json().catch(() => null).finally(() => clearTimeout(bodyTimer));
        if (!this.running || myGeneration !== this.generation) return;
        const isInactive = body && body.remote_alive === true
          && ['inactive', 'starting'].includes(String(body.hashi_status || '').toLowerCase());
        if (isInactive && active && this.onHashiLiveness) {
          this.onHashiLiveness({
            connection: active,
            status: 503,
            hashiStatus: String(body.hashi_status).toLowerCase(),
            workbenchOnline: false,
            canStartHashi: typeof body.can_start === 'boolean' ? body.can_start : null,
            reasonCode: String(body.reason_code || 'hashi_inactive'),
          });
        }
        this.#setState(isInactive ? 'inactive' : 'disconnected', this.currentConnectionId);
        this.#scheduleReconnect(myGeneration, active, key, { inactive: Boolean(isInactive) });
        return;
      }

      if (!response.ok || !response.body) {
        this.#setState('disconnected', this.currentConnectionId);
        this.#scheduleReconnect(myGeneration, active, key);
        return;
      }

      // HTTP 200 does not mean SSE connected. The upstream must actually be an
      // event stream and must validate a `ready` frame with the right instance
      // identity before we announce `connected` and slow down browser polling.
      const contentType = String(response.headers?.get?.('content-type') || '')
        .split(';')[0].trim().toLowerCase();
      if (contentType !== 'text/event-stream') {
        this.debugLog?.record?.('hashi.sse_bridge.bad_content_type', {
          connection_id: this.currentConnectionId,
          content_type: contentType.slice(0, 80),
        }, { severity: 'warning' });
        try { await response.body.cancel(); } catch { /* ignore */ }
        this.#setState('disconnected', this.currentConnectionId);
        this.#scheduleReconnect(myGeneration, active, key);
        return;
      }

      // For Remote connections the expected identity is the selected
      // connection id and every ready frame must match it exactly; for the
      // legacy direct-API path the URL is fixed and there is no connection
      // record, so any well-formed instance id is accepted (still
      // format-validated). expectedInstanceId === null marks that legacy mode.
      const expectedInstanceId = active ? String(active.id).toLowerCase() : null;
      const outcome = await this.#consumeSseStream({
        body: response.body,
        myGeneration,
        connectionId: this.currentConnectionId,
        expectedInstanceId,
        controller,
        onReady: () => {
          if (!this.running || myGeneration !== this.generation) return;
          this.failureCount = 0;
          const resumed = this.hasConnectedOnce;
          this.hasConnectedOnce = true;
          this.#setState('connected', this.currentConnectionId, { resumed });
          if (active && this.onHashiLiveness) {
            this.onHashiLiveness({
              connection: active,
              status: 200,
              hashiStatus: 'active',
              workbenchOnline: true,
              canStartHashi: null,
              reasonCode: 'authenticated_gateway_ready',
            });
          }
        },
      });
      if (outcome !== 'ready') {
        this.debugLog?.record?.('hashi.sse_bridge.ready_failed', {
          connection_id: this.currentConnectionId,
          reason: outcome,
        }, { severity: 'warning' });
      }
    } catch (error) {
      if (headersTimedOut) {
        // A missing response is a temporary communication failure, never proof
        // that the Remote cannot stream: keep the stream state retryable.
        this.debugLog?.record?.('hashi.sse_bridge.headers_timeout', {
          connection_id: this.currentConnectionId,
          timeout_ms: this.headersTimeoutMs,
        }, { severity: 'warning' });
      } else {
        if (controller.signal.aborted || !this.running || myGeneration !== this.generation) return;
        this.debugLog?.record?.('hashi.sse_bridge.error', {
          connection_id: this.currentConnectionId,
          error: String(error?.message || error).slice(0, 200),
        }, { severity: 'warning' });
      }
    } finally {
      clearTimeout(headersTimer);
      if (this.controller === controller) this.controller = null;
    }

    if (!this.running || myGeneration !== this.generation) return;
    if (this.state !== 'unsupported' && this.state !== 'inactive') {
      this.#setState('disconnected', this.currentConnectionId);
    }
    this.#scheduleReconnect(myGeneration, active, key);
  }

  async #consumeSseStream({
    body,
    myGeneration,
    connectionId,
    expectedInstanceId,
    controller,
    onReady,
  }) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let eventName = 'message';
    let dataLines = [];
    let readyValidated = false;
    let readyTimedOut = false;
    let stallTimedOut = false;
    let readyRejected = null;
    let readyTimer = null;
    let stallTimer = null;

    const clearTimers = () => {
      if (readyTimer !== null) { clearTimeout(readyTimer); readyTimer = null; }
      if (stallTimer !== null) { clearTimeout(stallTimer); stallTimer = null; }
    };
    const abortUpstream = () => {
      try { controller.abort(); } catch { /* ignore */ }
    };

    readyTimer = setTimeout(() => {
      readyTimedOut = true;
      abortUpstream();
    }, this.readyTimeoutMs);
    readyTimer.unref?.();

    const flushFrame = () => {
      if (dataLines.length === 0) {
        eventName = 'message';
        return;
      }
      const rawData = dataLines.join('\n');
      const currentEvent = eventName;
      eventName = 'message';
      dataLines = [];
      let parsed = null;
      try { parsed = JSON.parse(rawData); } catch { return; }
      if (!parsed || typeof parsed !== 'object') return;

      if (currentEvent === 'ready') {
        if (readyValidated) return;
        const instanceId = validInstanceId(parsed.instance_id);
        if (parsed.ok === true && instanceId
            && (expectedInstanceId === null || instanceId.toLowerCase() === expectedInstanceId)) {
          readyValidated = true;
          if (readyTimer !== null) { clearTimeout(readyTimer); readyTimer = null; }
          onReady?.();
          stallTimer = setTimeout(() => {
            stallTimedOut = true;
            abortUpstream();
          }, this.stallTimeoutMs);
          stallTimer.unref?.();
        } else {
          // Wrong instance (or invalid ready payload): never apply its events
          // and never announce connected.
          readyTimedOut = false;
          readyRejected = 'instance_mismatch';
          abortUpstream();
        }
        return;
      }

      if (currentEvent !== 'change') return;
      if (!readyValidated) {
        // A change frame before a valid ready frame is not a trustworthy
        // stream; require the identity handshake first.
        readyRejected = 'change_before_ready';
        abortUpstream();
        return;
      }
      const agentId = String(parsed.agent_id || '').trim().toLowerCase();
      const kind = String(parsed.kind || '').trim();
      if (!agentId || !kind) return;
      const payload = {
        type: 'hashi.session_change',
        connection_id: connectionId,
        agent_id: agentId,
        kind,
      };
      const sessionId = String(parsed.session_id || '').trim();
      if (sessionId) payload.session_id = sessionId;
      if (parsed.run_id) payload.run_id = String(parsed.run_id);
      if (parsed.seq !== undefined && parsed.seq !== null) payload.seq = Number(parsed.seq) || 0;
      if (parsed.ts !== undefined && parsed.ts !== null) payload.ts = parsed.ts;
      // Invalidate the preview cooldown before the browser can react to the
      // invalidation frame; otherwise the first poll may still see the old 5s
      // window and return the stale preview.
      try { this.onSessionChange?.(payload); } catch (error) {
        this.debugLog?.record?.('hashi.session_change.callback_failed', {
          exception_type: error?.constructor?.name || 'Error',
        }, { severity: 'warning' });
      }
      this.#safePublish(payload, 'session_change');
    };

    try {
      while (this.running && myGeneration === this.generation) {
        const { value, done } = await reader.read();
        if (done) break;
        // Mid-iteration fence: a chunk that arrived just around a connection
        // switch must never be applied to the new instance.
        if (!this.running || myGeneration !== this.generation) break;
        buffer += decoder.decode(value, { stream: true });
        if (stallTimer !== null) {
          clearTimeout(stallTimer);
          stallTimer = setTimeout(() => {
            stallTimedOut = true;
            abortUpstream();
          }, this.stallTimeoutMs);
          stallTimer.unref?.();
        }
        let newlineIndex;
        while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newlineIndex).replace(/\r$/u, '');
          buffer = buffer.slice(newlineIndex + 1);
          if (!line) {
            flushFrame();
          } else if (line.startsWith(':')) {
            // Keepalive comment — ignore.
          } else if (line.startsWith('event:')) {
            eventName = line.slice(6).trim() || 'message';
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
        if (readyValidated === false && readyTimedOut) break;
        if (stallTimedOut) break;
      }
    } catch (error) {
      if (readyRejected) {
        clearTimers();
        return readyRejected;
      }
      if (readyValidated === false && readyTimedOut) {
        clearTimers();
        return 'ready_timeout';
      }
      if (stallTimedOut) {
        clearTimers();
        return 'stall_timeout';
      }
      if (controller.signal.aborted || !this.running || myGeneration !== this.generation) {
        clearTimers();
        return 'aborted';
      }
      clearTimers();
      return 'error';
    } finally {
      clearTimers();
      try { await reader.cancel(); } catch { /* ignore */ }
      try { reader.releaseLock(); } catch { /* ignore */ }
    }

    if (!readyValidated) {
      if (readyRejected) return readyRejected;
      return readyTimedOut ? 'ready_timeout' : 'ready_missing';
    }
    return 'ready';
  }
}
