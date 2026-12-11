function defaultNow() {
  return globalThis.performance?.now?.() ?? Date.now();
}

/** A small external clock so duration ticks never update the Workbench root. */
export function createCallDurationClock({ environment = globalThis, now = defaultNow } = {}) {
  let baseSeconds = 0;
  let anchoredAt = now();
  let active = false;
  let terminal = false;
  let shownSeconds = 0;
  let timer = null;
  let awaitingVisibleAnchor = false;
  const listeners = new Set();

  const read = () => {
    if (!active || terminal) return Math.max(0, Math.floor(baseSeconds));
    return Math.max(0, Math.floor(baseSeconds + Math.max(0, now() - anchoredAt) / 1000));
  };
  const publish = () => {
    const next = read();
    if (next === shownSeconds) return;
    shownSeconds = next;
    for (const listener of listeners) listener();
  };
  const visible = () => environment.document?.visibilityState !== 'hidden';
  const stopTimer = () => {
    if (timer !== null) environment.clearInterval?.(timer);
    timer = null;
  };
  const syncTimer = () => {
    if (!listeners.size || !active || terminal || awaitingVisibleAnchor || !visible()) { stopTimer(); return; }
    if (timer === null) timer = environment.setInterval?.(publish, 1000) ?? null;
  };
  const visibilityChanged = () => {
    if (active && !terminal) awaitingVisibleAnchor = true;
    syncTimer();
  };

  return {
    update(seconds, options = {}) {
      if (options.reset) baseSeconds = 0;
      if (seconds !== null && seconds !== undefined && seconds !== ''
          && Number.isFinite(Number(seconds)) && Number(seconds) >= 0) {
        baseSeconds = Number(seconds);
        anchoredAt = now();
        awaitingVisibleAnchor = false;
      } else if (options.active === false && active) {
        baseSeconds = read();
        anchoredAt = now();
      }
      if (typeof options.active === 'boolean') active = options.active;
      if (typeof options.terminal === 'boolean') terminal = options.terminal;
      const next = read();
      if (next !== shownSeconds || options.reset) {
        shownSeconds = next;
        for (const listener of listeners) listener();
      }
      syncTimer();
    },
    getSnapshot() { return shownSeconds; },
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) environment.document?.addEventListener?.('visibilitychange', visibilityChanged);
      publish();
      syncTimer();
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          stopTimer();
          environment.document?.removeEventListener?.('visibilitychange', visibilityChanged);
        }
      };
    },
    close() {
      stopTimer();
      environment.document?.removeEventListener?.('visibilitychange', visibilityChanged);
      listeners.clear();
    },
  };
}
