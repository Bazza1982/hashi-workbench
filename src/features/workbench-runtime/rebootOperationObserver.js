import { rebootOperationFromCommandResult, rebootOperationSucceeded, rebootOperationTerminal, rebootOperationUnconfirmed, reconcileRebootOperation } from './rebootOperationPolicy.js';

export const REBOOT_RECONNECT_FAST_WINDOW_MS = 120_000;
export const REBOOT_RECONNECT_FAST_INTERVAL_MS = 1_000;
export const REBOOT_RECONNECT_IDLE_INTERVAL_MS = 15_000;
export const REBOOT_STALE_OBSERVATION_MS = 24 * 60 * 60 * 1000;

function epochMs(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
  }
  const text = String(raw ?? '').trim();
  if (!text) return NaN;
  if (/^\d+(\.\d+)?$/.test(text)) {
    const value = Number(text);
    if (!Number.isFinite(value) || value <= 0) return NaN;
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function coldRestartIdMs(operation) {
  const match = /^rst_(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z_/.exec(operation?.operation_id || '');
  if (!match) return NaN;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, ...match.slice(3).map(Number));
}

/**
 * When the Remote catch-up was last proven alive.
 *
 * The instance moves this clock (queue, start, heartbeat) every time it accepts
 * or resumes a round, and its settlement refreshes it as well. It is the honest
 * boundary for observing the promise: the reboot itself can be a day old while
 * the round the operator just retried is seconds old.
 */
export function remoteCatchUpClockMs(operation) {
  return epochMs(operation?.remote?.catch_up_at);
}

/**
 * The age of what is actually being observed: the reboot receipt, or the
 * catch-up round on top of it when that round is fresher.
 */
export function rebootObservationBasisMs(operation) {
  const values = [rebootReceiptCreatedMs(operation), coldRestartIdMs(operation), remoteCatchUpClockMs(operation)]
    .filter(value => Number.isFinite(value));
  return values.length ? Math.max(...values) : NaN;
}

export function staleColdRestart(operation, now = Date.now()) {
  if (operation?.action !== 'restart' || operation?.mode !== 'cold') return false;
  if (operation.reason === 'restart_observation_expired') return true;
  if (rebootOperationTerminal(operation) && !rebootOperationUnconfirmed(operation)) return false;
  const basis = rebootObservationBasisMs(operation);
  return Number.isFinite(basis) && now - basis >= REBOOT_STALE_OBSERVATION_MS;
}

export function rebootReconnectPollInterval(observationStartedAt, now = Date.now()) {
  return now - observationStartedAt < REBOOT_RECONNECT_FAST_WINDOW_MS
    ? REBOOT_RECONNECT_FAST_INTERVAL_MS : REBOOT_RECONNECT_IDLE_INTERVAL_MS;
}

export function remoteCatchUpPending(operation) {
  return String(operation?.remote?.status || '').trim().toLowerCase() === 'pending';
}

export function remoteCatchUpUnsettled(operation) {
  const status = String(operation?.remote?.status || '').trim().toLowerCase();
  // An expired promise is a settled verdict, not a queue that can still answer.
  if (String(operation?.remote?.reason || '') === 'remote_restart_pending_expired') return false;
  return status === 'pending' || status === 'failed' || status === 'unconfirmed';
}

/**
 * The instance stamps receipts with Unix seconds, while some projections carry
 * an ISO string. Reading a seconds stamp with Date.parse yields NaN, which would
 * silently disable the age bound and leave the observer polling a failure for
 * ever — and that stale observer is what hides the next restart on the same
 * connection. Both shapes are therefore understood here.
 */
export function rebootReceiptCreatedMs(operation) {
  return epochMs(operation?.created_at);
}

/**
 * A Remote that never settles must not keep the observer polling for ever.
 *
 * The bound is measured from the round being observed, not from the reboot that
 * carries it: an accepted retry starts a fresh catch-up, and cutting observation
 * at the reboot's own 24-hour mark would abandon exactly the round the operator
 * asked for, leaving the bar stuck on ``pending`` with no action left to press.
 */
export function remoteCatchUpObservationExpired(operation, now = Date.now()) {
  if (!remoteCatchUpUnsettled(operation)) return false;
  const basis = rebootObservationBasisMs(operation);
  return Number.isFinite(basis) && now - basis >= REBOOT_STALE_OBSERVATION_MS;
}

/**
 * Whether the dedicated reader still owns the operation it is reading.
 *
 * Ownership exists so the same operation is not presented twice. It also has to
 * end: the reader's attempts are bounded, so a short disconnect can spend every
 * one of them while the answer is still being written. Holding the operation
 * after that would hand discovery an answer it is then required to throw away,
 * and a warning that genuinely cleared would stay on screen for ever.
 */
export function rebootObservationOwns(operation, observerOperationId) {
  const operationId = String(observerOperationId || '');
  if (!operation || !operationId) return false;
  if (String(operation.operation_id || '') !== operationId) return false;
  return rebootOperationNeedsObservation(operation);
}

export function rebootOperationNeedsObservation(operation) {
  // A successful receipt can still carry a Remote catch-up that has not
  // answered yet: the reboot is terminal, but the Remote is still settling and
  // its failure must be read back instead of being missed. A failed Remote stays
  // observed on purpose: an operator may fix it outside this page, and only a
  // trusted caught-up result may clear the warning (bounded by its age).
  return !staleColdRestart(operation) && (
    (remoteCatchUpUnsettled(operation) && !remoteCatchUpObservationExpired(operation))
    || rebootOperationUnconfirmed(operation) || !rebootOperationTerminal(operation)
    || (rebootOperationSucceeded(operation) && operation.connection_restored !== true)
  );
}

/**
 * One receipt read at a time. Elapsed UI time cannot determine HASHI's result.
 *
 * ``forceInitialRead`` is for the operator's retry: the receipt on screen may
 * already read as a settled failure, so nothing would ask for it again even
 * though the instance has just queued a fresh catch-up onto the same operation.
 * A bounded number of reads is then allowed regardless of that settled state;
 * the verdict still comes from the receipt, not from the click.
 */
export function createRebootOperationObserver({
  operation, read, isCurrent, onObservation, onUnavailable,
  readTimeoutMs = 10_000, forceInitialRead = false,
}) {
  let current = operation;
  let inFlight = false;
  let disposed = false;
  let requestController = null;
  let forcedReads = forceInitialRead === true ? 5 : 0;
  return {
    async poll() {
      if (disposed || inFlight || !isCurrent()) return;
      if (staleColdRestart(current)) {
        disposed = true;
        onObservation(current);
        return;
      }
      const forced = forcedReads > 0;
      if (!forced && !rebootOperationNeedsObservation(current)) return;
      if (forced) forcedReads -= 1;
      inFlight = true;
      const controller = new AbortController();
      requestController = controller;
      let rejectAborted;
      const aborted = new Promise((_, reject) => { rejectAborted = () => reject(controller.signal.reason); });
      controller.signal.addEventListener('abort', rejectAborted, { once: true });
      const timer = setTimeout(() => controller.abort(new DOMException('reboot_receipt_read_timeout', 'TimeoutError')), readTimeoutMs);
      try {
        const payload = await Promise.race([
          read(Math.max(0, Number(current.latest_sequence) || 0), { signal: controller.signal }), aborted,
        ]);
        if (disposed || !isCurrent()) return;
        const observed = rebootOperationFromCommandResult(payload);
        if (!observed || observed.operation_id !== current.operation_id) throw Error('system_restart_operation_identity_unavailable');
        current = reconcileRebootOperation(current, observed);
        if (staleColdRestart(current)) disposed = true;
        onObservation(current);
      } catch (error) {
        if (!disposed && isCurrent()) onUnavailable(error);
      } finally {
        clearTimeout(timer);
        controller.signal.removeEventListener('abort', rejectAborted);
        if (requestController === controller) requestController = null;
        inFlight = false;
      }
    },
    dispose() { disposed = true; requestController?.abort(); },
  };
}
