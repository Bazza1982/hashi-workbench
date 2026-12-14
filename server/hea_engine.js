/**
 * HEA v1 engine: bounded feed consumers + per-connection Job dispatchers.
 *
 * Guarantees:
 * - One failing Job never blocks another Job or the source cursor. The feed
 *   loop only durably REGISTERS matches (event -> Jobs + cursor advance in one
 *   journal batch); each Job is then processed independently by a sequential,
 *   bounded dispatcher per HASHI connection.
 * - A Job is only auto-retried before admission is proven, or when an
 *   idempotent HASHI operation can recover the same original Run. After an
 *   uncertain POST the Job is reconciled against the owner-scoped
 *   by-idempotency endpoint; the identical idempotency key is never replaced.
 * - Crash recovery: `admitting` is durable before the POST; on restart it is
 *   reconciled (probe -> accept found Run, or safe resubmit with the same
 *   key/body when HASHI proves no Run exists).
 * - Shutdown: stop() aborts consumers, waits bounded, and never restarts them
 *   (a loop's finally cannot resurrect the engine).
 */
import { HEA_EVENTS, HEA_JOB_STATES, problem, stableJobId } from './hea_store.js';

const FEED_LIMIT = 50;
const FEED_WAIT_SECONDS = 8;
const METADATA_TIMEOUT_MS = 10_000;
const ADMISSION_TIMEOUT_MS = 30_000;
const RETRY_BASE_MS = 5_000;
const RETRY_MAX_MS = 300_000;
const RECONCILE_BASE_MS = 15_000;
const RECONCILE_MAX_MS = 1_800_000;
const IDLE_MAX_MS = 30_000;
const EVENT_IDS = new Set(HEA_EVENTS.map((event) => event.id));

export function composeSignals(primary, timeoutMs) {
  // A deadline is managed with our own controller + timer: AbortSignal.timeout
  // leaves a hidden referenced timer behind even after the composite signal
  // aborts, which can pin the process and delay shutdown. The deadline timer
  // is unref'd (a deadline must never keep the process alive) and cleared as
  // soon as the composite settles.
  const parts = [];
  if (primary) parts.push(primary);
  let timer = null;
  if (typeof timeoutMs === 'number' && timeoutMs > 0) {
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    parts.push(controller.signal);
  }
  if (!parts.length) return undefined;
  if (parts.length === 1) return parts[0];
  const combined = AbortSignal.any(parts);
  const cleanup = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
  if (!combined.aborted) {
    combined.addEventListener('abort', cleanup, { once: true });
  } else {
    cleanup();
  }
  return combined;
}

function crashPoint(name) {
  if (process.env.HEA_TEST_CRASH_POINT === name) {
    process.stderr.write(`HEA_TEST_CRASH:${name}\n`);
    process.exit(97);
  }
}

function abortableDelay(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    timer.unref?.();
    signal?.addEventListener('abort', done, { once: true });
  });
}

