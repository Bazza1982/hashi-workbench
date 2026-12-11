import { emitDebugUiEvent } from '../../uiObservability.js';

const HEARTBEAT_EVENT = 'workbench.keepalive';
const HEARTBEAT_TIMEOUT_MS = 60_000;
const VISIBILITY_REVALIDATE_MS = 30_000;

const subscriptions = new Map();
const attachedHandlers = new Map();
const openListeners = new Set();
const closeListeners = new Set();
let healthyTimer = null;
let eventSource = null;
let opening = null;
let retryTimer = null;
let failureCount = 0;
let authRetryAt = 0;
let generation = 0;
let successfulOpenCount = 0;
let removeRecovery = null;
let lastActivityAt = 0;
let heartbeatWatchdog = null;
let hiddenSince = 0;
// A bfcache restore seen while hidden still owes a rebuild on first visible.
let restorePending = false;

function subscriberCount() {
  let count = 0;
  for (const listeners of subscriptions.values()) count += listeners.size;
  return count;
}
function dispatch(eventName, event) {
  noteStreamActivity();
  for (const listener of subscriptions.get(eventName) || []) {
    try { listener(event); } catch {
      // Advisory invalidation from one feature cannot break other consumers.
    }
  }
}
function sseDiagnostic(event, details = {}) {
  try { emitDebugUiEvent(`sse.client.${event}`, details); }
  catch { /* telemetry never owns the stream */ }
}
function clearHeartbeatWatchdog() {
  if (heartbeatWatchdog !== null) clearTimeout(heartbeatWatchdog);
  heartbeatWatchdog = null;
}
function armHeartbeatWatchdog() {
  clearHeartbeatWatchdog();
  heartbeatWatchdog = setTimeout(() => {
    heartbeatWatchdog = null;
    if (!eventSource) return;
    const silent = Date.now() - lastActivityAt;
    if (silent < HEARTBEAT_TIMEOUT_MS) { armHeartbeatWatchdog(); return; }
    sseDiagnostic('heartbeat_timeout', {
      silent_ms: silent,
      ready_state: eventSource.readyState,
      connection_id: '',
    });
    closeConnection();
    notifyClose('heartbeat_timeout');
    scheduleRetry();
  }, HEARTBEAT_TIMEOUT_MS);
}
function noteStreamActivity() {
  lastActivityAt = Date.now();
  if (eventSource) armHeartbeatWatchdog();
}
function attach(eventName) {
  if (!eventSource || attachedHandlers.has(eventName)) return;
  const handler = event => dispatch(eventName, event);
  attachedHandlers.set(eventName, handler);
  eventSource.addEventListener(eventName, handler);
}
function detach(eventName) {
  const handler = attachedHandlers.get(eventName);
  if (!handler) return;
  eventSource?.removeEventListener?.(eventName, handler);
  attachedHandlers.delete(eventName);
}
function cancelHealthyTimer() {
  if (healthyTimer !== null) clearTimeout(healthyTimer);
  healthyTimer = null;
}
function closeConnection() {
  cancelHealthyTimer();
  clearHeartbeatWatchdog();
  eventSource?.close?.();
  eventSource = null;
  attachedHandlers.clear();
  lastActivityAt = 0;
}
function notifyClose(reason) {
  if (reason !== 'connecting') sseDiagnostic('close', { reason });
  for (const listener of closeListeners) {
    try { listener({ reason }); } catch { /* Recovery is advisory per consumer. */ }
  }
}
function cancelRetry() {
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimer = null;
}
function servesFromLoopback() {
  const host = String(globalThis.location?.hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}
function offlineBrowserBlocksStream() {
  // The event stream is same-origin. Served from loopback it is the local bridge, which a
  // WAN-less box still reaches - never gate that on navigator.onLine. A remote Workbench
  // page is reached over the network, so an offline browser cannot stream from it at all.
  return globalThis.navigator?.onLine === false && !servesFromLoopback();
}
function scheduleRetry() {
  if (!subscriberCount() || retryTimer !== null || authRetryAt || offlineBrowserBlocksStream()) return;
  // Keep receiving background events; do not pause a healthy connection when
  // hidden. The stream is same-origin (served by the local bridge), so a machine
  // without a WAN link can still reach it: retry and let the attempt decide.
  // Gating on navigator.onLine here would never reconnect on a WAN-less box.
  const delay = Math.min(30_000, 1_000 * 2 ** Math.min(failureCount++, 5));
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void ensureConnection();
  }, delay);
}
function installRecovery() {
  if (removeRecovery) return;
  const win = globalThis.window;
  const doc = globalThis.document;
  const online = () => {
    if (!subscriberCount() || opening || Date.now() < authRetryAt) return;
    if (eventSource) {
      const silent = Date.now() - lastActivityAt;
      // A healthy stream keeps the reduced polling cadence. A silent or
      // long-hidden socket is rebuilt instead of trusting readyState alone.
      if (silent < HEARTBEAT_TIMEOUT_MS && doc?.visibilityState !== 'hidden') return;
      sseDiagnostic('zombie_rebuilt', {
        reason: 'online',
        silent_ms: silent,
        hidden_ms: hiddenSince ? Date.now() - hiddenSince : 0,
        ready_state: eventSource.readyState,
      });
      closeConnection();
      notifyClose('online_stale');
    }
    cancelRetry();
    void ensureConnection();
  };
  const visible = () => {
    if (doc?.visibilityState !== 'visible') {
      if (!hiddenSince) hiddenSince = Date.now();
      return;
    }
    const hiddenMs = hiddenSince ? Date.now() - hiddenSince : 0;
    hiddenSince = 0;
    // A bfcache restore that arrived while hidden cannot rebuild then, but the
    // promise it made still stands: the first visible must not trust a socket
    // that came back from a frozen page, however short the hidden period was.
    const restored = restorePending;
    restorePending = false;
    if (eventSource) {
      const silent = Date.now() - lastActivityAt;
      if (restored || hiddenMs >= VISIBILITY_REVALIDATE_MS || silent >= HEARTBEAT_TIMEOUT_MS
          || eventSource.readyState === 0 || eventSource.readyState === 2) {
        sseDiagnostic('zombie_rebuilt', {
          reason: restored ? 'pageshow' : 'visibility',
          hidden_ms: hiddenMs,
          silent_ms: silent,
          ready_state: eventSource.readyState,
        });
        closeConnection();
        notifyClose('visibility_stale');
        // A wake is the one moment a zombie socket is expected. The backoff was
        // earned while the phone slept and says nothing about the network now,
        // so a foreground redraw must not wait out up to 30 s of it.
        cancelRetry();
        void ensureConnection();
        return;
      }
    }
    online();
  };
  const pageshow = (event) => {
    if (!event?.persisted) return;
    // A bfcache restore can arrive without a visibilitychange, and the socket
    // that comes back with the frozen page is stale by definition. Dating
    // hiddenSince here would make hiddenMs ~0 and skip the stale check.
    if (doc?.visibilityState === 'hidden') {
      if (!hiddenSince) hiddenSince = Date.now();
      restorePending = true;
      return;
    }
    if (eventSource) {
      sseDiagnostic('zombie_rebuilt', {
        reason: 'pageshow',
        hidden_ms: hiddenSince ? Date.now() - hiddenSince : 0,
        silent_ms: Date.now() - lastActivityAt,
        ready_state: eventSource.readyState,
      });
      closeConnection();
      notifyClose('pageshow_stale');
    }
    hiddenSince = 0;
    restorePending = false;
    cancelRetry();
    void ensureConnection();
  };
  win?.addEventListener?.('online', online);
  doc?.addEventListener?.('visibilitychange', visible);
  win?.addEventListener?.('pageshow', pageshow);
  removeRecovery = () => {
    win?.removeEventListener?.('online', online);
    doc?.removeEventListener?.('visibilitychange', visible);
    win?.removeEventListener?.('pageshow', pageshow);
    removeRecovery = null;
  };
}
function stopConnection() {
  generation += 1;
  clearHeartbeatWatchdog();
  hiddenSince = 0;
  restorePending = false;
  cancelRetry();
  opening?.controller.abort();
  opening = null;
  closeConnection();
  failureCount = 0;
  authRetryAt = 0;
  successfulOpenCount = 0;
  removeRecovery?.();
  notifyClose('stop');
}
function ensureConnection() {
  if (eventSource || opening || retryTimer !== null || !subscriberCount() || typeof globalThis.EventSource !== 'function'
      || Date.now() < authRetryAt || offlineBrowserBlocksStream()) return opening?.promise;
  cancelRetry();
  authRetryAt = 0;
  const attempt = { controller: new AbortController(), generation };
  opening = attempt;
  const current = () => opening === attempt && generation === attempt.generation && subscriberCount() > 0;
  attempt.promise = (async () => {
    const signal = attempt.controller.signal;
    let onAbort;
    const aborted = new Promise((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    const timeout = setTimeout(() => attempt.controller.abort(new DOMException('event_session_timeout', 'TimeoutError')), 15_000);
    try {
      const response = await Promise.race([
        fetch('/api/workbench/events/session', { cache: 'no-store', credentials: 'same-origin', signal }),
        aborted,
      ]);
      if (!current()) return;
      if (!response?.ok) {
        if ([401,403].includes(response?.status)) {
          // Authentication needs a changed session. No automatic retries;
          // recovery gestures may probe at most once a minute.
          authRetryAt = Date.now() + 60_000;
        }
        throw new Error('workbench_event_session_unavailable');
      }
      const source = new globalThis.EventSource('/api/workbench/events', { withCredentials: true });
      eventSource = source;
      authRetryAt = 0;
      for (const eventName of subscriptions.keys()) attach(eventName);
      source.addEventListener(HEARTBEAT_EVENT, noteStreamActivity);
      noteStreamActivity();
      const sourceGeneration = generation;
      let opened = false;
      let transportHealthy = false;
      source.addEventListener('open', () => {
        if (eventSource !== source || generation !== sourceGeneration || opened) return;
        opened = true;
        transportHealthy = true;
        // A successful session request / constructor says nothing about stream
        // health. Require ten continuous seconds OPEN before resetting backoff.
        cancelHealthyTimer();
        healthyTimer = setTimeout(() => {
          healthyTimer = null;
          if (eventSource === source && generation === sourceGeneration && source.readyState === 1) failureCount = 0;
        }, 10_000);
        noteStreamActivity();
        const details = { reconnected: successfulOpenCount > 0 };
        sseDiagnostic('open', details);
        successfulOpenCount += 1;
        for (const listener of openListeners) {
          try { listener(details); } catch { /* Recovery is advisory per consumer. */ }
        }
      });
      source.addEventListener('error', () => {
        // Native EventSource owns its CONNECTING retries. A permanently closed
        // transport needs a fresh authenticated bootstrap.
        if (eventSource !== source) return;
        sseDiagnostic('error', { ready_state: source.readyState, failure_count: failureCount });
        opened = false;
        cancelHealthyTimer();
        if (source.readyState === 0) {
          // CONNECTING: the browser has lost the push channel while native
          // retries continue. Notify subscribers once that the transport is
          // unhealthy so they restore normal polling cadence, without closing
          // the EventSource or adding a custom reconnect loop.
          if (transportHealthy) {
            transportHealthy = false;
            notifyClose('connecting');
          }
          return;
        }
        if (source.readyState !== 2) return;
        closeConnection();
        notifyClose('error');
        scheduleRetry();
      });
    } catch {
      if (current()) scheduleRetry();
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', onAbort);
      if (opening === attempt) opening = null;
    }
  })();
  return attempt.promise;
}

export function subscribeWorkbenchEvent(eventNames, listener, { onOpen, onClose } = {}) {
  if (typeof listener !== 'function') return () => {};
  const names = [...new Set((Array.isArray(eventNames) ? eventNames : [eventNames])
    .map(String).filter(Boolean))];
  for (const eventName of names) {
    let listeners = subscriptions.get(eventName);
    if (!listeners) { listeners = new Set(); subscriptions.set(eventName, listeners); }
    listeners.add(listener);
    attach(eventName);
  }
  if (typeof onOpen === 'function') openListeners.add(onOpen);
  if (typeof onClose === 'function') closeListeners.add(onClose);
  if (subscriberCount()) installRecovery();
  void ensureConnection();
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    openListeners.delete(onOpen);
    closeListeners.delete(onClose);
    for (const eventName of names) {
      const listeners = subscriptions.get(eventName);
      listeners?.delete(listener);
      if (!listeners?.size) { subscriptions.delete(eventName); detach(eventName); }
    }
    if (!subscriberCount()) stopConnection();
  };
}
export function resetWorkbenchEventHubForTests() {
  subscriptions.clear();
  openListeners.clear();
  closeListeners.clear();
  stopConnection();
}
if (import.meta.hot) import.meta.hot.dispose(() => resetWorkbenchEventHubForTests());
