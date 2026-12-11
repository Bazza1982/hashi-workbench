import { responseAuthenticationRequired } from './responseJson.js';
import { emitDebugUiEvent } from '../../uiObservability.js';
import { checkpointBackgroundRequest } from './backgroundRequestBudget.js';
import { createBrowserCorrelationId } from '../../browserId.js';
import { fingerprintText } from '../../../shared/chat_draft_contract.js';

export const DEFAULT_CONNECTION_GRACE_MS = 15_000;
export const MAX_CONNECTION_GRACE_MS = 300_000;
export const CONNECTION_GRACE_STORAGE_KEY = 'hashi-workbench-connection-grace-ms';

export function boundedConnectionGraceMs(value, fallback = DEFAULT_CONNECTION_GRACE_MS) {
  if (value === null || value === undefined || value === '') return fallback;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(0, Math.min(MAX_CONNECTION_GRACE_MS, Math.round(numeric)));
}

export function nextConnectionState(previous = {}, { ok, at = Date.now(), graceMs = DEFAULT_CONNECTION_GRACE_MS } = {}) {
  const boundedGrace = boundedConnectionGraceMs(graceMs);
  if (ok) return { status: 'online', lastOkAt: at, failureStartedAt: null, sinceMs: 0 };
  const lastOkAt = Number.isFinite(previous.lastOkAt) ? previous.lastOkAt : null;
  if (lastOkAt === null) {
    return { status: 'offline', lastOkAt: null, failureStartedAt: previous.failureStartedAt ?? at, sinceMs: 0 };
  }
  const failureStartedAt = Number.isFinite(previous.failureStartedAt) ? previous.failureStartedAt : at;
  const sinceMs = Math.max(0, at - failureStartedAt);
  return {
    status: sinceMs < boundedGrace ? 'degraded' : 'offline',
    lastOkAt,
    failureStartedAt,
    sinceMs,
  };
}

export function connectionRetryDelay(failureCount) {
  const count = Math.max(1, Math.floor(Number(failureCount) || 1));
  if (count <= 1) return 2_000;
  if (count === 2) return 5_000;
  if (count === 3) return 15_000;
  return 30_000;
}

// Message delivery must catch up promptly when a restarting Agent returns.
// Keep instance-wide and non-delivery endpoint backoff independent.
function endpointRetryDelay(pathname, failureCount) {
  const delay = connectionRetryDelay(failureCount);
  return /^\/api\/transcript\/[^/]+\/poll$/.test(pathname) ? Math.min(delay, 5_000) : delay;
}

function diagnostic(event, details = {}) {
  try { emitDebugUiEvent(`connection.${event}`, details); }
  catch { /* diagnostics must never break transport */ }
}

function responseFromJson(payload, status = 200, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });
}

function apiUrl(input, origin) {
  try {
    const raw = typeof input === 'string' || input instanceof URL ? input : input?.url;
    if (!raw) return null;
    const url = new URL(raw, origin);
    if (origin && url.origin !== origin) return null;
    if (!url.pathname.startsWith('/api/')) return null;
    return url;
  } catch { return null; }
}

function requestMethod(input, init) {
  return String(init?.method || input?.method || 'GET').toUpperCase();
}

function cloneReplayInput(input, init) {
  if (typeof Request !== 'undefined' && input instanceof Request) {
    try { return { input: input.clone(), init: undefined }; }
    catch { return null; }
  }
  return { input, init: init ? { ...init } : undefined };
}

function requestSignal(input, init) {
  if (init?.signal) return init.signal;
  if (typeof Request !== 'undefined' && input instanceof Request) return input.signal;
  return null;
}

function requestWasCancelled(error, signal) {
  return signal?.aborted === true || error?.name === 'AbortError' || error?.code === 'ABORT_ERR';
}

function cancelledRequestError() {
  return Object.assign(new Error('request_cancelled'), { name: 'AbortError', code: 'ABORT_ERR' });
}

function runUntilCancelled(operation, signal) {
  checkpointBackgroundRequest(signal);
  if (!signal) return Promise.resolve().then(operation);
  if (signal.aborted) return Promise.reject(cancelledRequestError());
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener?.('abort', onAbort);
      callback(value);
    };
    const onAbort = () => finish(reject, cancelledRequestError());
    signal.addEventListener?.('abort', onAbort, { once: true });
    Promise.resolve().then(() => {
      checkpointBackgroundRequest(signal);
      if (signal.aborted) throw cancelledRequestError();
      return operation();
    }).then(
      value => {
        try { checkpointBackgroundRequest(signal); finish(resolve, value); }
        catch (error) { finish(reject, error); }
      },
      error => finish(reject, error),
    );
  });
}

function supportsQueuedChatReplay(init) {
  // The controller's ordinary message protocol uses mutable FormData and owns
  // queued-result receipts. Voice uploads have a separate validator and no
  // queue-result consumer, so they must never enter this replay path.
  const body = init?.body;
  if (!body || typeof body.get !== 'function' || typeof body.append !== 'function') return false;
  try { return String(body.get('media_type') || '').trim().toLowerCase() !== 'voice'; }
  catch { return false; }
}