export async function readJsonBounded(response, maxBytes = 512 * 1024) {
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw problem('hea_gateway_response_too_large', 502);
  let body;
  try { body = JSON.parse(text); } catch { throw problem('hea_gateway_invalid_json', 502); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw problem('hea_gateway_invalid_json', 502);
  return body;
}

export async function readGatewayJson(response) {
  const body = await readJsonBounded(response);
  if (!response.ok || body.ok !== true) {
    throw problem(String(body.error_code || body.code || 'hea_gateway_error'), response.status || 502);
  }
  return body;
}

/**
 * Parse the canonical HASHI runs-create response. The canonical success shape
 * is HTTP 202 {ok:true, run_id, session_id, message_id, request_id, state};
 * there is no "accepted" boolean on the fresh path.
 */
export function parseRunAdmission(status, body) {
  if (status === 202) {
    if (body?.ok === true) {
      if (typeof body.run_id === 'string' && body.run_id) {
        return {
          kind: 'accepted',
          run_id: body.run_id,
          message_id: body.message_id || null,
          request_id: body.request_id || null,
          state: body.state || 'queued',
          replayed: body.replayed === true,
        };
      }
      if (body.accepted === false) {
        return {
          kind: 'confirmation_required',
          state: body.state || null,
          confirmation: body.confirmation || null,
        };
      }
      return { kind: 'uncertain', reason: '202_without_run_id', status };
    }
    if (body?.ok === false) {
      return { kind: 'rejected', status, code: String(body.code || body.error_code || 'hea_admission_rejected') };
    }
    return { kind: 'uncertain', reason: 'unparseable_202', status };
  }
  if (status >= 200 && status < 300 && body?.ok === true && typeof body.run_id === 'string' && body.run_id) {
    return {
      kind: 'accepted',
      run_id: body.run_id,
      message_id: body.message_id || null,
      request_id: body.request_id || null,
      state: body.state || 'queued',
      replayed: body.replayed === true,
    };
  }
  if (status === 429) {
    // The server answered with a rate-limit response before admitting: this
    // is definitive non-admission evidence and a safe pre-admission retry.
    return { kind: 'retryable', status, code: String(body?.code || body?.error_code || 'hea_admission_retryable_429') };
  }
  if ([502, 503, 504].includes(status)) {
    // A gateway may have forwarded the POST before answering with these
    // statuses; they do NOT prove HASHI rejected or never received the Run.
    // Admission outcome is uncertain: reconciliation against the original
    // Session and idempotency key is mandatory before any resubmission.
    return { kind: 'uncertain', reason: 'ambiguous_gateway_status', status, code: 'hea_admission_gateway_ambiguous' };
  }
  if (status >= 400) {
    return { kind: 'rejected', status, code: String(body?.code || body?.error_code || `hea_admission_rejected_${status}`) };
  }
  return { kind: 'uncertain', reason: 'unexpected_status', status };
}

export class HeaEngine {
  constructor({ store, gateway, registry, log = null } = {}) {
    if (!store || !gateway || !registry) throw new TypeError('HEA requires store, gateway and connection registry');
    this.store = store;
    this.gateway = gateway;
    this.registry = registry;
    this.log = log;
    this.lifecycle = 'idle'; // idle -> starting -> running -> stopping -> stopped
    this.running = new Map();      // connection_id -> {controller, promise}
    this.dispatchers = new Map();  // connection_id -> {controller, promise}
    this.lastErrors = new Map();
    this._wakeWaiters = new Set();
    this._unsubscribeStore = this.store.onChange((connectionIds) => {
      for (const waiter of this._wakeWaiters) waiter();
      for (const id of connectionIds || []) {
        const dispatcher = this.dispatchers.get(id);
        if (!dispatcher && this.lifecycle === 'running') this._ensureDispatcher(id);
      }
      // The first enabled rule (or recovered Job) starts this Workbench's own
      // runner. No shared executor identity or cross-installation lock.
      if (this.lifecycle === 'idle' && this._hasWork()) void this.start();
    });
  }

  isRunning() {
    return this.lifecycle === 'running';
  }

  state() {
    return {
      role: this.lifecycle,
      connections: [...this.running.keys()],
      errors: Object.fromEntries(this.lastErrors),
      job_stats: this.store.jobStats(),
    };
  }

  _hasWork() {
    for (const connectionId of this.store.connectionIds()) {
      if (!connectionId) continue;
      if (this.store.active(connectionId).length > 0) return true;
      if (this.store.recoverableJobs(connectionId).length > 0) return true;
    }
    return false;
  }

  /**
   * The first rule activates only this Workbench process. A separate Workbench
   * installation has its own state directory and independently owned rules.
   */
  async activate() {
    if (this.lifecycle === 'running') return true;
    if (this.lifecycle !== 'idle') return false;
    this.store.reload();
    this._recover();
    this.lifecycle = 'running';
    return true;
  }

  async start() {
    if (this.lifecycle !== 'idle') return this.lifecycle;
    if (!this._hasWork()) return this.lifecycle;
    this.lifecycle = 'starting';
    this.store.reload();
    this._recover();
    if (!this._hasWork()) {
      this.lifecycle = 'idle';
      return this.lifecycle;
    }
    this.lifecycle = 'running';
    this.refresh();
    return this.lifecycle;
  }

  _maybeIdle() {
    if (this.lifecycle !== 'running' || this._hasWork()) return;
    this.lifecycle = 'idle';
    for (const item of this.running.values()) item.controller.abort();
    for (const item of this.dispatchers.values()) item.controller.abort();
  }

  refresh() {
    if (this.lifecycle !== 'running') return;
    const desired = new Set(this.store.active().map((rule) => rule.connection_id));
    const workIds = new Set(
      this.store.connectionIds().filter((id) => this.store.recoverableJobs(id).length > 0),
    );
    for (const [id, entry] of this.running) {
      if (!desired.has(id)) entry.controller.abort();
    }
    for (const [id, entry] of this.dispatchers) {
      const hasWork = this.store.recoverableJobs(id).length > 0;
      if (!desired.has(id) && !hasWork) entry.controller.abort();
    }
    for (const id of desired) {
      this._ensureLoop(id);
      this._ensureDispatcher(id);
    }
    for (const id of this.dispatchers.keys()) {
      const hasWork = this.store.recoverableJobs(id).length > 0;
      if (!desired.has(id) && hasWork) this._ensureDispatcher(id);
    }
    for (const id of workIds) {
      this._ensureDispatcher(id);
    }
    this._maybeIdle();
  }

  _ensureLoop(connectionId) {
    if (this.running.has(connectionId)) return;
    const controller = new AbortController();
    const entry = { controller };
    this.running.set(connectionId, entry);
    entry.promise = this._loop(connectionId, controller.signal)
      .catch(() => {})
      .finally(() => {
        if (this.running.get(connectionId) !== entry) return;
        this.running.delete(connectionId);
        if (this.lifecycle === 'running' && this.store.active(connectionId).length) {
          this._ensureLoop(connectionId); // unexpected loop exit while still needed
        }
        this._maybeIdle();
      });
  }

  _ensureDispatcher(connectionId) {
    if (this.dispatchers.has(connectionId)) return;
    const controller = new AbortController();
    const entry = { controller };
    this.dispatchers.set(connectionId, entry);
    entry.promise = this._dispatcher(connectionId, controller.signal)
      .catch(() => {})
      .finally(() => {
        if (this.dispatchers.get(connectionId) !== entry) return;
        this.dispatchers.delete(connectionId);
        if (this.lifecycle !== 'running') { this._maybeIdle(); return; } // never resurrect after stop
        const hasRules = this.store.active(connectionId).length > 0;
        const hasWork = this.store.recoverableJobs(connectionId).length > 0;
        if (hasRules || hasWork) this._ensureDispatcher(connectionId);
        this._maybeIdle();
      });
  }

  stop({ timeoutMs = 2000 } = {}) {
    if (this.lifecycle === 'stopping' || this.lifecycle === 'stopped') return Promise.resolve();
    this.lifecycle = 'stopping';
    for (const item of this.running.values()) item.controller.abort();
    for (const item of this.dispatchers.values()) item.controller.abort();
    const promises = [...this.running.values(), ...this.dispatchers.values()]
      .map((entry) => entry.promise).filter(Boolean);
    const settled = Promise.allSettled(promises);
    // The shutdown bound must be a REFERENCED timer: if any internal promise
    // failed to settle, an unref'd fallback would suspend the stop forever
    // while keeping the event loop technically alive.
    const deadline = new Promise((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      timer.unref?.();
      timer.ref?.();
    });
    const bounded = Promise.race([settled, deadline.then(() => null)]);
    return bounded.then(() => {
      this.lifecycle = 'stopped';
    });
  }

  /**
   * Classify unfinished Jobs after a restart. Pre-admission work resumes for
   * enabled rules; an interrupted POST becomes reconciliation work. Jobs of
   * paused/deleted rules are cancelled before admission and never silently
   * discarded.
   */
  _recover() {
    const connections = new Set(this.store.connectionIds());
    for (const connectionId of connections) {
      if (!connectionId) continue;
      for (const job of this.store.recoverableJobs(connectionId)) {
        const rule = this.store.ruleIncludingDeleted(job.rule_id);
        const active = Boolean(rule && !rule.deleted_at && rule.enabled);
        if (job.state === 'admitting') {
          this.store.recordJob(job.job_id, {
            state: 'needs_reconciliation',
            error_code: 'hea_admission_interrupted',
            next_attempt_at: new Date().toISOString(),
          });
          continue;
        }
        if (job.state === 'needs_reconciliation') {
          this.store.recordJob(job.job_id, {
            next_attempt_at: new Date().toISOString(),
            no_resubmit: !active,
          });
          continue;
        }
        if (!active) {
          this.store.recordJob(job.job_id, {
            state: 'cancelled',
            error_code: rule?.deleted_at ? 'hea_rule_deleted_before_admission' : 'hea_rule_paused_before_admission',
            request_body: null,
            next_attempt_at: null,
          });
          continue;
        }
        this.store.recordJob(job.job_id, {
          state: 'pending',
          error_code: null,
          next_attempt_at: new Date().toISOString(),
        });
      }
    }
  }

  async readEvents(connectionId, cursor, signal) {
    const query = new URLSearchParams({
      after: String(cursor),
      limit: String(FEED_LIMIT),
      wait_seconds: cursor < 0 ? '0' : String(FEED_WAIT_SECONDS),
    });
    const response = await this.gateway.request(
      `/api/v1/automation/events?${query}`,
      { signal: composeSignals(signal, 20_000) },
      connectionId,
    );
    return readGatewayJson(response);
  }

  async _loop(connectionId, signal) {
    while (!signal.aborted && this.lifecycle === 'running') {

      const rules = this.store.active(connectionId);
      if (!rules.length) return;
      const instanceId = rules[0].instance_id;
      const expectedInstanceKey = String(instanceId || '').trim().toUpperCase();
      if (!expectedInstanceKey || !rules.every((rule) => String(rule.instance_id || '').trim().toUpperCase() === expectedInstanceKey)) {
        this.lastErrors.set(connectionId, 'hea_instance_binding_conflict');
        await abortableDelay(5000, signal);
        continue;
      }
      try {
        let cursor = this.store.cursor(connectionId, instanceId);
        const page = await this.readEvents(connectionId, cursor === null ? -1 : cursor, signal);
        if (signal.aborted || this.lifecycle !== 'running') return;

        if (page.schema !== 'hashi.automation-events/v1'
            || String(page.instance_id || '').trim().toUpperCase() !== expectedInstanceKey
            || !Number.isSafeInteger(page.next_cursor)
            || !Array.isArray(page.events)) {
          throw problem('hea_event_feed_contract_mismatch', 409);
        }
        if (page.reset_required) {
          // A destructive history rewrite is not permission to replay old
          // Events: re-baseline and keep the cursor monotonic.
          this.store.markCursor(connectionId, instanceId, page.next_cursor);
          this.lastErrors.set(connectionId, 'hea_source_cursor_reset');
          continue;
        }
        for (const event of page.events) {
          if (signal.aborted || this.lifecycle !== 'running') return;

          if (!Number.isSafeInteger(event.cursor) || event.cursor <= (cursor ?? -1)) {
            throw problem('hea_event_sequence_invalid', 409);
          }
          if (EVENT_IDS.has(event.type) && !event.automation_origin) {
            // Match against a FRESH rule snapshot: a rule created while this
            // long-poll was in flight must still receive events delivered
            // after its creation. A stale snapshot would silently mark the
            // cursor past the event (no Job, no error).
            const matching = this.store.active(connectionId).filter((rule) => (
              rule.source_agent_id === event.agent_id
              && rule.event_type === event.type
              && event.cursor > rule.start_cursor
            ));
            if (matching.length) {
              this.store.registerEventMatches({
                connectionId,
                instanceId,
                event,
                cursor: event.cursor,
                rules: matching,
              });
              crashPoint('after_registration');
            } else {
              this.store.markCursor(connectionId, instanceId, event.cursor);
            }
          } else {
            this.store.markCursor(connectionId, instanceId, event.cursor);
          }
          cursor = event.cursor;
        }
        if (!page.events.length && cursor === null) {
          this.store.markCursor(connectionId, instanceId, page.next_cursor);
        }
        this.lastErrors.delete(connectionId);
        // The real long poll holds the connection open, but a gateway that
        // answers an empty page instantly must never turn this loop into a
        // microtask-only spin that starves timers and shutdown. Yield one
        // macrotask per page unconditionally.
        await abortableDelay(25, signal);
      } catch (error) {
        if (signal.aborted || this.lifecycle !== 'running') return;
        const code = String(error?.code || error?.message || 'hea_remote_unavailable').slice(0, 160);
        this.lastErrors.set(connectionId, code);
        this.log?.record?.('hea.feed.unavailable', { connection_id: connectionId, error_code: code });
        await abortableDelay(5000, signal);
      }
    }
  }

  async _dispatcher(connectionId, signal) {
    while (!signal.aborted && this.lifecycle === 'running') {
      const job = this.store.nextDispatchable(connectionId);
      if (job) {
        await this.processJob(job.job_id, signal);
        // Yield one macrotask so a burst of instantly-resolving Jobs can
        // never starve timers or the event loop.
        await abortableDelay(0, signal);
        continue;
      }
      const retryAt = this.store.nextRetryAt(connectionId);
      const hasRules = this.store.active(connectionId).length > 0;
      const hasWork = this.store.recoverableJobs(connectionId).length > 0;
      if (!hasRules && !hasWork) return;
      const waitMs = retryAt === null ? IDLE_MAX_MS : Math.min(Math.max(retryAt, 250), IDLE_MAX_MS);
      await this._wakeWait(signal, waitMs);
    }
  }

  _wakeWait(signal, ms) {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', finish);
        this._wakeWaiters.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      timer.unref?.();
      this._wakeWaiters.add(finish);
      signal?.addEventListener('abort', finish, { once: true });
    });
  }

  async processJob(jobId, signal) {
    if (signal.aborted || this.lifecycle !== 'running') return;

    const job = this.store.job(jobId);
    if (!job) return;
    try {
      if (job.state === 'needs_reconciliation') {
        await this._reconcile(job, signal);
        return;
      }
      if (job.state === 'pending' || job.state === 'retry_pending') {
        await this._preadmit(job, signal);
        return;
      }
    } catch (error) {
      if (signal.aborted || this.lifecycle !== 'running') return;
      const code = String(error?.code || error?.name || error?.message || 'hea_job_failure').slice(0, 160);
      this.store.recordJob(jobId, {
        state: 'needs_reconciliation',
        error_code: code,
        next_attempt_at: this._nextRetryAt(job, true),
      });
      this.log?.record?.('hea.job.failed', { job_id: jobId, error_code: code });
    }
  }

  _nextRetryAt(job, reconciling) {
    const attempts = Number(job.attempts || 0);
    const base = reconciling ? RECONCILE_BASE_MS : RETRY_BASE_MS;
    const max = reconciling ? RECONCILE_MAX_MS : RETRY_MAX_MS;
    const delay = Math.min(base * 2 ** Math.min(attempts, 10), max);
    return new Date(Date.now() + delay).toISOString();
  }

  _cancelJob(job, code) {
    this.store.recordJob(job.job_id, {
      state: 'cancelled',
      error_code: code,
      request_body: null,
      next_attempt_at: null,
    });
  }

  async _verifyIdentity(job, signal) {
    const identity = await this.gateway.probe(job.connection_id, { signal: composeSignals(signal, METADATA_TIMEOUT_MS) });
    if (signal.aborted) return { aborted: true };
    if (!identity.online || !identity.authenticated) {
      return { transient: true, code: 'hea_hashi_unreachable' };
    }
    const instanceId = String(identity.instance?.instance_id || '').trim().toUpperCase();
    if (!instanceId || instanceId !== job.instance_id.toUpperCase()) {
      return { rejected: true, code: 'hea_target_instance_changed' };
    }
    return { ok: true };
  }

  async _preadmit(job, signal) {
    const rule = this.store.rule(job.rule_id);
    if (!rule) { this._cancelJob(job, 'hea_rule_deleted_before_admission'); return; }
    if (!rule.enabled) { this._cancelJob(job, 'hea_rule_paused_before_admission'); return; }

    this.store.recordJob(job.job_id, { state: 'preparing', error_code: null, attempts: Number(job.attempts || 0) + 1 }, { durable: false });
    const identity = await this._verifyIdentity(job, signal);
    if (identity.aborted) return;
    if (identity.rejected) {
      this.store.recordJob(job.job_id, { state: 'rejected', error_code: identity.code, request_body: null, next_attempt_at: null });
      return;
    }
    if (identity.transient) {
      this.store.recordJob(job.job_id, {
        state: 'retry_pending', error_code: identity.code,
        next_attempt_at: this._nextRetryAt({ ...job, attempts: Number(job.attempts || 0) + 1 }, false),
      });
      return;
    }

    let session = null;
    try {
      const response = await this.gateway.request(
        `/api/v1/agents/${encodeURIComponent(rule.target_agent_id)}/primary-session`,
        { signal: composeSignals(signal, METADATA_TIMEOUT_MS) },
        job.connection_id,
      );
      if (response.status === 404) {
        this.store.recordJob(job.job_id, { state: 'rejected', error_code: 'hea_target_session_unavailable', request_body: null, next_attempt_at: null });
        return;
      }
      const body = await readGatewayJson(response);
      session = body.session;
    } catch (error) {
      if (signal.aborted || this.lifecycle !== 'running') return;
      this.store.recordJob(job.job_id, {
        state: 'retry_pending',
        error_code: String(error?.code || 'hea_target_session_resolution_failed').slice(0, 160),
        next_attempt_at: this._nextRetryAt({ ...job, attempts: Number(job.attempts || 0) + 1 }, false),
      });
      return;
    }
    if (!session || session.agent_id !== rule.target_agent_id
        || !session.session_id || !Number.isSafeInteger(session.context_generation)) {
      this.store.recordJob(job.job_id, { state: 'rejected', error_code: 'hea_target_session_contract', request_body: null, next_attempt_at: null });
      return;
    }

    const payload = {
      idempotency_key: job.idempotency_key,
      originated_at: new Date().toISOString(),
      source_message_id: job.idempotency_key,
      client_id: 'hashi-event-automation',
      surface: 'workbench',
      session_context_generation: session.context_generation,
      parent_run_id: job.source_run_id || null,
      message_context: {
        hea_trigger: {
          event_id: job.source_event_id,
          event_type: job.event_type,
          source_agent_id: job.source_agent_id,
          source_session_id: job.source_session_id,
          source_run_id: job.source_run_id,
          source_instance_id: job.instance_id,
          occurred_at: job.occurred_at,
          rule_id: job.rule_id,
          job_id: job.job_id,
        },
      },
      delivery_policy: {
        type: 'hashi.frontend-delivery-policy',
        version: 2,
        scope: 'run',
        connector_id: 'session_api',
        client_id: 'hashi-event-automation',
        targets: [{ connector_id: 'telegram', role: 'mirror', enabled: false }],
      },
      message: { content: [{ type: 'text', text: rule.prompt }] },
    };

    // A user may pause/delete the rule during asynchronous target resolution.
    // Do not admit a Run after the rule is disabled.
    const liveRule = this.store.rule(job.rule_id);
    if (!liveRule) { this._cancelJob(job, 'hea_rule_deleted_before_admission'); return; }
    if (!liveRule.enabled) { this._cancelJob(job, 'hea_rule_paused_before_admission'); return; }

    this.store.recordJob(job.job_id, {
      state: 'ready',
      target_session_id: session.session_id,
      context_generation: session.context_generation,
      request_body: payload,
      error_code: null,
    }, { durable: true });
    crashPoint('ready');

    // Re-check pause/delete immediately before admission begins.
    const admissionRule = this.store.rule(job.rule_id);
    if (!admissionRule) { this._cancelJob(job, 'hea_rule_deleted_before_admission'); return; }
    if (!admissionRule.enabled) { this._cancelJob(job, 'hea_rule_paused_before_admission'); return; }


    this.store.recordJob(job.job_id, { state: 'admitting', next_attempt_at: null }, { durable: true });
    crashPoint('admitting');

    // Persist admission intent before the POST so this Workbench can recover
    // the same Run after its own restart without sending a duplicate request.

    let response;
    try {
      response = await this.gateway.request(
        `/api/v1/sessions/${encodeURIComponent(session.session_id)}/runs`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(payload),
          signal: composeSignals(signal, ADMISSION_TIMEOUT_MS),
        },
        job.connection_id,
      );
    } catch (error) {
      if (signal.aborted || this.lifecycle !== 'running') return;
      // The POST may have been admitted even though no response arrived.
      // Never blindly resend; reconcile against HASHI idempotency evidence.
      this.store.recordJob(job.job_id, {
        state: 'needs_reconciliation',
        error_code: String(error?.code || error?.name || 'hea_admission_outcome_unknown').slice(0, 160),
        next_attempt_at: this._nextRetryAt({ ...job, attempts: Number(job.attempts || 0) + 1 }, true),
      });
      return;
    }

    let body;
    try {
      body = await readJsonBounded(response);
    } catch (error) {
      if (this.lifecycle !== 'running') return;
      this.store.recordJob(job.job_id, {
        state: 'needs_reconciliation',
        error_code: String(error?.code || 'hea_admission_response_unreadable').slice(0, 160),
        next_attempt_at: this._nextRetryAt({ ...job, attempts: Number(job.attempts || 0) + 1 }, true),
      });
      return;
    }
    const parsed = parseRunAdmission(response.status, body);
    switch (parsed.kind) {
      case 'accepted': {
        crashPoint('accepted_before_record');
        this.store.recordJob(job.job_id, {
          state: 'accepted',
          run_id: parsed.run_id,
          message_id: parsed.message_id,
          request_id: parsed.request_id,
          request_body: null,
          error_code: null,
          next_attempt_at: null,
        }, { durable: false });
        this.log?.record?.('hea.prompt.accepted', {
          rule_id: job.rule_id, job_id: job.job_id, run_id: parsed.run_id, replayed: parsed.replayed,
        });
        return;
      }
      case 'rejected': {
        this.store.recordJob(job.job_id, {
          state: 'rejected',
          error_code: parsed.code,
          request_body: null,
          next_attempt_at: null,
        });
        this.log?.record?.('hea.prompt.rejected', { rule_id: job.rule_id, job_id: job.job_id, error_code: parsed.code });
        return;
      }
      case 'retryable': {
        this.store.recordJob(job.job_id, {
          state: 'retry_pending',
          error_code: parsed.code,
          next_attempt_at: this._nextRetryAt({ ...job, attempts: Number(job.attempts || 0) + 1 }, false),
        });
        return;
      }
      case 'confirmation_required': {
        // HEA never auto-confirms; keep the Job visible and do not retry blindly.
        this.store.recordJob(job.job_id, {
          state: 'needs_reconciliation',
          error_code: 'hea_admission_confirmation_required',
          next_attempt_at: new Date(Date.now() + 3_600_000).toISOString(),
        });
        return;
      }
      default: {
        this.store.recordJob(job.job_id, {
          state: 'needs_reconciliation',
          error_code: parsed.code || 'hea_admission_outcome_uncertain',
          next_attempt_at: this._nextRetryAt({ ...job, attempts: Number(job.attempts || 0) + 1 }, true),
        });
      }
    }
  }

  async _reconcile(job, signal) {
    const rule = this.store.ruleIncludingDeleted(job.rule_id);
    const resubmitAllowed = Boolean(rule && !rule.deleted_at && rule.enabled && job.request_body);

    const identity = await this._verifyIdentity(job, signal);
    if (identity.aborted) return;
    if (identity.rejected) {
      this.store.recordJob(job.job_id, { state: 'rejected', error_code: identity.code, request_body: null, next_attempt_at: null });
      return;
    }
    if (identity.transient) {
      this.store.recordJob(job.job_id, {
        error_code: identity.code,
        next_attempt_at: this._nextRetryAt({ ...job, attempts: Number(job.attempts || 0) + 1 }, true),
      });
      return;
    }

    let probe;
    try {
      const response = await this.gateway.request(
        `/api/v1/sessions/${encodeURIComponent(job.target_session_id || '')}/runs/by-idempotency?idempotency_key=${encodeURIComponent(job.idempotency_key)}`,
        { signal: composeSignals(signal, METADATA_TIMEOUT_MS) },
        job.connection_id,
      );
      if (response.status === 404) {
        this.store.recordJob(job.job_id, { state: 'rejected', error_code: 'hea_target_session_unavailable', request_body: null, next_attempt_at: null });
        return;
      }
      probe = await readGatewayJson(response);
    } catch (error) {
      if (signal.aborted || this.lifecycle !== 'running') return;
      this.store.recordJob(job.job_id, {
        error_code: String(error?.code || 'hea_reconciliation_probe_failed').slice(0, 160),
        next_attempt_at: this._nextRetryAt({ ...job, attempts: Number(job.attempts || 0) + 1 }, true),
      });
      return;
    }

    if (probe.run && typeof probe.run.run_id === 'string' && probe.run.run_id) {
      this.store.recordJob(job.job_id, {
        state: 'accepted',
        run_id: probe.run.run_id,
        request_body: null,
        error_code: null,
        next_attempt_at: null,
      }, { durable: false });
      this.log?.record?.('hea.prompt.reconciled', { rule_id: job.rule_id, job_id: job.job_id, run_id: probe.run.run_id });
      return;
    }

    if (!resubmitAllowed || job.no_resubmit) {
      // HASHI proved no Run exists for the original idempotency key, and the
      // rule is paused/deleted (or resubmission was disabled at pause time):
      // the accurate terminal outcome is cancelled/not-admitted. The request
      // identity stays on the Job for audit, but no new Run is initiated.
      const ruleState = this.store.ruleIncludingDeleted(job.rule_id);
      this.store.recordJob(job.job_id, {
        state: 'cancelled',
        error_code: ruleState?.deleted_at ? 'hea_rule_deleted_before_admission'
          : (!ruleState || !ruleState.enabled) ? 'hea_rule_paused_before_admission'
            : (job.error_code || 'hea_admission_proven_absent'),
        next_attempt_at: null,
      });
      return;
    }

    // HASHI proved no Run exists for this idempotency key, so resubmitting the
    // identical request body with the same key is safe: either the original
    // POST never arrived, or any race is collapsed by HASHI idempotency.
    try {
      const current = await this.gateway.request(
        `/api/v1/agents/${encodeURIComponent(rule.target_agent_id)}/primary-session`,
        { signal: composeSignals(signal, METADATA_TIMEOUT_MS) },
        job.connection_id,
      );
      const currentBody = await readGatewayJson(current);
      const currentSession = currentBody.session;
      if (!currentSession || currentSession.session_id !== job.target_session_id) {
        this.store.recordJob(job.job_id, { state: 'rejected', error_code: 'hea_target_session_changed', request_body: null, next_attempt_at: null });
        return;
      }
    } catch (error) {
      if (signal.aborted || this.lifecycle !== 'running') return;
      this.store.recordJob(job.job_id, {
        error_code: String(error?.code || 'hea_target_session_resolution_failed').slice(0, 160),
        next_attempt_at: this._nextRetryAt({ ...job, attempts: Number(job.attempts || 0) + 1 }, true),
      });
      return;
    }


    this.store.recordJob(job.job_id, { state: 'admitting', next_attempt_at: null }, { durable: true });

    let response;
    try {
      response = await this.gateway.request(
        `/api/v1/sessions/${encodeURIComponent(job.target_session_id)}/runs`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(job.request_body),
          signal: composeSignals(signal, ADMISSION_TIMEOUT_MS),
        },
        job.connection_id,
      );
    } catch (error) {
      if (signal.aborted || this.lifecycle !== 'running') return;
      this.store.recordJob(job.job_id, {
        state: 'needs_reconciliation',
        error_code: String(error?.code || error?.name || 'hea_admission_outcome_unknown').slice(0, 160),
        next_attempt_at: this._nextRetryAt({ ...job, attempts: Number(job.attempts || 0) + 1 }, true),
      });
      return;
    }
    let body;
    try { body = await readJsonBounded(response); } catch {
      if (this.lifecycle !== 'running') return;
      this.store.recordJob(job.job_id, {
        state: 'needs_reconciliation',
        error_code: 'hea_admission_response_unreadable',
        next_attempt_at: this._nextRetryAt({ ...job, attempts: Number(job.attempts || 0) + 1 }, true),
      });
      return;
    }
    const parsed = parseRunAdmission(response.status, body);
    if (parsed.kind === 'accepted') {
      this.store.recordJob(job.job_id, {
        state: 'accepted', run_id: parsed.run_id, message_id: parsed.message_id,
        request_id: parsed.request_id, request_body: null, error_code: null, next_attempt_at: null,
      }, { durable: false });
      return;
    }
    if (parsed.kind === 'rejected') {
      this.store.recordJob(job.job_id, {
        state: 'rejected', error_code: parsed.code, request_body: null, next_attempt_at: null,
      });
      return;
    }
    this.store.recordJob(job.job_id, {
      state: parsed.kind === 'retryable' ? 'retry_pending' : 'needs_reconciliation',
      error_code: parsed.code || 'hea_admission_outcome_uncertain',
      next_attempt_at: this._nextRetryAt(
        { ...job, attempts: Number(job.attempts || 0) + 1 },
        parsed.kind !== 'retryable',
      ),
    });
  }
}
