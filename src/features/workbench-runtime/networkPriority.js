import { attachNetworkDiagnostic, createNetworkDiagnostic, diagnosticNow, observeRefresh } from './refreshDiagnostics.js';
import { BackgroundRequestBudgets } from './backgroundRequestBudget.js';

const FOREGROUND_PREEMPTION = 'workbench_foreground_preemption';

function preemptionError() {
  const error = new Error(FOREGROUND_PREEMPTION);
  error.code = FOREGROUND_PREEMPTION;
  return error;
}

function canResumeBackgroundRead(input, init = {}) {
  // A consumed Request body or a write has no safe replay proof.
  const reusableTarget = typeof input === 'string' || input instanceof URL;
  const method = String(init.method || input?.method || 'GET').toUpperCase();
  return reusableTarget && (method === 'GET' || method === 'HEAD') && init.body == null;
}

function combineSignals(controller, externalSignal) {
  const forward = () => controller.abort(externalSignal.reason);
  if (externalSignal.aborted) forward();
  else externalSignal.addEventListener('abort', forward, { once: true });
  return { signal: controller.signal,
    cleanup: () => externalSignal.removeEventListener('abort', forward) };
}

/**
 * Foreground conversation reads never enter the background queue. Starting
 * one pauses an interruptible background transfer and transparently resumes
 * it afterwards, preventing prewarm, unread sync, or diagnostics from owning
 * the browser's last connection when a conversation is clicked.
 */
export class RequestPriorityScheduler {
  constructor(fetchImpl = (...args) => globalThis.fetch(...args), options = {}) {
    this.fetchImpl = fetchImpl;
    this.foregroundCount = 0;
    this.backgroundQueue = [];
    this.runningBackground = new Set();
    this.maxBackgroundConcurrency = Math.max(1, Number(options.maxBackgroundConcurrency) || 1);
    this.budgets = new BackgroundRequestBudgets(options);
  }

  dispose() { this.budgets.dispose(); }

  async foreground(input, init = {}, fetchImpl = this.fetchImpl) {
    const trace = createNetworkDiagnostic(input, init, 'foreground');
    const started = diagnosticNow();
    const fetchInit = { ...init, priority: 'high' };
    attachNetworkDiagnostic(fetchInit, trace);
    this.foregroundCount += 1;
    // Yield reusable reads only. A write or consumed Request must never be
    // automatically replayed because its outcome may already have committed.
    for (const task of [...this.runningBackground]) {
      if (task.replayableRead && task.controller && !task.controller.signal.aborted) {
        task.preempted = true;
        task.controller.abort(preemptionError());
      }
    }
    try {
      observeRefresh('network.queue_dispatched', { ...trace, queue_wait_ms: 0 });
      const response = await fetchImpl(input, fetchInit);
      observeRefresh('network.priority_completed', { ...trace, status: response.status,
        duration_ms: Math.max(0, diagnosticNow() - started) });
      return response;
    } finally {
      this.foregroundCount = Math.max(0, this.foregroundCount - 1);
      this.pump();
    }
  }

  background(input, init = {}, fetchImpl = this.fetchImpl) {
    return new Promise((resolve, reject) => {
      const trace = createNetworkDiagnostic(input, init, 'background');
      const budget = this.budgets.open(init.signal || input?.signal, trace);
      const fail = error => { budget.finish(); reject(error); };
      const task = {
        input, init, fetchImpl, resolve, reject: fail, budget, controller: null, preempted: false,
        trace, queuedAt: diagnosticNow(), attempts: 0, replayableRead: canResumeBackgroundRead(input, init),
      };
      task.cancelQueued = () => {
        const index = this.backgroundQueue.indexOf(task);
        if (index < 0) return;
        this.backgroundQueue.splice(index, 1);
        fail(budget.signal.reason);
        this.pump();
      };
      budget.addCleanup(() => budget.signal.removeEventListener('abort', task.cancelQueued));
      if (budget.signal.aborted) { fail(budget.signal.reason); return; }
      budget.signal.addEventListener('abort', task.cancelQueued);
      this.backgroundQueue.push(task);
      const blocking = this.runningBackground.values().next().value || null;
      if (this.foregroundCount || this.runningBackground.size >= this.maxBackgroundConcurrency) {
        observeRefresh('network.queue_waiting', {
          ...task.trace, queue_depth: this.backgroundQueue.length, foreground_count: this.foregroundCount,
          blocking_operation_id: blocking?.trace.operation_id || null,
          blocking_duration_ms: blocking ? Math.max(0, diagnosticNow() - blocking.runningAt) : 0,
        });
      }
      this.pump();
    });
  }