function queuedChatResultScope(replay, fallbackConnectionId = '') {
  const body = replay?.init?.body;
  const field = (name) => {
    try { return String(body?.get?.(name) || ''); }
    catch { return ''; }
  };
  const header = (name) => {
    try {
      const source = replay?.init?.headers || replay?.input?.headers;
      return String(new Headers(source).get(name) || '');
    } catch { return ''; }
  };
  const rawGeneration = field('session_context_generation');
  const numericGeneration = /^\d+$/u.test(rawGeneration) ? Number(rawGeneration) : null;
  return {
    connection_id: header('x-workbench-connection-id') || String(fallbackConnectionId || ''),
    connection_scope: header('x-workbench-connection-scope'),
    agent_id: field('agentId'),
    session_id: field('session_id'),
    context_generation: Number.isSafeInteger(numericGeneration) ? numericGeneration : null,
    source_message_id: field('source_message_id'),
  };
}

function parseRequestActivity(pathname) {
  const match = /^\/api\/agents\/([^/]+)\/requests\/([^/]+)\/activity$/.exec(pathname);
  return match ? { agentId: decodeURIComponent(match[1]), requestId: decodeURIComponent(match[2]) } : null;
}

function runtimeReadScope(pathname) {
  if (['/api/system', '/api/config', '/api/runtime-summary', '/api/sessions'].includes(pathname)) return 'instance';
  if (/^\/api\/agents\/[^/]+\/overview$/.test(pathname)
      || /^\/api\/transcript\/[^/]+(?:\/poll)?$/.test(pathname)
      || parseRequestActivity(pathname)) return 'agent';
  return null;
}

const ENDPOINT_PAGINATION_PARAMS = new Set([
  'offset',
  'cursor',
  'after',
  'before',
  'message_cursor',
]);

export function endpointCircuitKey(method, url, connectionGeneration = 0) {
  const scopeParams = [];
  for (const [key, value] of url.searchParams.entries()) {
    if (ENDPOINT_PAGINATION_PARAMS.has(key)) continue;
    scopeParams.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
  }
  scopeParams.sort();
  const search = scopeParams.join('&');
  const resource = `${method}:${url.pathname}${search ? `?${search}` : ''}`;
  return connectionGeneration ? `g${connectionGeneration}:${resource}` : resource;
}

function transcriptPollFallback(url) {
  const match = /^\/api\/transcript\/([^/]+)\/poll$/.exec(url.pathname);
  if (!match) return null;
  const offset = Number(url.searchParams.get('offset'));
  return responseFromJson({
    ok: true, messages: [],
    offset: Number.isSafeInteger(offset) && offset >= 0 ? offset : 0,
    degraded: true,
  });
}

function activityFallback(url) {
  const identity = parseRequestActivity(url.pathname);
  if (!identity) return null;
  return responseFromJson({
    ok: true, agent_id: identity.agentId, request_id: identity.requestId,
    events: [], terminal: false, degraded: true,
  });
}

function genericCacheKey(url) {
  if (url.pathname === '/api/runtime-summary') return url.pathname;
  if (url.pathname === '/api/sessions' || url.pathname === '/api/backends/catalogue') return url.pathname;
  if (/^\/api\/agents\/[^/]+\/overview$/.test(url.pathname)) {
    const section = url.searchParams.get('section');
    return section === null ? url.pathname : `${url.pathname}?section=${encodeURIComponent(section)}`;
  }
  if (/^\/api\/transcript\/[^/]+$/.test(url.pathname)) return `${url.pathname}?${url.searchParams.toString()}`;
  return null;
}

function cachedResponse(entry) {
  if (!entry) return null;
  return new Response(entry.body, { status: entry.status, headers: entry.headers });
}

function degradedSystemPayload(payload, state) {
  const bridge = payload?.bridge && typeof payload.bridge === 'object' ? payload.bridge : {};
  return { ...payload, bridge: { ...bridge, online: true, degraded: true,
    connection_status: 'degraded', degraded_since_ms: state.sinceMs, last_ok_at: state.lastOkAt } };
}

function offlineSystemPayload(payload, state) {
  const bridge = payload?.bridge && typeof payload.bridge === 'object' ? payload.bridge : {};
  return { ...payload, bridge: { ...bridge, online: false, degraded: false,
    connection_status: 'offline', degraded_since_ms: state.sinceMs, last_ok_at: state.lastOkAt } };
}

function onlineSystemPayload(payload, state) {
  const bridge = payload?.bridge && typeof payload.bridge === 'object' ? payload.bridge : {};
  return { ...payload, bridge: { ...bridge, online: true, degraded: false,
    connection_status: 'online', degraded_since_ms: 0, last_ok_at: state.lastOkAt } };
}

function readConfiguredGraceMs(target, explicit) {
  if (explicit !== undefined && explicit !== null && explicit !== '') return boundedConnectionGraceMs(explicit);
  try {
    const stored = target?.localStorage?.getItem?.(CONNECTION_GRACE_STORAGE_KEY);
    return boundedConnectionGraceMs(stored, DEFAULT_CONNECTION_GRACE_MS);
  } catch { return DEFAULT_CONNECTION_GRACE_MS; }
}

