const TERMINAL_SUCCESS = new Set(['completed', 'succeeded', 'success']);
const TERMINAL_FAILURE = new Set(['failed', 'cancelled', 'rolled_back', 'aborted', 'rejected']);

export function rebootOperationFromCommandResult(value) {
  const candidates = [
    value?.operation,
    value?.result?.operation,
    value?.receipt?.operation,
    value,
  ];
  for (const operation of candidates) {
    if (!operation || typeof operation !== 'object') continue;
    const operationId = String(operation.operation_id || operation.id || '').trim();
    const cold = operation.action === 'restart' && operation.kind === 'cold'
      && operation.mode === 'cold' && /^rst_[0-9]{8}T[0-9]{6}Z_[a-f0-9]{12}$/.test(operationId);
    if (!cold) {
      if (operation.action && operation.action !== 'reboot') continue;
      if (operation.action !== 'reboot'
          && !['min', 'max', 'same', 'number', 'group'].includes(operation.mode)) continue;
    }
    if (operationId) return { ...operation, operation_id: operationId };
  }
  return null;
}

export function rebootOperationStatus(operation) {
  return String(operation?.status || '').trim().toLowerCase();
}

export function rebootOperationTerminal(operation) {
  const status = rebootOperationStatus(operation);
  return operation?.terminal === true
    || TERMINAL_SUCCESS.has(status)
    || TERMINAL_FAILURE.has(status);
}

export function rebootOperationUnconfirmed(operation) {
  return operation?.action === 'restart' && operation?.mode === 'cold'
    && (operation.reason === 'restart_unconfirmed' || operation.reason === 'restart_observation_expired');
}

export function rebootOperationSucceeded(operation) {
  return rebootOperationTerminal(operation) && TERMINAL_SUCCESS.has(rebootOperationStatus(operation));
}

// A connection's first discovery read is a baseline, not a new notification.
// Ongoing operations still need recovery, while terminal operations that were
// already present before this connection became active must not appear as a
// fresh restart. Matching targets always reconcile because they belong to the
// lifecycle already being presented by this page.
/**
 * Which discovered operation may take over the warning this connection shows.
 *
 * An active receipt reader owns the operation it is reading, and that operation
 * must not be presented a second time. It must not, however, hide what happens
 * next: another entry point can start a newer reboot on the same connection, and
 * that one has to be able to replace the older warning instead of being masked
 * by it. The observed operation is therefore skipped, not the whole poll.
 */
function operationCreatedMs(operation) {
  const raw = operation?.created_at;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
  }
  const text = String(raw ?? '').trim();
  if (!text) return NaN;
  if (/^\d+(\.\d+)?$/.test(text)) {
    const value = Number(text);
    return Number.isFinite(value) && value > 0
      ? (value < 1e12 ? Math.round(value * 1000) : Math.round(value)) : NaN;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : NaN;
}

/**
 * Whether a discovered operation may replace the one already on screen.
 *
 * Discovery answers newest-first, but "not the operation being read" is not the
 * same as "newer than it": the next entry in that list can be an older success.
 * Presenting it would clear the current failure with a result that happened
 * before it. Only proof that the candidate is strictly newer may take over; when
 * neither receipt carries a timestamp, a cold-restart id still orders itself.
 */
export function rebootOperationIsNewer(candidate, current) {
  if (!current) return true;
  const candidateId = String(candidate?.operation_id || '');
  const currentId = String(current?.operation_id || '');
  if (!candidateId) return false;
  if (candidateId === currentId) return false;
  const candidateMs = operationCreatedMs(candidate);
  const currentMs = operationCreatedMs(current);
  if (Number.isFinite(candidateMs) && Number.isFinite(currentMs)) {
    // Same instant is not proof of anything newer; keep what is on screen.
    return candidateMs > currentMs;
  }
  const cold = /^rst_\d{8}T\d{6}Z_/;
  if (cold.test(candidateId) && cold.test(currentId)) return candidateId > currentId;
  // No comparable clock (a receipt that predates created_at): nothing proves it
  // older, so it is not treated as older. HASHI's receipts all carry created_at,
  // which is what closes the "fall back to an older success" case in practice.
  return true;
}

function operationSequence(operation) {
  const sequence = Number(operation?.latest_sequence);
  return Number.isFinite(sequence) ? sequence : 0;
}