  pump() {
    this.budgets.expire();
    while (!this.foregroundCount && this.runningBackground.size < this.maxBackgroundConcurrency && this.backgroundQueue.length) {
      const task = this.backgroundQueue.shift();
      task.budget.signal.removeEventListener('abort', task.cancelQueued);
      if (task.budget.signal.aborted) { task.reject(task.budget.signal.reason); continue; }
      this.startBackgroundTask(task);
    }
  }

  startBackgroundTask(task) {
    const controller = new AbortController();
    const attempt = Symbol('background-attempt');
    task.attempt = attempt;
    task.controller = controller;
    task.preempted = false;
    task.runningAt = diagnosticNow();
    task.attempts += 1;
    this.runningBackground.add(task);
    const { signal, cleanup } = combineSignals(controller, task.budget.signal);
    task.budget.link(signal);
    task.budget.addCleanup(cleanup);
    task.detached = false;
    const detach = () => {
      if (task.detached) return;
      task.detached = true;
      observeRefresh(task.preempted ? 'network.queue_preempted' : 'network.queue_aborted', {
        ...task.trace, attempt: task.attempts,
        duration_ms: Math.max(0, diagnosticNow() - task.runningAt),
      });
      this.runningBackground.delete(task);
      cleanup();
      if (task.preempted && !task.budget.signal.aborted) {
        task.controller = null;
        task.preempted = false;
        task.queuedAt = diagnosticNow();
        task.budget.signal.addEventListener('abort', task.cancelQueued, { once: true });
        this.backgroundQueue.unshift(task);
      } else {
        task.reject(signal.reason || new Error('background_request_aborted'));
      }
      this.pump();
    };
    signal.addEventListener('abort', detach, { once: true });
    if (signal.aborted) {
      detach();
      return;
    }
    Promise.resolve()
      .then(() => {
        if (task.attempt !== attempt || task.detached) return undefined;
        task.runningAt = diagnosticNow();
        const queueWait = Math.max(0, task.runningAt - task.queuedAt);
        const fetchInit = { ...task.init, signal, priority: 'low' };
        attachNetworkDiagnostic(fetchInit, task.trace);
        observeRefresh('network.queue_dispatched', { ...task.trace,
          attempt: task.attempts, queue_wait_ms: queueWait, duration_ms: queueWait });
        return task.budget.run(() => task.fetchImpl(task.input, fetchInit));
      })
      .then((value) => {
        if (task.attempt === attempt && !task.detached) {
          observeRefresh('network.priority_completed', { ...task.trace, status: value?.status,
            attempt: task.attempts, duration_ms: Math.max(0, diagnosticNow() - task.runningAt) });
          task.resolve(task.budget.response(value));
        }
      })
      .catch((error) => {
        if (task.attempt === attempt && !task.detached) task.reject(error);
      })
      .finally(() => {
        if (task.attempt !== attempt) return;
        signal.removeEventListener('abort', detach);
        if (task.detached) return;
        task.detached = true;
        this.runningBackground.delete(task);
        this.pump();
      });
  }
}

const scheduler = new RequestPriorityScheduler();

function captureFetch(fetchImpl) {
  if (typeof fetchImpl === 'function') return fetchImpl;
  const current = globalThis.fetch;
  return typeof current === 'function' ? current.bind(globalThis) : undefined;
}

export function foregroundFetch(input, init, fetchImpl) {
  return scheduler.foreground(input, init, captureFetch(fetchImpl));
}

export function backgroundFetch(input, init, fetchImpl) {
  return scheduler.background(input, init, captureFetch(fetchImpl));
}

export function isForegroundPreemption(error) {
  return error?.code === FOREGROUND_PREEMPTION || error?.message === FOREGROUND_PREEMPTION;
}