/** Same-origin resilience layer with explicit diagnostics for every fallback decision. */
export function installConnectionGraceFetch({
  target = globalThis,
  fetchImpl,
  now = () => Date.now(),
  graceMs,
  origin = target?.location?.origin || 'http://localhost',
  maxPendingChats = 100,
  maxGenericCacheEntries = 64,
  maxGenericCacheBytes = 8 * 1024 * 1024,
  genericCacheTtlMs = 5 * 60 * 1000,
} = {}) {
  const originalFetch = fetchImpl || target?.fetch?.bind(target);
  if (typeof originalFetch !== 'function') return { uninstall() {}, getState: () => null, pendingCount: () => 0 };
  let configuredGraceMs = readConfiguredGraceMs(target, graceMs);
  let state = { status: 'offline', lastOkAt: null, failureStartedAt: null, sinceMs: 0 };
  let failureCount = 0;
  let nextRetryAt = 0;
  let activeConnectionId = '';
  let activeConnectionScope = '';
  let connectionGeneration = 0;
  let serverConnectionEpoch = null;
  let serverRuntimeRunId = '';
  let lastSystemPayload = null;
  let lastConfigPayload = null;
  const agentFailureStarted = new Map();
  const genericCache = new Map();
  let genericCacheBytes = 0;
  const endpointFailures = new Map();
  const pendingChats = [];
  let flushing = false;
  // Pending sends own a recovery wake-up; idle refresh profiles stay unchanged.
  const setRecoveryTimeout = (target?.setTimeout || globalThis.setTimeout).bind(target);
  const clearRecoveryTimeout = (target?.clearTimeout || globalThis.clearTimeout).bind(target);
  let recoveryTimer = null;
  let recoveryAbort = null;
  let recoveryInFlight = false;
  let disposed = false;
  const stopRecoveryTimer = () => {
    if (recoveryTimer !== null) clearRecoveryTimeout(recoveryTimer);
    recoveryTimer = null;
  };
  const cancelPendingRecovery = () => {
    stopRecoveryTimer();
    recoveryAbort?.abort();
  };
  const schedulePendingRecovery = () => {
    if (disposed || !pendingChats.length || flushing || recoveryInFlight || state.status === 'online') return;
    stopRecoveryTimer();
    recoveryTimer = setRecoveryTimeout(recoverPendingChats, Math.max(1, nextRetryAt - now()));
    recoveryTimer?.unref?.();
  };
  const recoverPendingChats = async () => {
    recoveryTimer = null;
    if (disposed || !pendingChats.length || flushing || recoveryInFlight || state.status === 'online') return;
    if (now() < nextRetryAt) { schedulePendingRecovery(); return; }
    recoveryInFlight = true;
    const generation = connectionGeneration;
    const controller = new AbortController();
    recoveryAbort = controller;
    const isCurrent = () => !disposed && !controller.signal.aborted
      && generation === connectionGeneration && pendingChats.length > 0;
    try {
      diagnostic('queue_recovery_probe', { pending_count: pendingChats.length });
      const { response, payload } = await runUntilCancelled(async () => {
        const response = await originalFetch('/api/system', {
          cache: 'no-store', signal: controller.signal,
        });
        let payload;
        try { payload = await response.clone().json(); } catch { payload = null; }
        return { response, payload };
      }, controller.signal);
      if (isCurrent()) serveSystemResponse(response, payload);
    } catch (error) {
      if (isCurrent()) markFailure('queued_chat_recovery_probe_failed', {
        exception_type: error?.constructor?.name || 'Error',
      });
    } finally {
      recoveryAbort = null;
      recoveryInFlight = false;
      schedulePendingRecovery();
    }
  };
  const publishQueuedResult = (detail) => {
    try {
      const EventType = target?.CustomEvent || globalThis.CustomEvent;
      if (typeof target?.dispatchEvent === 'function' && typeof EventType === 'function') {
        target.dispatchEvent(new EventType('hashi:queued-chat-result', { detail }));
      }
    } catch { /* projection must not change queue delivery */ }
  };
  const publishPendingResult = (entry, detail) => publishQueuedResult({
    ...detail,
    scope: entry.resultScope,
  });

  const removePendingAt = (index) => {
    if (index < 0 || index >= pendingChats.length) return null;
    const [entry] = pendingChats.splice(index, 1);
    if (!pendingChats.length) cancelPendingRecovery();
    entry?.abortSignal?.removeEventListener?.('abort', entry.abortListener);
    return entry || null;
  };

  const removePendingEntry = (entry) => removePendingAt(pendingChats.indexOf(entry));

  const cancelPendingEntry = (entry, reason = 'request_cancelled') => {
    if (!removePendingEntry(entry)) return false;
    diagnostic('queue_discarded', {
      queue_id: entry.queueId,
      reason,
      queued_ms: Math.max(0, now() - entry.queuedAt),
      pending_count: pendingChats.length,
    });
    // Local cancellation ends Workbench's ownership of the replay. It does
    // not prove whether an earlier network attempt reached the server.
    publishPendingResult(entry, {
      queue_id: entry.queueId,
      status: 0,
      ok: false,
      delivery: {
        ok: false,
        accepted: null,
        outcome_known: false,
        error_code: 'queued_chat_cancelled',
      },
    });
    return true;
  };

  diagnostic('grace_configured', {
    configured_grace_ms: configuredGraceMs,
    config_source: graceMs !== undefined && graceMs !== null && graceMs !== '' ? 'explicit' : 'storage_or_default',
    max_pending_count: maxPendingChats,
  });

  const logTransition = (previous, next, reason) => {
    if (previous.status === next.status) return;
    diagnostic('state_changed', {
      previous_state: previous.status,
      state: next.status,
      reason,
      degraded_since_ms: next.sinceMs,
      last_ok_at_ms: next.lastOkAt,
      failure_count: failureCount,
      pending_count: pendingChats.length,
    });
  };

  const markFailure = (reason = 'transport_failure', extra = {}) => {
    const at = now();
    const previous = state;
    state = { ...nextConnectionState(state, { ok: false, at, graceMs: configuredGraceMs }),
      ...(previous.authenticationRequired ? { status: 'offline', authenticationRequired: true } : {}) };
    failureCount += 1;
    const retryDelay = connectionRetryDelay(failureCount);
    nextRetryAt = at + retryDelay;
    logTransition(previous, state, reason);
    diagnostic('retry_scheduled', {
      reason,
      failure_count: failureCount,
      retry_delay_ms: retryDelay,
      next_retry_at_ms: nextRetryAt,
      state: state.status,
      ...extra,
    });
    schedulePendingRecovery();
    return state;
  };

  const markHealthy = (reason = 'system_probe_ok') => {
    cancelPendingRecovery();
    const at = now();
    const previous = state;
    state = nextConnectionState(state, { ok: true, at, graceMs: configuredGraceMs });
    failureCount = 0;
    nextRetryAt = 0;
    if (previous.authenticationRequired) target?.dispatchEvent?.(new (target.CustomEvent || globalThis.CustomEvent)('hashi:authentication-status', { detail: { required: false } }));
    logTransition(previous, state, reason);
    if (previous.status !== 'online') diagnostic('recovered', {
      reason,
      outage_ms: previous.failureStartedAt == null ? 0 : Math.max(0, at - previous.failureStartedAt),
      pending_count: pendingChats.length,
    });
    return state;
  };

  const rememberGeneric = async (url, response, signal, generation) => {
    const key = genericCacheKey(url);
    if (!key || !response.ok) return;
    try {
      const clone = response.clone();
      const body = await runUntilCancelled(() => clone.text(), signal);
      if (signal?.aborted) return;
      if (generation !== connectionGeneration) return;
      const bytes = body.length * 2;
      const previous = genericCache.get(key);
      if (previous) genericCacheBytes -= previous.bytes || 0;
      genericCache.delete(key);
      genericCache.set(key, {
        body,
        status: clone.status,
        headers: Object.fromEntries(clone.headers.entries()),
        bytes,
        storedAt: now(),
      });
      genericCacheBytes += bytes;
      while (genericCache.size > Math.max(0, maxGenericCacheEntries)
          || genericCacheBytes > Math.max(0, maxGenericCacheBytes)) {
        const oldestKey = genericCache.keys().next().value;
        if (oldestKey === undefined) break;
        const evicted = genericCache.get(oldestKey);
        genericCache.delete(oldestKey);
        genericCacheBytes -= evicted?.bytes || 0;
        diagnostic('cache_evicted', { cache_key: oldestKey, bytes: evicted?.bytes || 0 });
      }
      diagnostic('cache_updated', { path: url.pathname, cache_key: key, status: clone.status, bytes: body.length });
    } catch (error) {
      if (!signal?.aborted) diagnostic('cache_update_failed', { path: url.pathname, exception_type: error?.constructor?.name || 'Error' });
    }
  };

  const fallbackFor = (url) => {
    const transcript = transcriptPollFallback(url);
    if (transcript) return { response: transcript, source: 'synthetic_transcript_poll' };
    const activity = activityFallback(url);
    if (activity) return { response: activity, source: 'synthetic_activity_poll' };
    const key = genericCacheKey(url);
    const entry = key ? genericCache.get(key) : null;
    if (entry && now() - entry.storedAt > Math.max(0, genericCacheTtlMs)) {
      genericCache.delete(key);
      genericCacheBytes -= entry.bytes || 0;
      diagnostic('cache_expired', { cache_key: key, age_ms: now() - entry.storedAt });
      return null;
    }
    if (entry) {
      genericCache.delete(key);
      genericCache.set(key, entry);
    }
    const response = cachedResponse(entry);
    return response ? { response, source: 'memory_cache', cacheKey: key } : null;
  };

  const serveFallback = (url, fallback, reason) => {
    if (!fallback) return null;
    diagnostic('fallback_served', {
      path: url.pathname,
      source: fallback.source,
      cache_key: fallback.cacheKey || '',
      reason,
      state: state.status,
      degraded_since_ms: state.sinceMs,
    });
    return fallback.response;
  };

  const captureChatConnection = (input, init) => {
    const scope = queuedChatResultScope({ input, init }, activeConnectionId);
    return {
      id: scope.connection_id || activeConnectionId,
      scope: scope.connection_scope || activeConnectionScope,
      generation: connectionGeneration,
    };
  };

  const chatConnectionIsCurrent = (connection) => (
    connection.generation === connectionGeneration
    && (!connection.id || !activeConnectionId || connection.id === activeConnectionId)
    && (!connection.scope || !activeConnectionScope || connection.scope === activeConnectionScope)
  );

  const unknownChatConnectionOutcome = () => responseFromJson({
    ok: false,
    queued: false,
    accepted: null,
    outcome_known: false,
    error_code: 'chat_connection_changed',
  }, 503);

  const discardConnectionMismatches = () => {
    for (let index = pendingChats.length - 1; index >= 0; index -= 1) {
      const entry = pendingChats[index];
      if (chatConnectionIsCurrent(entry.connection)) continue;
      removePendingAt(index);
      diagnostic('queue_discarded', {
        queue_id: entry.queueId,
        reason: 'connection_changed',
        queued_connection_id: entry.connectionId,
        active_connection_id: activeConnectionId,
        queued_ms: Math.max(0, now() - entry.queuedAt),
        pending_count: pendingChats.length,
      });
      // Changing the selected backend ends Workbench's replay ownership, but
      // cannot prove whether a previous attempt reached the former backend.
      publishPendingResult(entry, {
        queue_id: entry.queueId,
        status: 0,
        ok: false,
        delivery: {
          ok: false,
          accepted: null,
          outcome_known: false,
          error_code: 'queued_chat_connection_changed',
        },
      });
    }
  };

  const observeActiveConnection = (hashi, runtimeRunId = '') => {
    if (!hashi || !Object.hasOwn(hashi, 'active_connection')) return false;
    const incomingId = String(hashi.active_connection || '');
    const record = Array.isArray(hashi.connections)
      ? hashi.connections.find(item => String(item?.id || '') === incomingId) : null;
    const incomingScope = typeof record?.remote_url === 'string'
      ? fingerprintText(record.remote_url)
      : (incomingId === activeConnectionId ? activeConnectionScope : '');
    const incomingEpoch = Number.isSafeInteger(hashi.connection_epoch) && hashi.connection_epoch >= 0
      ? hashi.connection_epoch : null;
    const incomingRunId = String(runtimeRunId || '');
    const runtimeChanged = Boolean(incomingRunId && serverRuntimeRunId && incomingRunId !== serverRuntimeRunId);
    if (!runtimeChanged && incomingEpoch !== null && serverConnectionEpoch !== null
        && incomingEpoch < serverConnectionEpoch) return false;
    const changed = runtimeChanged || incomingId !== activeConnectionId
      || Boolean(activeConnectionScope && incomingScope && incomingScope !== activeConnectionScope)
      || (incomingEpoch !== null && serverConnectionEpoch !== null && incomingEpoch !== serverConnectionEpoch);
    const previousConnectionId = activeConnectionId;
    activeConnectionId = incomingId;
    activeConnectionScope = incomingScope;
    if (incomingRunId) serverRuntimeRunId = incomingRunId;
    if (incomingEpoch !== null) serverConnectionEpoch = incomingEpoch;
    else if (changed) serverConnectionEpoch = null;
    if (changed) {
      connectionGeneration += 1;
      agentFailureStarted.clear();
      endpointFailures.clear();
      // Fallback/cached payload state is connection-scoped. On an actual
      // backend switch (a previous connection existed) the old instance's data
      // must never trip or be served for the new one. On first establishment
      // there is nothing stale to clear, so the healthy-degradation payload for
      // the just-discovered connection is preserved.
      if (previousConnectionId) {
        genericCache.clear();
        genericCacheBytes = 0;
        lastConfigPayload = null;
        lastSystemPayload = null;
      }
      diagnostic('active_backend_changed', {
        previous_connection_id: previousConnectionId,
        active_connection_id: activeConnectionId,
      });
    }
    // A newly discovered endpoint can disprove an explicit request scope
    // even when no previously observed endpoint was available to compare.
    discardConnectionMismatches();
    return changed;
  };

  const enqueueChatReplay = (replay, connection, reason, extra = {}) => {
    const signal = replay ? requestSignal(replay.input, replay.init) : null;
    if (signal?.aborted) {
      diagnostic('queue_rejected', {
        reason: 'request_cancelled',
        enqueue_reason: reason,
        pending_count: pendingChats.length,
        ...extra,
      });
      return null;
    }
    if (disposed || !chatConnectionIsCurrent(connection)) return null;
    if (replay && pendingChats.length < maxPendingChats) {
      const queueId = createBrowserCorrelationId('queue', { now });
      const entry = {
        ...replay,
        queueId,
        connection,
        connectionId: connection.id,
        resultScope: queuedChatResultScope(replay, connection.id),
        queuedAt: now(),
        attempts: 0,
        abortSignal: signal,
        abortListener: null,
      };
      entry.abortListener = () => cancelPendingEntry(entry, 'request_cancelled');
      pendingChats.push(entry);
      signal?.addEventListener?.('abort', entry.abortListener, { once: true });
      schedulePendingRecovery();
      diagnostic('queue_enqueued', {
        queue_id: queueId,
        active_connection_id: activeConnectionId,
        pending_count: pendingChats.length,
        state: state.status,
        reason,
        ...extra,
      });
      return responseFromJson({ ok: true, queued: true, degraded: true, queue_id: queueId, request_ids: [] }, 202);
    }
    diagnostic('queue_rejected', {
      reason: replay ? 'queue_full' : 'request_not_replayable',
      enqueue_reason: reason,
      pending_count: pendingChats.length,
      max_pending_count: maxPendingChats,
      ...extra,
    });
    return null;
  };

  const flushPending = async () => {
    if (disposed || flushing || state.status !== 'online' || !pendingChats.length) return;
    stopRecoveryTimer();
    flushing = true;
    diagnostic('queue_flush_started', { pending_count: pendingChats.length, active_connection_id: activeConnectionId });
    try {
      discardConnectionMismatches();
      let index = 0;
      while (!disposed && index < pendingChats.length && state.status === 'online') {
        const entry = pendingChats[index];
        if (entry.abortSignal?.aborted) {
          cancelPendingEntry(entry, 'request_cancelled_before_replay');
          continue;
        }
        entry.attempts += 1;
        diagnostic('queue_dispatch_started', {
          queue_id: entry.queueId,
          attempt: entry.attempts,
          queued_ms: Math.max(0, now() - entry.queuedAt),
          pending_count: pendingChats.length,
        });
        try {
          const response = await runUntilCancelled(
            () => originalFetch(entry.input, entry.init),
            entry.abortSignal,
          );
          if (response.ok) {
            let delivery = null;
            try { delivery = await response.clone().json(); } catch { /* validated by the controller */ }
            if (!removePendingEntry(entry)) continue;
            diagnostic('queue_accepted', {
              queue_id: entry.queueId,
              attempt: entry.attempts,
              status: response.status,
              queued_ms: Math.max(0, now() - entry.queuedAt),
              pending_count: pendingChats.length,
            });
            publishPendingResult(entry, { queue_id:entry.queueId, status:response.status, ok:true, delivery });
            continue;
          }
          let delivery = null;
          try { delivery = await response.clone().json(); } catch { /* controller keeps a safe fallback */ }
          if (delivery?.retry_safe !== false
              && (response.status >= 500 || response.status === 408 || response.status === 429)) {
            if (entry.abortSignal?.aborted) {
              cancelPendingEntry(entry, 'request_cancelled_during_replay');
              continue;
            }
            if (!pendingChats.includes(entry)) continue;
            diagnostic('queue_retryable_failure', { queue_id: entry.queueId, attempt: entry.attempts, status: response.status });
            markFailure('queued_chat_retryable_response', { status: response.status });
            break;
          }
          if (!removePendingEntry(entry)) continue;
          diagnostic('queue_rejected', {
            queue_id: entry.queueId,
            attempt: entry.attempts,
            status: response.status,
            reason: delivery?.retry_safe === false ? 'server_forbids_replay' : 'permanent_client_response',
            pending_count: pendingChats.length,
          });
          publishPendingResult(entry, { queue_id:entry.queueId, status:response.status, ok:false, delivery });
        } catch (error) {
          if (requestWasCancelled(error, entry.abortSignal)) {
            cancelPendingEntry(entry, 'request_cancelled_during_replay');
            continue;
          }
          if (!pendingChats.includes(entry)) continue;
          diagnostic('queue_outcome_unknown', {
            queue_id: entry.queueId,
            attempt: entry.attempts,
            exception_type: error?.constructor?.name || 'Error',
          });
          markFailure('queued_chat_transport_error', { exception_type: error?.constructor?.name || 'Error' });
          break;
        }
      }
    } finally {
      flushing = false;
      diagnostic('queue_flush_finished', { pending_count: pendingChats.length, state: state.status });
      schedulePendingRecovery();
    }
  };

  const serveSystemResponse = (response, payload) => {
    if (!response.ok || !payload || payload?.bridge?.online !== true) {
      const next = markFailure('system_probe_unhealthy', { status: response.status });
      if (next.status === 'degraded' && lastSystemPayload) {
        diagnostic('fallback_served', { path: '/api/system', source: 'last_system_payload', reason: 'probe_unhealthy', state: next.status });
        return responseFromJson(degradedSystemPayload(lastSystemPayload, next));
      }
      if (payload) return responseFromJson(offlineSystemPayload(payload, next), response.status || 200);
      return response;
    }
    const next = markHealthy();
    lastSystemPayload = onlineSystemPayload(payload, next);
    void flushPending();
    return responseFromJson(lastSystemPayload, response.status);
  };

  const serveConfig = (payload) => {
    const at = now();
    if (payload?.connectionGraceMs !== undefined && payload?.connectionGraceMs !== null) {
      try {
        const stored = target?.localStorage?.getItem?.(CONNECTION_GRACE_STORAGE_KEY);
        if (stored === null || stored === undefined || stored === '') {
          configuredGraceMs = boundedConnectionGraceMs(payload.connectionGraceMs, configuredGraceMs);
        }
      } catch {
        configuredGraceMs = boundedConnectionGraceMs(payload.connectionGraceMs, configuredGraceMs);
      }
    }
    const changedConnection = observeActiveConnection(payload?.hashi, payload?.runtimeRunId);
    const previousAgents = new Map((lastConfigPayload?.agents || []).map((agent) => [String(agent.id), agent]));
    const agents = (Array.isArray(payload?.agents) ? payload.agents : []).map((agent) => {
      const id = String(agent?.id || '');
      const previous = previousAgents.get(id);
      if (changedConnection || agent?.online === true || previous?.online !== true) {
        if (agent?.online === true) agentFailureStarted.delete(id);
        return agent;
      }
      const started = agentFailureStarted.get(id) ?? at;
      agentFailureStarted.set(id, started);
      if (at - started >= configuredGraceMs) return agent;
      diagnostic('agent_offline_suppressed', { agent_id: id, degraded_since_ms: at - started, configured_grace_ms: configuredGraceMs });
      return { ...agent, online: true, connection_degraded: true };
    });
    const served = { ...payload, agents };
    lastConfigPayload = served;
    return served;
  };

  const offlineConfigPayload = (payload) => ({
    ...payload,
    agents: (Array.isArray(payload?.agents) ? payload.agents : []).map((agent) => ({
      ...agent, online: false, connection_degraded: false,
    })),
  });

  const wrappedFetch = async (input, init) => {
    const url = apiUrl(input, origin);
    if (!url) return originalFetch(input, init);
    const method = requestMethod(input, init);
    const transportSignal = requestSignal(input, init);
    const isChatPost = method === 'POST' && url.pathname === '/api/chat';
    if (!isChatPost && transportSignal?.aborted) throw cancelledRequestError();
    const chatSignal = isChatPost ? requestSignal(input, init) : null;
    const chatConnection = isChatPost ? captureChatConnection(input, init) : null;
    const chatReplay = isChatPost && supportsQueuedChatReplay(init)
      ? cloneReplayInput(input, init) : null;

    // Offline Read controls cached history, not transient chat delivery.
    // Replays keep their original identity and freshness checks.
    if (isChatPost && state.status === 'degraded' && chatReplay) {
      if (!chatConnectionIsCurrent(chatConnection)) return unknownChatConnectionOutcome();
      const queued = enqueueChatReplay(chatReplay, chatConnection, 'connection_already_degraded');
      if (queued) return queued;
    }

    const readScope = method === 'GET' ? runtimeReadScope(url.pathname) : null;
    const isRuntimeRead = readScope !== null;

    // A request belongs to the connection generation captured when it starts.
    // After a backend switch, an in-flight request from the previous instance
    // must never mutate or repopulate the new instance's connection-scoped state.
    const requestGeneration = connectionGeneration;
    const requestIsCurrent = () => connectionGeneration === requestGeneration;

    const endpointKey = isRuntimeRead ? endpointCircuitKey(method, url, connectionGeneration) : '';
    const endpointFailure = endpointKey ? endpointFailures.get(endpointKey) : null;
    if (endpointFailure && now() < endpointFailure.retryAt) {
      diagnostic('endpoint_circuit_open', {
        path: url.pathname, failure_count: endpointFailure.count,
        retry_in_ms: Math.max(0, endpointFailure.retryAt - now()),
      });
      const served = serveFallback(url, fallbackFor(url), 'endpoint_circuit_open');
      if (served) return served;
      return responseFromJson({
        ok: false, degraded: true, error_code: 'endpoint_circuit_open',
        retry_after_ms: Math.max(0, endpointFailure.retryAt - now()),
      }, 503);
    }

    if (isRuntimeRead && state.status !== 'online' && now() < nextRetryAt) {
      state = nextConnectionState(state, { ok: false, at: now(), graceMs: configuredGraceMs });
      diagnostic('poll_skipped', {
        path: url.pathname,
        state: state.status,
        retry_in_ms: Math.max(0, nextRetryAt - now()),
        degraded_since_ms: state.sinceMs,
      });
      if (url.pathname === '/api/system' && lastSystemPayload) {
        diagnostic('fallback_served', { path: url.pathname, source: 'last_system_payload', reason: 'retry_backoff', state: state.status });
        return responseFromJson(state.status === 'degraded'
          ? degradedSystemPayload(lastSystemPayload, state)
          : offlineSystemPayload(lastSystemPayload, state));
      }
      if (url.pathname === '/api/config' && lastConfigPayload) {
        diagnostic('fallback_served', { path: url.pathname, source: 'last_config_payload', reason: 'retry_backoff', state: state.status });
        return responseFromJson(state.status === 'degraded' ? lastConfigPayload : offlineConfigPayload(lastConfigPayload));
      }
      const served = serveFallback(url, fallbackFor(url), 'retry_backoff');
      if (served) return served;
    }

    try {
      const response = isChatPost
        ? await originalFetch(input, init)
        : await runUntilCancelled(() => originalFetch(input, init), transportSignal);
      if (!isChatPost && transportSignal?.aborted) throw cancelledRequestError();

      if (isRuntimeRead && readScope !== 'agent' && await responseAuthenticationRequired(response)) {
        if (!requestIsCurrent()) return response;
        const changed = state.authenticationRequired !== true;
        markFailure('authentication_required', { status: response.status });
        state = { ...state, status: 'offline', authenticationRequired: true };
        const Event = target?.CustomEvent || globalThis.CustomEvent;
        nextRetryAt = now() + 60000;
        schedulePendingRecovery();
        if (changed && Event) target?.dispatchEvent?.(new Event('hashi:authentication-status', { detail: { required: true } }));
        // Authentication responses cannot become an apparently online cache fallback.
        return response;
      }
      if (endpointKey && response.ok) {
        if (!requestIsCurrent()) return response;
        if (endpointFailures.has(endpointKey)) diagnostic('endpoint_circuit_closed', { path: url.pathname });
        endpointFailures.delete(endpointKey);
      }

      if (method === 'GET' && url.pathname === '/api/system') {
        let payload;
        try { payload = await runUntilCancelled(() => response.clone().json(), transportSignal); } catch { payload = null; }
        if (transportSignal?.aborted) throw cancelledRequestError();
        if (!requestIsCurrent()) return response;
        return serveSystemResponse(response, payload);
      }

      if (method === 'GET' && url.pathname === '/api/config' && response.ok) {
        let payload;
        try { payload = await runUntilCancelled(() => response.clone().json(), transportSignal); } catch { payload = null; }
        if (transportSignal?.aborted) throw cancelledRequestError();
        if (!requestIsCurrent()) return response;
        if (payload) return responseFromJson(serveConfig(payload), response.status);
      }

      if (response.ok && (
        (method === 'GET' && url.pathname === '/api/runtime-summary')
        || (method === 'POST' && /^\/api\/hashi\/connections\/[^/]+\/select$/.test(url.pathname))
      )) {
        try {
          const payload = await runUntilCancelled(() => response.clone().json(), transportSignal);
          if (!transportSignal?.aborted && requestIsCurrent()) observeActiveConnection(payload?.hashi || payload, payload?.runtimeRunId);
        } catch { /* a malformed projection cannot update connection identity */ }
        if (transportSignal?.aborted) throw cancelledRequestError();
      }

      if (isChatPost && !response.ok
          && (response.status >= 500 || response.status === 408 || response.status === 429)) {
        if (chatSignal?.aborted) {
          diagnostic('chat_cancelled', { phase: 'retryable_response', status: response.status });
          return response;
        }
        if (!chatConnectionIsCurrent(chatConnection)) return unknownChatConnectionOutcome();
        let failurePayload = null;
        try { failurePayload = await response.clone().json(); } catch { /* retain existing recovery for untyped outages */ }
        if (failurePayload?.retry_safe === false) {
          diagnostic('chat_replay_forbidden', { status: response.status });
          return response;
        }
        if (!chatConnectionIsCurrent(chatConnection)) return unknownChatConnectionOutcome();
        const next = markFailure('chat_retryable_response', { status: response.status });
        if (next.status === 'degraded' && chatReplay) {
          const queued = enqueueChatReplay(chatReplay, chatConnection, 'initial_retryable_response', { status: response.status });
          if (queued) return queued;
        }
      }

      if (isRuntimeRead && !response.ok && (response.status >= 500 || response.status === 408 || response.status === 429)) {
        if (!requestIsCurrent()) return response;
        const count = (endpointFailures.get(endpointKey)?.count || 0) + 1;
        endpointFailures.set(endpointKey, { count, retryAt: now() + endpointRetryDelay(url.pathname, count) });
        if (readScope === 'agent') {
          diagnostic('agent_runtime_read_failed', {
            path: url.pathname,
            status: response.status,
            failure_count: count,
            retry_delay_ms: endpointRetryDelay(url.pathname, count),
          });
          const served = serveFallback(url, fallbackFor(url), 'agent_retryable_response');
          if (served) return served;
          return response;
        }
        const next = markFailure('runtime_read_retryable_response', { path: url.pathname, status: response.status });
        if (next.status === 'degraded') {
          if (url.pathname === '/api/config' && lastConfigPayload) {
            diagnostic('fallback_served', { path: url.pathname, source: 'last_config_payload', reason: 'retryable_response', state: next.status });
            return responseFromJson(lastConfigPayload);
          }
          if (url.pathname === '/api/system' && lastSystemPayload) {
            diagnostic('fallback_served', { path: url.pathname, source: 'last_system_payload', reason: 'retryable_response', state: next.status });
            return responseFromJson(degradedSystemPayload(lastSystemPayload, next));
          }
          const served = serveFallback(url, fallbackFor(url), 'retryable_response');
          if (served) return served;
        }
      }
      if (method === 'GET') void rememberGeneric(url, response, transportSignal, requestGeneration);
      return response;
    } catch (error) {
      if (!isChatPost && requestWasCancelled(error, transportSignal)) throw error;
      if (isChatPost) {
        if (requestWasCancelled(error, chatSignal)) {
          diagnostic('chat_cancelled', {
            phase: 'transport',
            exception_type: error?.constructor?.name || 'Error',
          });
          throw error;
        }
        if (!chatConnectionIsCurrent(chatConnection)) return unknownChatConnectionOutcome();
        const next = markFailure('chat_transport_error', {
          exception_type: error?.constructor?.name || 'Error',
        });
        if (next.status === 'degraded' && chatReplay) {
          const queued = enqueueChatReplay(chatReplay, chatConnection, 'initial_transport_error', {
            exception_type: error?.constructor?.name || 'Error',
          });
          if (queued) return queued;
        }
        throw error;
      }
      if (!isRuntimeRead) throw error;
      if (!requestIsCurrent()) throw error;
      const count = (endpointFailures.get(endpointKey)?.count || 0) + 1;
      endpointFailures.set(endpointKey, { count, retryAt: now() + endpointRetryDelay(url.pathname, count) });
      if (readScope === 'agent') {
        diagnostic('agent_runtime_read_failed', {
          path: url.pathname,
          exception_type: error?.constructor?.name || 'Error',
          failure_count: count,
          retry_delay_ms: endpointRetryDelay(url.pathname, count),
        });
        const served = serveFallback(url, fallbackFor(url), 'agent_transport_error');
        if (served) return served;
        throw error;
      }
      const next = markFailure('runtime_read_transport_error', {
        path: url.pathname,
        exception_type: error?.constructor?.name || 'Error',
      });
      if (next.status === 'degraded') {
        if (url.pathname === '/api/config' && lastConfigPayload) {
          diagnostic('fallback_served', { path: url.pathname, source: 'last_config_payload', reason: 'transport_error', state: next.status });
          return responseFromJson(lastConfigPayload);
        }
        if (url.pathname === '/api/system' && lastSystemPayload) {
          diagnostic('fallback_served', { path: url.pathname, source: 'last_system_payload', reason: 'transport_error', state: next.status });
          return responseFromJson(degradedSystemPayload(lastSystemPayload, next));
        }
        const served = serveFallback(url, fallbackFor(url), 'transport_error');
        if (served) return served;
      }
      throw error;
    }
  };

  const priorFetch = target?.fetch;
  if (target) target.fetch = wrappedFetch;
  return {
    uninstall() {
      disposed = true;
      cancelPendingRecovery();
      if (target?.fetch === wrappedFetch) target.fetch = priorFetch;
      for (const entry of pendingChats) {
        entry.abortSignal?.removeEventListener?.('abort', entry.abortListener);
      }
    },
    getState() {
      return { ...state, graceMs: configuredGraceMs, failureCount, nextRetryAt, activeConnectionId,
        genericCacheEntries: genericCache.size, genericCacheBytes };
    },
    pendingCount() { return pendingChats.length; },
    flushPending,
    fetch: wrappedFetch,
  };
}