/**
 * When the Remote catch-up behind this operation was last proven alive.
 *
 * A retried catch-up answers on the same reboot, after that reboot's own flow
 * has finished: its sequence is frozen, so the main-flow counter cannot show
 * that the answer is new. The instance moves this clock on every accepted round
 * (queue, start, heartbeat, settlement), which is the only evidence a reader
 * has that a receipt is a later answer and not the same snapshot echoed back.
 */
export function rebootOperationCatchUpMs(operation) {
  const raw = operation?.remote?.catch_up_at;
  if (raw === undefined || raw === null || raw === '') return NaN;
  return operationCreatedMs({ created_at: raw });
}

/**
 * Whether the candidate is the same operation carrying a later result.
 *
 * The operation already on screen may update itself: once its dedicated reader
 * stops, its own final result still has to be able to arrive, or a warning that
 * is genuinely resolved can never clear. That is an update of the same
 * lifecycle, not a takeover, so "strictly newer" does not apply - but only real
 * progress does, so the same receipt echoed back is still not a candidate.
 */
export function rebootOperationMerges(candidate, current) {
  if (!candidate || !current) return false;
  if (String(candidate.operation_id || '') !== String(current.operation_id || '')) return false;
  if (operationSequence(candidate) > operationSequence(current)) return true;
  // Same operation, same frozen sequence: a retried catch-up only moves its own
  // clock. Requiring the sequence to climb would make the instance's real
  // answer (failed -> pending -> restarted, all at one sequence) unreachable.
  const candidateClock = rebootOperationCatchUpMs(candidate);
  const currentClock = rebootOperationCatchUpMs(current);
  return Number.isFinite(candidateClock) && Number.isFinite(currentClock)
    && candidateClock > currentClock;
}

export function rebootDiscoveryCandidate(operations, {
  observedOperationId = '', currentOperation = null,
} = {}) {
  const list = Array.isArray(operations) ? operations : [];
  const observed = String(observedOperationId || '');
  return list.find(value => value && (!observed || value.operation_id !== observed)
    && (rebootOperationMerges(value, currentOperation)
      || rebootOperationIsNewer(value, currentOperation))) || null;
}

export function rebootDiscoveryDisposition(operationValue, {
  targetOperationId = '',
  knownOperationIds = null,
  initialObservation = false,
  restartInFlight = false,
  currentOperation = null,
} = {}) {
  const operation = rebootOperationFromCommandResult(operationValue);
  if (!operation) return 'none';
  if (String(targetOperationId || '') === operation.operation_id) return 'reconcile';
  // Same operation as the one on screen: merge its own later result instead of
  // treating it as a candidate that has to out-rank itself. A repeat of what is
  // already shown is still nothing to do.
  if (currentOperation && operation.operation_id === String(currentOperation.operation_id || '')) {
    return rebootOperationMerges(operation, currentOperation) ? 'reconcile' : 'ignore';
  }
  if (restartInFlight || knownOperationIds?.has?.(operation.operation_id)) return 'ignore';
  // Never let an older receipt take the screen from a newer one.
  if (currentOperation && !rebootOperationIsNewer(operation, currentOperation)) return 'ignore';
  if (initialObservation && rebootOperationTerminal(operation) && !rebootOperationUnconfirmed(operation)) return 'remember';
  return 'present';
}

export function reconcileRebootOperation(previousValue, incomingValue) {
  const incoming = rebootOperationFromCommandResult(incomingValue);
  const previous = rebootOperationFromCommandResult(previousValue);
  if (!incoming) return previous;
  if (!previous) return incoming;
  if (incoming.operation_id !== previous.operation_id) return previous;
  const previousSequence = Number(previous.latest_sequence) || 0;
  const incomingSequence = Number(incoming.latest_sequence) || 0;
  if (incomingSequence < previousSequence) return previous;
  const previousClock = rebootOperationCatchUpMs(previous);
  const incomingClock = rebootOperationCatchUpMs(incoming);
  const clockAdvanced = Number.isFinite(previousClock) && Number.isFinite(incomingClock)
    && incomingClock > previousClock;
  if (incomingSequence === previousSequence) {
    // A later snapshot whose catch-up clock went backwards is the old answer
    // arriving late; it must not pull a resolved warning back into failure.
    if (Number.isFinite(previousClock) && Number.isFinite(incomingClock) && incomingClock < previousClock) {
      return previous;
    }
    // Repeating a settled verdict must not undo it - unless this round did move
    // on, in which case a fresh catch-up (back to pending) is real news.
    if (!clockAdvanced && rebootOperationTerminal(previous) && !rebootOperationTerminal(incoming)) {
      return previous;
    }
  }
  return incoming;
}

