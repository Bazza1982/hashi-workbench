import { observeRefresh } from './refreshDiagnostics.js';

const signalBudgets = new WeakMap();
// Resilience wrappers check before committing a native header/body result;
// lifecycle events and JS deadline timers may be delivered later on mobile.
export function checkpointBackgroundRequest(signal) { signalBudgets.get(signal)?.(); }

const DEFAULT_TIMEOUT_MS = 30_000;
const BODY_READERS = ['json', 'text', 'arrayBuffer', 'blob', 'formData', 'bytes'];
export const BACKGROUND_REQUEST_EXPIRED = 'workbench_background_request_expired';

function expiredError() {
  return Object.assign(new Error(BACKGROUND_REQUEST_EXPIRED), {
    name: 'TimeoutError', code: BACKGROUND_REQUEST_EXPIRED,
  });
}

function abortError(signal) {
  return signal.reason || Object.assign(new Error('background_request_aborted'), { name: 'AbortError' });
}

// Expiry cancels the rest of one read batch, not its long-lived poller.
// This prevents an old multi-Agent sweep from launching more stale reads while
// the existing foreground catch-up is waiting for the batch to finish.
export function createBackgroundReadBatch(parentSignal) {
  const controller = new AbortController();
  const forward = () => controller.abort(abortError(parentSignal));
  parentSignal?.addEventListener('abort', forward, { once: true });
  if (parentSignal?.aborted) forward();
  return {
    signal: controller.signal,
    cancelExpired(error) {
      if (error?.code !== BACKGROUND_REQUEST_EXPIRED) return false;
      controller.abort(error);
      return true;
    },
    close() { parentSignal?.removeEventListener('abort', forward); },
  };
}

/**
 * One end-to-end budget per metadata request, including queue and body reads.
 * One shared, one-shot deadline timer; no idle watchdog or transport replay.
 * Wall-clock expiry is also checked on lifecycle return, because mobile
 * suspension may stop both timers and native fetch/abort callbacks.
 */
export class BackgroundRequestBudgets {
  constructor({ environment = globalThis, now = () => Date.now(), timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    this.environment = environment;
    this.now = now;
    this.timeoutMs = timeoutMs;
    this.entries = new Set();
    this.timer = null;
    this.timerAt = null;
    this.expiring = false;
    this.recover = () => {
      if (environment.document?.visibilityState !== 'hidden') this.expire();
    };
    this.listenerCleanups = [];
    this.listen();
  }

  listen() {
    const environment = this.environment;
    if (this.document === environment.document) return;
    for (const cleanup of this.listenerCleanups) cleanup();
    this.listenerCleanups = [];
    this.document = environment.document;
    for (const [target, event] of [
      [this.document, 'visibilitychange'], [this.document, 'resume'],
      [environment, 'pageshow'], [environment, 'online'],
    ]) {
      const add = target?.addEventListener?.bind(target);
      const remove = target?.removeEventListener?.bind(target);
      add?.(event, this.recover);
      this.listenerCleanups.push(() => remove?.(event, this.recover));
    }
  }

  open(externalSignal, context = {}) {
    this.listen();
    const startedAt = this.now();
    const controller = new AbortController();
    const cleanups = [];
    const entry = {
      signal: controller.signal,
      deadline: startedAt + this.timeoutMs,
      context, startedAt,
      done: false,
      cancel: reason => { controller.abort(reason); entry.finish(); },
      addCleanup: cleanup => { if (entry.done) cleanup(); else cleanups.push(cleanup); },
      link: signal => {
        signalBudgets.set(signal, () => this.expire());
        entry.addCleanup(() => signalBudgets.delete(signal));
      },
      finish: () => {
        if (entry.done) return;
        entry.done = true;
        for (const cleanup of cleanups) cleanup();
        this.entries.delete(entry);
        this.arm();
      },
      run: operation => {
        this.expire();
        if (controller.signal.aborted) return Promise.reject(abortError(controller.signal));
        return new Promise((resolve, reject) => {
          let settled = false;
          const finish = (fn, value) => {
            if (settled) return;
            settled = true;
            controller.signal.removeEventListener('abort', onAbort);
            fn(value);
          };
          const onAbort = () => finish(reject, abortError(controller.signal));
          controller.signal.addEventListener('abort', onAbort, { once: true });
          let result;
          try { result = operation(); }
          catch (error) { finish(reject, error); return; }
          Promise.resolve(result).then(value => {
            this.expire();
            if (controller.signal.aborted) finish(reject, abortError(controller.signal));
            else finish(resolve, value);
          }, error => finish(reject, error));
        });
      },
      response: response => {
        if (!response || typeof response.json !== 'function') { entry.finish(); return response; }
        for (const property of BODY_READERS) {
          const reader = response[property];
          if (typeof reader !== 'function') continue;
          Object.defineProperty(response, property, { configurable: true, writable: true,
            value: (...args) => entry.run(() => reader.apply(response, args)).finally(entry.finish) });
        }
        return response;
      },
    };
    this.entries.add(entry);
    entry.link(controller.signal);
    if (externalSignal) {
      const cancel = () => entry.cancel(abortError(externalSignal));
      externalSignal.addEventListener('abort', cancel, { once: true });
      entry.addCleanup(() => externalSignal.removeEventListener('abort', cancel));
      if (externalSignal.aborted) cancel();
    }
    this.arm();
    return entry;
  }

  expire() {
    if (this.expiring || !this.entries.size) return;
    const now = this.now();
    if (this.timerAt !== null && this.timerAt > now) return;
    this.expiring = true;
    try {
      for (const entry of [...this.entries]) {
        if (entry.deadline <= now) {
          observeRefresh('network.request_expired', { ...entry.context,
            duration_ms: Math.max(0, now - entry.startedAt), exception_type: 'TimeoutError' });
          entry.cancel(expiredError());
        }
      }
    } finally { this.expiring = false; this.arm(); }
  }

  arm() {
    if (this.expiring) return;
    const deadline = Math.min(...[...this.entries].map(entry => entry.deadline));
    if (this.timer !== null && deadline === this.timerAt) return;
    if (this.timer !== null) this.environment.clearTimeout(this.timer);
    this.timer = null;
    this.timerAt = null;
    if (!Number.isFinite(deadline)) return;
    this.timerAt = deadline;
    this.timer = this.environment.setTimeout(() => {
      this.timer = null;
      this.timerAt = null;
      this.expire();
    }, Math.max(1, deadline - this.now()));
    this.timer?.unref?.();
  }

  dispose() {
    for (const entry of [...this.entries]) entry.cancel(Object.assign(
      new Error('background_scheduler_disposed'), { name: 'AbortError' }));
    for (const cleanup of this.listenerCleanups) cleanup();
    this.listenerCleanups = [];
  }
}
