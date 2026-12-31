import { diagnosticNow, observeRefresh } from './refreshDiagnostics.js';

let pollSequence = 0;

// Display refreshes may sleep while hidden; message reception keeps its cursor
// moving. Both schedule after completion so a slow endpoint never overlaps.
export function startVisiblePolling(callback, interval, { immediate = false, environment = globalThis } = {}) {
  return startVisibleTaskPolling(callback, interval, { immediate, environment });
}

// A phone whose screen is off gains nothing from a 1.5–5s reception cadence:
// the same tick wakes the radio and the JS timer for information SSE already
// delivers. Background reception runs at a fifth of the foreground cadence,
// never faster than this floor, and the visibility change catches up at once.
export const MESSAGE_BACKGROUND_MIN_INTERVAL_MS = 30_000;
export const MESSAGE_BACKGROUND_INTERVAL_FACTOR = 5;

/** The cadence a hidden page polls reception at. While the SSE stream is down
 *  polling is the only way a message arrives, so the active cadence is kept
 *  rather than slowed. */
export function backgroundReceptionInterval(activeInterval, sseConnected = true) {
  const active = Math.max(1000, typeof activeInterval === 'function' ? activeInterval() : activeInterval);
  return sseConnected
    ? Math.max(MESSAGE_BACKGROUND_MIN_INTERVAL_MS, active * MESSAGE_BACKGROUND_INTERVAL_FACTOR)
    : active;
}

export function startMessagePolling(callback, interval, options = {}) {
  const activeInterval = () => Math.max(1000, typeof interval === 'function' ? interval() : interval);
  const backgroundInterval = () => backgroundReceptionInterval(activeInterval());
  return startVisibleTaskPolling(callback, interval, {
    immediate: false, backgroundInterval, ...options, receiveInBackground: true,
  });
}

/**
 * One request at a time. Display work pauses hidden; opted-in reception uses
 * the background cadence. Page departure/freeze still suspends both, with one
 * catch-up on return. A foreground or online event reconciles reception now.
 */
export function startVisibleTaskPolling(callback, interval, {
  environment = globalThis, immediate = true, receiveInBackground = false,
  backgroundInterval = interval, label = null,
} = {}) {
  let timer = null, closed = false, paused = true, pageHidden = false, frozen = false;
  let inFlight = false, refreshPending = false;
  let inFlightStarted = 0;
  const pollerId = `poll-${++pollSequence}`;
  const hidden = () => environment.document?.visibilityState === 'hidden';
  const report = (event, details = {}) => observeRefresh(`refresh.${event}`, {
    poller_id: pollerId, poller: label || (receiveInBackground ? 'reception' : 'display'),
    receive_in_background: receiveInBackground, hidden: hidden(), page_hidden: pageHidden, frozen,
    ...details,
  });
  let lastHidden = hidden();
  const suspended = () => pageHidden || frozen || (!receiveInBackground && hidden());
  const stopTimer = () => {
    if (timer !== null) environment.clearTimeout(timer);
    timer = null;
  };
  const schedule = () => {
    if (closed || paused || suspended()) return;
    const timing = receiveInBackground && hidden() ? backgroundInterval : interval;
    const delay = typeof timing === 'function' ? timing() : timing;
    const expected = diagnosticNow() + delay;
    timer = environment.setTimeout(() => {
      timer = null;
      const late = Math.max(0, diagnosticNow() - expected);
      if (late >= 1000) report('poll_late', { duration_ms: late, scheduled_delay_ms: delay });
      void tick();
    }, delay);
  };
  const tick = async (resumed = false) => {
    if (closed || paused || suspended()) return;
    if (inFlight) {
      refreshPending ||= resumed;
      report('poll_waiting', { resumed, duration_ms: Math.max(0, diagnosticNow() - inFlightStarted) });
      return;
    }
    inFlight = true;
    inFlightStarted = diagnosticNow();
    try { await callback(resumed); } catch {
      // Callers own read failures and their backoff.
    } finally {
      report('poll_completed', { resumed, duration_ms: Math.max(0, diagnosticNow() - inFlightStarted) });
      inFlight = false;
      if (closed || paused || suspended()) return;
      if (refreshPending) { refreshPending = false; void tick(true); }
      else schedule();
    }
  };
  const pause = () => {
    if (!paused) report('poll_paused', { in_flight: inFlight, closed });
    paused = true; refreshPending = false; stopTimer();
  };
  const resume = (refresh = true) => {
    if (closed || suspended()) { pause(); return; }
    if (!paused) return;
    paused = false;
    report('poll_resumed', { in_flight: inFlight, immediate: refresh });
    if (refresh) void tick(true);
    else schedule();
  };
  const reconcile = () => {
    if (closed || suspended()) return;
    paused = false;
    stopTimer();
    void tick(true);
  };
  const visibility = () => {
    const nowHidden = hidden();
    if (nowHidden === lastHidden) return;
    lastHidden = nowHidden;
    if (!receiveInBackground) {
      if (suspended()) pause(); else resume();
      return;
    }
    if (suspended()) { pause(); return; }
    stopTimer();
    if (!nowHidden) reconcile();
    else if (!inFlight) schedule();
  };
  const pagehide = () => { pageHidden = true; pause(); };
  const pageshow = () => { pageHidden = false; frozen = false; resume(); };
  const freeze = () => { frozen = true; pause(); };
  const thaw = () => { frozen = false; resume(); };
  environment.document?.addEventListener?.('visibilitychange', visibility);
  environment.document?.addEventListener?.('freeze', freeze);
  environment.document?.addEventListener?.('resume', thaw);
  environment.addEventListener?.('pagehide', pagehide);
  environment.addEventListener?.('pageshow', pageshow);
  if (receiveInBackground) environment.addEventListener?.('online', reconcile);
  resume(immediate);
  return () => {
    closed = true; pause();
    environment.document?.removeEventListener?.('visibilitychange', visibility);
    environment.document?.removeEventListener?.('freeze', freeze);
    environment.document?.removeEventListener?.('resume', thaw);
    environment.removeEventListener?.('pagehide', pagehide);
    environment.removeEventListener?.('pageshow', pageshow);
    if (receiveInBackground) environment.removeEventListener?.('online', reconcile);
  };
}