export function rebootPresentationSequence(operation) {
  const ack = operation?.presentation_ack;
  const sequence = Number(ack?.expected_sequence);
  return ack?.required === true && ack.status === 'pending'
    && !rebootOperationTerminal(operation) && Number.isSafeInteger(sequence) && sequence > 0
    ? sequence : null;
}

// A terminal reboot can still carry an unsettled Remote catch-up: the instance
// restarted while the Remote that fronts it stayed on the old code. That is a
// real degradation of the same operation, so the reader must be told instead of
// being shown a clean restart.
//
// Only a result that proves the Remote is on the adopted code clears it. The
// instance reports ``skipped`` when it could not even look (no runtime claim, an
// operator-disabled Remote): that is an absence of evidence, not a recovery, and
// hiding the warning there would tell the operator the gateway is fine while it
// still runs the old commit.
export function rebootRemoteCatchUpRecovered(operation) {
  const remote = operation?.remote || {};
  const status = String(remote.status || '').trim().toLowerCase();
  const reason = String(remote.reason || '').trim().toLowerCase();
  // A restart the instance explicitly could not verify is not a recovery; only
  // an explicit ``false`` counts as evidence against it.
  if (status === 'restarted' && remote.verified !== false) return true;
  // The instance reports these when it found the Remote already on the adopted
  // commit without needing a restart. They are the only ``skipped`` verdicts
  // that are genuinely a success.
  if (status === 'skipped' && reason === 'remote_current') return true;
  return status === 'current';
}

// Turning the Remote off on purpose is not a catch-up failure. The instance
// says so itself (``skipped`` with one of these reasons) and its retry path is
// required to keep honouring that state, so a warning plus a restart button here
// would announce a fault that is a decision and offer an action that cannot run.
const REMOTE_DISABLED_REASONS = new Set([
  'remote_disabled_by_configuration',
  'remote_disabled_by_operator',
]);

export function rebootRemoteCatchUpDisabled(operation) {
  const remote = operation?.remote;
  if (!remote || typeof remote !== 'object') return false;
  return REMOTE_DISABLED_REASONS.has(String(remote.reason || '').trim().toLowerCase());
}

export function rebootRemoteCatchUpProblem(operation) {
  if (!rebootOperationTerminal(operation)) return '';
  const remote = operation?.remote;
  if (!remote || typeof remote !== 'object') return '';
  const status = String(remote.status || '').trim().toLowerCase();
  if (!status) return '';
  if (rebootRemoteCatchUpDisabled(operation)) return '';
  if (rebootRemoteCatchUpRecovered(operation)) return '';
  if (status === 'pending') return '';
  // failed / unconfirmed / skipped / anything else the instance could not prove.
  return status === 'failed' || status === 'unconfirmed' ? status : 'unconfirmed';
}

function plainText(value) {
  // The instance answers commands as HTML. The bar shows its own sentence, so
  // the markup is stripped here instead of being rendered as literal tags.
  return String(value ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/\s+\n/g, '\n')
    .trim();
}

/**
 * What the instance actually answered to the catch-up command.
 *
 * Delivery is not acceptance: a refusal is a perfectly successful command reply.
 * The instance's own sentence is therefore carried to the bar verbatim, so a
 * refusal reads as the reason it gave instead of a generic "requested".
 */
export function rebootCommandReplyText(value) {
  const messages = value?.messages ?? value?.result?.messages;
  if (Array.isArray(messages)) {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const text = plainText(messages[index]?.text);
      if (text) return text;
    }
  }
  for (const candidate of [value?.message, value?.result?.message, value?.raw]) {
    const text = plainText(candidate);
    if (text) return text;
  }
  return '';
}

export function rebootOperationProgressLabel(operation) {
  const progress = Array.isArray(operation?.progress) ? operation.progress : [];
  const latest = progress.reduce((current, item) => (
    Number(item?.sequence) > Number(current?.sequence ?? -1) ? item : current
  ), null);
  return String(latest?.phase || latest?.status || operation?.status || '').trim();
}
