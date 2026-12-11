import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createBrowserCorrelationId } from '../../browserId.js';
import { emitDebugUiEvent, isUiObservabilityInstalled } from '../../uiObservability.js';
import {
  acknowledgeUnreadSnapshot,
  captureUnreadSnapshot,
  confirmedUnreadReads,
  conversationUnreadScope,
  emptyUnreadLedger,
  ledgerCovers,
  mergeUnreadLedgers,
  observeUnreadMessages,
  unreadSummary,
  withdrawUnreadRead,
} from './unreadPolicy.js';
import { createUnreadRemoteStorage, MAX_SYNC_COMMIT_SCOPES } from './unreadRemoteStorage.js';
import { subscribeWorkbenchEvent } from '../workbench-runtime/workbenchEvents.js';
import {
  refreshModeDirtyUnreadMergeDelay,
  refreshModeUnreadPollInterval,
} from '../workbench-runtime/refreshModePolicy.js';
import { startMessagePolling } from '../workbench-runtime/visiblePolling.js';
import { retainEqualEntries } from '../workbench-runtime/stableValuePolicy.js';

function unreadSyncDiagnostic(event, details) {
  if (!isUiObservabilityInstalled()) return;
  try { emitDebugUiEvent('chat_unread.' + event, details); }
  catch { /* State correctness does not depend on optional diagnostics. */ }
}

const EMPTY = Object.freeze([]);
const REMOTE_SYNC_RETRY_MS = 5_000;

const UNREAD_HYDRATION_BATCH_SIZE = 16;
export const UNREAD_SYNC_WARNING_FAILURES = 3;

export function unreadSyncHealth(previous, succeeded) {
  if (succeeded) return { consecutiveFailures: 0, warning: false };
  const consecutiveFailures = Math.min(
    Number.isSafeInteger(previous?.consecutiveFailures) ? previous.consecutiveFailures + 1 : 1,
    Number.MAX_SAFE_INTEGER,
  );
  return {
    consecutiveFailures,
    warning: consecutiveFailures >= UNREAD_SYNC_WARNING_FAILURES,
  };
}

/**
 * The renderer observes visible conversation versions, while the Workbench
 * service is the only persistent owner. A scope is not shown until the first
 * service read has completed, so a fresh page cannot present a guessed count.
 */
export function useConversationUnread(
  connectionContext,
  agents,
  stateMap,
  refreshMode = 'normal',
  conversationRows = EMPTY,
) {
  const [ledgers, setLedgers] = useState({});
  const [syncStatus, setSyncStatus] = useState({});
  const remoteRef = useRef(null);
  const remoteControl = useRef({
    inFlight: false,
    pending: false,
    pendingPoll: false,
    pendingRetryUnavailable: false,
    timer: null,
    nextAttemptAt: 0,
  });
  const remoteHealth = useRef(new Map());
  // A group-level "mark all read" acknowledgement travels through the same sync
  // loop as every other read watermark; the page shows the raised watermark at
  // once and keeps the snapshot it replaced in case the service refuses it.
  const readCandidates = useRef(new Map());
  const readRequests = useRef([]);
  // The ledgers a click replaced, so a refused commit can put the unread back.
  const optimisticReads = useRef(new Map());
  // Scopes whose read was withdrawn because the handle that carried it went
  // away: their pre-click ledgers go back after this render's own merge, which
  // still carries the observation the click was raised under.
  const pendingRestores = useRef(new Map());
  // What each scope holds on its own evidence: the conversation rendered, or the
  // service took the watermark. A refusal gives back only what the click raised
  // on top of this, so a read the person made themselves stands and a watermark
  // that merely followed a repeated message to a newer revision does not.
  const confirmedReads = useRef(new Map());
  const hydratedScopes = useRef(new Set());
  const unavailableScopes = useRef(new Set());
  const departingScopes = useRef(new Map());
  const scopeRef = useRef({});
  // Every known scope per Agent, exactly as the roster header adds them up.
  const agentScopesRef = useRef({});
  const allScopesRef = useRef({});
  const latestRef = useRef({});
  const observationsRef = useRef(new Map());
  const projectionRef = useRef({});
  const encodedLedgersRef = useRef(new WeakMap());
  const encodeLedger = useCallback((ledger) => {
    if (!ledger || typeof ledger !== 'object') return JSON.stringify(ledger);
    const cached = encodedLedgersRef.current.get(ledger);
    if (cached !== undefined) return cached;
    const encoded = JSON.stringify(ledger);
    encodedLedgersRef.current.set(ledger, encoded);
    return encoded;
  }, []);
  const recordConfirmedRead = useCallback((scope, ledger) => {
    if (!scope || !ledger?.entries) return false;
    const recorded = confirmedReads.current.get(scope);
    const entries = { ...(recorded?.entries || {}) };
    let changed = false;
    for (const [id, entry] of Object.entries(ledger.entries)) {
      const previous = Object.hasOwn(entries, id) ? entries[id] : null;
      const previousRead = Number(previous?.readRevision) || 0;
      const readRevision = Math.max(previousRead, Number(entry?.readRevision) || 0);
      const fingerprints = { ...(previous?.fingerprints || {}) };
      let entryChanged = readRevision !== previousRead;
      for (const [fingerprint, marker] of Object.entries(entry?.fingerprints || {})) {
        if (!marker?.read || fingerprints[fingerprint]?.read) continue;
        fingerprints[fingerprint] = { read: true };
        entryChanged = true;
      }
      if (!entryChanged) continue;
      entries[id] = { readRevision, fingerprints };
      changed = true;
    }
    if (changed) confirmedReads.current.set(scope, { entries });
    return changed;
  }, []);
  const baselineId = useRef(null);
  if (!baselineId.current) {
    baselineId.current = createBrowserCorrelationId('page');
  }

  const { scopeByAgent, observed, detailByScope } = useMemo(() => {
    const scopes = {};
    const next = {};
    const details = {};
    for (const agent of agents || EMPTY) {
      const state = stateMap[agent.id] || {};
      scopes[agent.id] = conversationUnreadScope(connectionContext, agent.id, state);
    }
    const rows = [
      ...conversationRows,
      ...(agents || EMPTY).map((agent) => [agent.id, stateMap[agent.id] || {}]),
    ];
    for (const [agentId, state] of rows) {
      const scope = conversationUnreadScope(connectionContext, agentId, state);
      if (!scope) continue;
      const previousDetail = projectionRef.current.detailByScope?.[scope];
      details[scope] = previousDetail?.state === state && previousDetail?.agentId === agentId
        ? previousDetail
        : { agentId, state };
      const options = {
        sessionId: state.sessionId,
        contextGeneration: state.contextGeneration,
        snapshotReady: state.hasTranscriptSnapshot === true && state.historyStatus === 'ready',
        baselineMessages: state.unreadBaselineMessages,
        baselineId: baselineId.current,
        replayComplete: state.unreadReplayComplete,
        replayGap: state.unreadReplayGap,
      };
      const previous = observationsRef.current.get(scope);
      const hydrated = hydratedScopes.current.has(scope);
      const source = {
        ledger: ledgers[scope],
        messages: state.messages || EMPTY,
        hydrated,
        ...options,
      };
      const unchanged = previous
        && Object.keys(source).every((key) => previous.source[key] === source[key]);
      // The Workbench service owns the durable read watermark.  Do not turn
      // the first transcript snapshot into a local "already read" baseline
      // until that watermark has been pulled: doing so erases replies that
      // arrived while every browser/PWA was closed.
      next[scope] = unchanged
        ? previous.observed
        : hydrated
          ? observeUnreadMessages(
            ledgers[scope] || emptyUnreadLedger(),
            source.messages,
            options,
          )
          : ledgers[scope] || emptyUnreadLedger();
      observationsRef.current.set(scope, { source, observed: next[scope] });
    }
    for (const scope of observationsRef.current.keys()) {
      if (!Object.hasOwn(next, scope)) observationsRef.current.delete(scope);
    }
    const projection = {
      scopeByAgent: retainEqualEntries(projectionRef.current.scopeByAgent, scopes),
      observed: retainEqualEntries(projectionRef.current.observed, next),
      detailByScope: retainEqualEntries(projectionRef.current.detailByScope, details),
    };
    projectionRef.current = projection;
    return projection;
  }, [connectionContext, agents, stateMap, ledgers, conversationRows, syncStatus]);

  for (const scope of Object.keys(allScopesRef.current)) {
    if (Object.hasOwn(detailByScope, scope)) continue;
    const candidate = latestRef.current[scope] || ledgers[scope];
    if (candidate) departingScopes.current.set(scope, candidate);
  }
  for (const scope of Object.keys(detailByScope)) {
    departingScopes.current.delete(scope);
  }

  scopeRef.current = scopeByAgent;
  agentScopesRef.current = detailByScope;
  allScopesRef.current = detailByScope;
  latestRef.current = observed;

  useEffect(() => {
    const activeScopes = new Set(Object.keys(detailByScope));
    for (const scope of hydratedScopes.current) {
      if (!activeScopes.has(scope)) hydratedScopes.current.delete(scope);
    }
    for (const scope of unavailableScopes.current) {
      if (!activeScopes.has(scope)) unavailableScopes.current.delete(scope);
    }
  }, [detailByScope]);

  // Show a click's result at once: the ledger it raises reaches the page before
  // the service answers, and the snapshot it replaced is kept so a refused
  // commit can put that unread back.
  const publishOptimisticRead = useCallback((pending, before) => {
    setLedgers((current) => {
      let next = current;
      for (const [scope, entry] of pending) {
        const merged = mergeUnreadLedgers(current[scope] || emptyUnreadLedger(), entry.ledger);
        if (encodeLedger(current[scope]) === encodeLedger(merged)) continue;
        if (next === current) next = { ...current };
        next[scope] = merged;
      }
      return next;
    });
    for (const [scope, entry] of pending) {
      const recorded = optimisticReads.current.get(scope);
      // A second click on the same group keeps the oldest snapshot: that is the
      // state both clicks have to go back to when neither is confirmed.
      if (recorded) { recorded.entry = entry.ledger; continue; }
      optimisticReads.current.set(scope, { entry: entry.ledger, before: before[scope] });
    }
  }, [encodeLedger]);

  // A withdrawn click gives back exactly the read it introduced. Anything the
  // page observed while the commit was travelling keeps counting, so a failure
  // that arrives late never swallows a reply that arrived later.
  const queueReadWithdrawal = useCallback((scope, recorded) => {
    setLedgers((current) => {
      if (!Object.hasOwn(current, scope)) return current;
      const withdrawn = withdrawUnreadRead(
        recorded.entry, recorded.before, current[scope], confirmedReads.current.get(scope),
      );
      if (encodeLedger(current[scope]) === encodeLedger(withdrawn)) return current;
      return { ...current, [scope]: withdrawn };
    });
    // This render's own merge still carries the observation the click was raised
    // under, and that merge only raises watermarks: withdraw once more after it.
    pendingRestores.current.set(scope, recorded);
  }, [encodeLedger]);

  // Only the click that raised this scope's current watermark may withdraw it: a
  // newer click owns the display, and an older failure never cancels it.
  const withdrawOptimisticRead = useCallback((scope, entry) => {
    const recorded = optimisticReads.current.get(scope);
    if (!recorded || recorded.entry !== entry) return;
    optimisticReads.current.delete(scope);
    queueReadWithdrawal(scope, recorded);
  }, [queueReadWithdrawal]);

  // A click is durable only when the exchange that carried it answered. When
  // that exchange goes away with the service handle — a refresh-mode switch
  // closes it and every waiting click is refused — the watermark has to leave
  // with it, or the next ordinary sync uploads a read the page was told failed.
  const withdrawUnconfirmedReads = useCallback(() => {
    if (!optimisticReads.current.size) return;
    const withdrawn = [...optimisticReads.current];
    optimisticReads.current.clear();
    setLedgers((current) => {
      let next = current;
      for (const [scope, recorded] of withdrawn) {
        if (!Object.hasOwn(current, scope)) continue;
        const pulled = withdrawUnreadRead(
          recorded.entry, recorded.before, current[scope], confirmedReads.current.get(scope),
        );
        if (encodeLedger(current[scope]) === encodeLedger(pulled)) continue;
        if (next === current) next = { ...current };
        next[scope] = pulled;
      }
      return next;
    });
    for (const [scope, recorded] of withdrawn) pendingRestores.current.set(scope, recorded);
  }, [encodeLedger]);

  /**
   * A service handle takes its unanswered clicks with it. A click still queued on
   * this page never left it, so it is answered as a plain failure. A click that
   * was already on the wire may have been persisted — its receipt will never
   * come back — so it is answered as unknown and its candidate is dropped: the
   * next handle reads the service back and that read, not a lost receipt,
   * decides what the page shows.
   */
  const retireReadRequests = useCallback(() => {
    const unsettled = readRequests.current;
    readRequests.current = [];
    readCandidates.current.clear();
    withdrawUnconfirmedReads();
    for (const request of unsettled) {
      const failed = [...request.pending.keys()];
      request.resolve(request.sent
        ? { ok: false, undetermined: true, failed, marked: 0, code: 'unread_commit_unverified' }
        : { ok: false, failed, marked: 0, code: 'unread_sync_unavailable' });
    }
  }, [withdrawUnconfirmedReads]);

  /**
   * Settle group acknowledgements against the exchange that carried them.
   * A request is only answered by a response that confirmed the exact candidate
   * it submitted; an older read-only poll, or a response for a different
   * watermark, leaves the request waiting for its own write.
   */
  const settleReadRequests = useCallback(({
    failed = EMPTY, uploaded = null, attempted = null, unverified = EMPTY,
  } = {}) => {
    if (!readRequests.current.length) return;
    const failedScopes = new Set(failed);
    const unsettled = new Set(unverified);
    const carried = uploaded || {};
    const tried = attempted || {};
    const remaining = [];
    // Drop only the candidate this request submitted: a later click may already
    // have replaced it with a newer watermark that still has to be written.
    const dropOwnCandidates = (request) => {
      for (const [scope, entry] of request.pending) {
        if (readCandidates.current.get(scope) === entry.ledger) readCandidates.current.delete(scope);
      }
    };
    // A confirmation settles a click when it carried that exact candidate, or
    // when it carried a newer watermark that already covers it — a click whose
    // candidate was superseded by a later click must still be answered.
    const isConfirmed = (scope, entry) => {
      const value = carried[scope];
      if (value === undefined) return false;
      if (value === entry.serialized) return true;
      try { return ledgerCovers(JSON.parse(value), entry.ledger); } catch { return false; }
    };
    for (const request of readRequests.current) {
      const scopes = [...request.pending.keys()];
      const confirmed = scopes.filter((scope) => isConfirmed(scope, request.pending.get(scope)));
      // A failure only belongs to this click when the failed exchange tried the
      // very candidate this click submitted; a click that arrived later still
      // has its own write to make and must not be answered by it.
      const rejected = scopes.filter((scope) => (
        failedScopes.has(scope) && tried[scope] === request.pending.get(scope).serialized
      ));
      // The service never established whether this write landed. The click gets
      // an honest answer, and its candidate stays: a watermark merge is
      // idempotent, so the next exchange settles it for certain.
      const unknown = scopes.filter((scope) => (
        unsettled.has(scope)
        && tried[scope] === request.pending.get(scope).serialized
        && !confirmed.includes(scope)
      ));
      if (rejected.length || unknown.length) {
        // A receipt that names both failures and records it could not establish
        // is not "nothing happened": the unknown members must be reported as
        // unknown, so the whole answer is undetermined. Only the members the
        // service answered as failed lose their candidate.
        for (const scope of rejected) {
          if (readCandidates.current.get(scope) === request.pending.get(scope).ledger) {
            readCandidates.current.delete(scope);
          }
          withdrawOptimisticRead(scope, request.pending.get(scope).ledger);
        }
        // An unproven write keeps its candidate for the next exchange, but the
        // page must not keep showing unread as read while that is unresolved.
        for (const scope of unknown) withdrawOptimisticRead(scope, request.pending.get(scope).ledger);
        request.resolve({
          ok: false,
          ...(unknown.length ? { undetermined: true } : {}),
          failed: [...new Set([...rejected, ...unknown])],
          committed: confirmed,
          marked: confirmed.length,
          code: unknown.length
            ? 'unread_commit_unverified'
            : (confirmed.length ? 'unread_partial_commit' : 'unread_sync_failed'),
        });
        continue;
      }
      for (const scope of confirmed) {
        const recorded = optimisticReads.current.get(scope);
        if (recorded && recorded.entry === request.pending.get(scope).ledger) {
          optimisticReads.current.delete(scope);
        }
        // The service holds this read now, so it is the floor a refusal of some
        // other click on this scope may not go below.
        recordConfirmedRead(scope, request.pending.get(scope).ledger);
      }
      if (confirmed.length === scopes.length) {
        dropOwnCandidates(request);
        request.resolve({ ok: true, failed: [], marked: scopes.length });
        continue;
      }
      remaining.push(request);
    }
    readRequests.current = remaining;
  }, [recordConfirmedRead, withdrawOptimisticRead]);

  const requestRemoteSync = useCallback(({
    poll = false,
    immediate = false,
    retryUnavailable = false,
  } = {}) => {
    const remote = remoteRef.current;
    if (!remote) return;
    const control = remoteControl.current;
    control.pending = true;
    control.pendingPoll ||= poll;
    control.pendingRetryUnavailable ||= retryUnavailable;
    if (control.pendingRetryUnavailable && !control.inFlight) {
      unavailableScopes.current.clear();
    }
    const hydrationPending = Object.keys(allScopesRef.current)
      .some((scope) => !hydratedScopes.current.has(scope) && !unavailableScopes.current.has(scope));
    if (immediate || hydrationPending) {
      control.nextAttemptAt = 0;
      if (control.timer) {
        globalThis.clearTimeout?.(control.timer);
        control.timer = null;
      }
    }
    // A read-only poll owns nothing a click needs: a group acknowledgement is a
    // user action and must not queue behind it. An exchange that is writing (a
    // merge, or another click's commit) still makes the click wait its turn.
    if (control.timer) return;
    const clickWaiting = readRequests.current.length > 0;
    const writing = control.inFlight > (control.readOnlyInFlight || 0);
    if (control.inFlight && (writing || !clickWaiting)) return;
    const wait = Math.max(0, control.nextAttemptAt - Date.now());
    if (wait > 0) {
      control.timer = globalThis.setTimeout?.(() => {
        control.timer = null;
        if (remoteRef.current !== remote) return;
        const pendingPoll = control.pendingPoll;
        const pendingRetry = control.pendingRetryUnavailable;
        control.pending = false;
        control.pendingPoll = false;
        control.pendingRetryUnavailable = false;
        requestRemoteSync({ poll: pendingPoll, retryUnavailable: pendingRetry });
      }, wait) || null;
      return;
    }

    if (control.pendingRetryUnavailable) {
      unavailableScopes.current.clear();
    }
    const allScopes = Object.keys(allScopesRef.current);
    // One click is one commit. The oldest unanswered click owns this exchange,
    // so two groups clicked in quick succession reach the service as two
    // separate commits instead of being flattened into one write list that the
    // transport would then have to split.
    const claim = readRequests.current.length ? readRequests.current[0].pending : null;
    const claimScopes = claim ? [...claim.keys()] : EMPTY;
    const scopesNeedingHydration = allScopes
      .filter((scope) => !hydratedScopes.current.has(scope) && !unavailableScopes.current.has(scope))
      .slice(0, UNREAD_HYDRATION_BATCH_SIZE);
    // A read-only exchange never uploads a ledger, so a pending group
    // acknowledgement always gets a merge exchange of its own first; the scopes
    // that still need hydrating are read by the exchange after it.
    const pullOnly = claimScopes.length === 0 && scopesNeedingHydration.length > 0;
    const requestedScopes = claimScopes.length
      ? claimScopes
      : pullOnly
        ? scopesNeedingHydration
        : [...new Set([
          ...allScopes.filter((scope) => (
            hydratedScopes.current.has(scope) && !unavailableScopes.current.has(scope)
          )),
          ...departingScopes.current.keys(),
        ])];
    const requestedPoll = control.pendingPoll;
    control.pending = false;
    control.pendingPoll = false;
    control.pendingRetryUnavailable = false;
    if (!requestedScopes.length) return;
    // From here this exchange carries the oldest click: a receipt that never
    // comes back leaves its outcome unknown, not failed.
    if (claim && readRequests.current.length) readRequests.current[0].sent = true;

    const candidates = Object.fromEntries(requestedScopes.map((scope) => [
      scope,
      readCandidates.current.get(scope)
        || latestRef.current[scope]
        || departingScopes.current.get(scope)
        || emptyUnreadLedger(),
    ]));
    // Remember exactly which candidate this exchange put forward per scope, so
    // its success or failure can be attributed to the click that produced it.
    const attempted = Object.fromEntries(requestedScopes.map((scope) => [
      scope, encodeLedger(candidates[scope]),
    ]));
    // A poll of ledgers the service already holds uploads nothing, so it is a
    // read: a click must not queue behind it. An exchange that does send a
    // ledger keeps the write lane, so real commits stay in order.
    const readsOnly = pullOnly
      || (claimScopes.length === 0 && remote.hasUnsent?.(candidates) === false);
    control.inFlight += 1;
    if (readsOnly) control.readOnlyInFlight += 1;
    control.nextAttemptAt = Date.now() + refreshModeDirtyUnreadMergeDelay(refreshMode);

    const finish = () => {
      control.inFlight = Math.max(0, control.inFlight - 1);
      if (readsOnly) control.readOnlyInFlight = Math.max(0, control.readOnlyInFlight - 1);
      // A click's commit may still be travelling next to this read-only poll;
      // whichever finishes last hands over to whatever is pending.
      if (control.inFlight > 0) return;
      // A click that arrived while this exchange was in flight still has its own
      // commit to make; the next exchange picks it up.
      if (readRequests.current.length) control.pending = true;
      if (control.pending && remoteRef.current === remote) {
        const pendingPoll = control.pendingPoll;
        const pendingRetry = control.pendingRetryUnavailable;
        control.pending = false;
        control.pendingPoll = false;
        control.pendingRetryUnavailable = false;
        requestRemoteSync({ poll: pendingPoll, retryUnavailable: pendingRetry });
      }
    };

    if (pullOnly) {
      setSyncStatus((current) => {
        let next = current;
        for (const scope of requestedScopes) {
          if (current[scope] === 'loading') continue;
          if (next === current) next = { ...current };
          next[scope] = 'loading';
        }
        return next;
      });
    }
    const applyCommittedLedgers = (authoritative, healthyScopes) => {
      for (const scope of healthyScopes) {
        remoteHealth.current.delete(scope);
        unavailableScopes.current.delete(scope);
        if (pullOnly && Object.hasOwn(allScopesRef.current, scope)) {
          hydratedScopes.current.add(scope);
        }
        if (!pullOnly && departingScopes.current.get(scope) === candidates[scope]) {
          departingScopes.current.delete(scope);
        }
      }
      if (Object.keys(authoritative).length) {
        setLedgers((current) => {
          let next = current;
          for (const [scope, ledger] of Object.entries(authoritative)) {
            const merged = mergeUnreadLedgers(
              ledger,
              current[scope] || latestRef.current[scope] || emptyUnreadLedger(),
            );
            if (encodeLedger(current[scope]) === encodeLedger(merged)) continue;
            if (next === current) next = { ...current };
            next[scope] = merged;
          }
          return next;
        });
      }
      if (healthyScopes.length) {
        setSyncStatus((current) => {
          let next = current;
          for (const scope of healthyScopes) {
            if (!Object.hasOwn(allScopesRef.current, scope)) continue;
            if (current[scope] === 'ready') continue;
            if (next === current) next = { ...current };
            next[scope] = 'ready';
          }
          return next;
        });
      }
    };

    remote.sync(candidates, {
      poll: pullOnly || requestedPoll,
      pullOnly,
      // The scopes of a click travel as one commit; the transport opens a
      // logical commit when they do not fit in a single request.
      atomic: claimScopes.length > 0,
    }).then(({ ledgers: authoritative, scopeErrors = {}, uploaded = null }) => {
      if (remoteRef.current !== remote) return;
      const healthyScopes = requestedScopes.filter((scope) => !scopeErrors[scope]);
      const errorScopes = requestedScopes.filter((scope) => Boolean(scopeErrors[scope]));
      const recovered = healthyScopes.some(scope => remoteHealth.current.get(scope)?.warning);
      if (recovered) unreadSyncDiagnostic('sync_recovered', { scope_count: healthyScopes.length });
      applyCommittedLedgers(authoritative, healthyScopes);
      if (errorScopes.length) {
        for (const scope of errorScopes) {
          hydratedScopes.current.delete(scope);
          unavailableScopes.current.add(scope);
        }
        setSyncStatus((current) => {
          let next = current;
          for (const scope of errorScopes) {
            if (current[scope] === 'error') continue;
            if (next === current) next = { ...current };
            next[scope] = 'error';
          }
          return next;
        });
      }
      settleReadRequests({ failed: errorScopes, uploaded, attempted });
      const hydrationRemaining = Object.keys(allScopesRef.current).some(
        (scope) => !hydratedScopes.current.has(scope) && !unavailableScopes.current.has(scope),
      );
      // A merge exchange that deferred hydration hands over to a read-only one,
      // so unread counts keep filling in after a group acknowledgement.
      if (healthyScopes.length && (pullOnly || hydrationRemaining)) control.pending = true;
    }).catch((error) => {
      if (remoteRef.current !== remote) return;
      const partial = error?.partialResult;
      if (partial?.ledgers) {
        applyCommittedLedgers(partial.ledgers, partial.committedScopes || []);
      }
      if (partial?.scopeErrors) {
        for (const scope of Object.keys(partial.scopeErrors)) {
          hydratedScopes.current.delete(scope);
          unavailableScopes.current.add(scope);
        }
      }
      // A scope whose outcome the service could not establish is not a failure:
      // it is unknown, and the page must say so instead of counting it as kept.
      const unverified = new Set(partial?.unverifiedScopes || EMPTY);
      const failedSet = partial?.failedScopes
        ? new Set([...partial.failedScopes, ...Object.keys(partial.scopeErrors || {})]
          .filter((scope) => !unverified.has(scope)))
        : new Set(requestedScopes);
      const scopesToFail = requestedScopes.filter(
        (scope) => failedSet.has(scope) || unverified.has(scope),
      );
      settleReadRequests({
        failed: [...failedSet], uploaded: partial?.uploaded || null, attempted, unverified,
      });
      control.nextAttemptAt = Date.now() + REMOTE_SYNC_RETRY_MS;
      const warnedScopes = new Set();
      let newlyWarned = false;
      for (const scope of scopesToFail) {
        const previous = remoteHealth.current.get(scope);
        const health = unreadSyncHealth(previous, false);
        if (health.warning && !previous?.warning) newlyWarned = true;
        remoteHealth.current.set(scope, health);
        if (health.warning) warnedScopes.add(scope);
      }
      if (newlyWarned) unreadSyncDiagnostic('sync_failed', {
        error_code: error?.serverCode || error?.code || 'unread_sync_failed',
        http_status: Number(error?.status) || 0, scope_count: scopesToFail.length,
        operation: pullOnly ? 'read' : 'merge',
      });
      if (!warnedScopes.size) return;
      setSyncStatus((current) => {
        let next = current;
        for (const scope of warnedScopes) {
          if (current[scope] === 'error') continue;
          if (next === current) next = { ...current };
          next[scope] = 'error';
        }
        return next;
      });
    }).finally(finish);
  }, [encodeLedger, refreshMode]);

  useEffect(() => {
    const remote = createUnreadRemoteStorage();
    remoteRef.current = remote;
    hydratedScopes.current.clear();
    unavailableScopes.current.clear();
    remoteControl.current = {
      // A click's commit no longer waits for a read-only poll already in flight,
      // so exchanges are counted and the last one to finish hands over.
      inFlight: 0,
      readOnlyInFlight: 0,
      pending: false,
      pendingPoll: false,
      pendingRetryUnavailable: false,
      timer: null,
      nextAttemptAt: 0,
    };
    remoteHealth.current.clear();
    setSyncStatus({});
    // A pending group acknowledgement belongs to the previous service handle,
    // and so does the read it raised: neither may outlive it.
    retireReadRequests();

    const unsubscribeRemote = subscribeWorkbenchEvent([
      'workbench.chat_unread.changed',
      'canvas.events.reset',
    ], () => requestRemoteSync({ poll: true, retryUnavailable: true }));
    const refresh = () => {
      if (globalThis.document?.visibilityState === 'hidden') return;
      requestRemoteSync({ poll: true, retryUnavailable: true });
    };
    const stopRemotePoll = startMessagePolling(
      (resumed) => requestRemoteSync({ poll: true, resumed, retryUnavailable: Boolean(resumed) }),
      refreshModeUnreadPollInterval(refreshMode),
    );
    globalThis.addEventListener?.('focus', refresh);
    requestRemoteSync({ poll: true });

    return () => {
      const control = remoteControl.current;
      if (control.timer) globalThis.clearTimeout?.(control.timer);
      unsubscribeRemote();
      remote.close();
      if (remoteRef.current === remote) remoteRef.current = null;
      remoteControl.current = {
        inFlight: 0,
        readOnlyInFlight: 0,
        pending: false,
        pendingPoll: false,
        pendingRetryUnavailable: false,
        timer: null,
        nextAttemptAt: 0,
      };
      remoteHealth.current.clear();
      hydratedScopes.current.clear();
      unavailableScopes.current.clear();
      departingScopes.current.clear();
      retireReadRequests();
      stopRemotePoll();
      globalThis.removeEventListener?.('focus', refresh);
    };
  }, [refreshMode, requestRemoteSync, retireReadRequests]);

  useEffect(() => {
    setLedgers((current) => {
      let next = current;
      for (const [scope, ledger] of Object.entries(observed)) {
        const merged = mergeUnreadLedgers(
          current[scope] || emptyUnreadLedger(),
          ledger,
        );
        if (encodeLedger(current[scope]) === encodeLedger(merged)) continue;
        if (next === current) next = { ...current };
        next[scope] = merged;
      }
      return next;
    });
    requestRemoteSync();
  }, [observed, requestRemoteSync, encodeLedger]);

  // The commit that closes a service handle still merges the observation the
  // withdrawn click was raised under, and that merge only ever raises a
  // watermark. Withdraw the click's read once more after it has run — only that
  // read, so unread that arrived meanwhile keeps counting.
  useEffect(() => {
    if (!pendingRestores.current.size) return;
    const restores = [...pendingRestores.current];
    pendingRestores.current.clear();
    setLedgers((current) => {
      let next = current;
      for (const [scope, recorded] of restores) {
        if (!Object.hasOwn(current, scope)) continue;
        const withdrawn = withdrawUnreadRead(
          recorded.entry, recorded.before, current[scope], confirmedReads.current.get(scope),
        );
        if (encodeLedger(current[scope]) === encodeLedger(withdrawn)) continue;
        if (next === current) next = { ...current };
        next[scope] = withdrawn;
      }
      return next;
    });
  });

  const captureRendered = useCallback((agentId) => {
    const scope = scopeRef.current[agentId];
    const ledger = latestRef.current[scope] || emptyUnreadLedger();
    const optimistic = optimisticReads.current.get(scope);
    // Capture the conversation read independently of a pending group click.
    // This includes only the revisions and fingerprints known at this render.
    const withoutGroupRead = optimistic
      ? withdrawUnreadRead(optimistic.entry, optimistic.before, ledger, confirmedReads.current.get(scope))
      : ledger;
    return captureUnreadSnapshot(withoutGroupRead, scope);
  }, []);

  const acknowledgeRendered = useCallback((snapshot) => {
    if (!snapshot?.scopeToken
      || !Object.values(scopeRef.current).includes(snapshot.scopeToken)) return;
    const scope = snapshot.scopeToken;
    const ledger = latestRef.current[scope];
    if (!ledger) return;
    const next = acknowledgeUnreadSnapshot(ledger, snapshot, scope);
    // The conversation rendered, so the versions this snapshot covered have now
    // been seen by the person — even when a click already put the same read on
    // the page. Only those versions: what the page shows as read for a message
    // that arrived after the capture is the click's, not this render's.
    const confirmed = recordConfirmedRead(scope, confirmedUnreadReads(snapshot));
    if (next === ledger) {
      // A click may already show these versions as read. Queue a sync for the
      // conversation's own evidence, even if rejecting the click changes no badge.
      if (confirmed && optimisticReads.current.has(scope)) requestRemoteSync({ immediate: true });
      return;
    }

    // Publish the read high-water to the remote candidate immediately. Waiting
    // for React's next render can leave the page showing "read" while a quick
    // close drops the only durable update.
    latestRef.current = { ...latestRef.current, [scope]: next };
    setLedgers((current) => ({ ...current, [scope]: mergeUnreadLedgers(
      current[scope] || emptyUnreadLedger(),
      next,
    ) }));
    requestRemoteSync({ immediate: true });
  }, [recordConfirmedRead, requestRemoteSync]);

  /**
   * Acknowledge every unread item currently known for these agents in one batch.
   * A member's header total adds up every known Session, so the acknowledgement
   * covers exactly those scopes: the open conversation plus any background
   * Session with unread of its own. The page shows the group as read as soon as
   * it is clicked; a scope the service refuses, or whose outcome it cannot
   * establish, gets its unread back, and the outcome always describes what the
   * service actually persisted.
   */
  const markAgentsRead = useCallback((agentIds = EMPTY) => {
    const remote = remoteRef.current;
    const pending = new Map();
    const addScope = (scope) => {
      if (!scope || pending.has(scope)) return;
      const ledger = latestRef.current[scope];
      if (!ledger) return;
      const next = acknowledgeUnreadSnapshot(ledger, captureUnreadSnapshot(ledger, scope), scope);
      const serialized = encodeLedger(next);
      if (serialized === encodeLedger(ledger)) return;
      pending.set(scope, { serialized, ledger: next });
    };
    for (const agentId of agentIds) {
      for (const [scope, detail] of Object.entries(agentScopesRef.current)) {
        if (detail.agentId === agentId) addScope(scope);
      }
      addScope(scopeRef.current[agentId]);
    }
    const scopes = [...pending.keys()];
    if (!scopes.length) return Promise.resolve({ ok: true, failed: [], marked: 0 });
    if (!remote) {
      return Promise.resolve({ ok: false, failed: scopes, marked: 0, code: 'unread_sync_unavailable' });
    }
    // One click is one atomic commit on the service, however many requests it
    // takes to transmit. Only an action larger than the service's own state
    // bound is refused, and a valid roster cannot reach it.
    if (scopes.length > MAX_SYNC_COMMIT_SCOPES) {
      return Promise.resolve({
        ok: false, failed: scopes, marked: 0, code: 'unread_group_scope_limit',
      });
    }
    for (const [scope, entry] of pending) readCandidates.current.set(scope, entry.ledger);
    // The click is the page's own action, so the page shows it done now: the red
    // dots and the group totals go to zero before the service answers, while the
    // watermarks it raised are exactly what the next exchange has to confirm.
    // Unread that arrives during that exchange still counts, because a published
    // ledger is merged with what the page observes on every render.
    const before = Object.fromEntries(
      [...pending.keys()].map((scope) => [scope, latestRef.current[scope] || emptyUnreadLedger()]),
    );
    publishOptimisticRead(pending, before);
    const settled = new Promise((resolve) => {
      readRequests.current.push({ pending, resolve });
    });
    requestRemoteSync({ immediate: true });
    return settled;
  }, [encodeLedger, publishOptimisticRead, requestRemoteSync]);

  const unreadByAgent = useMemo(() => Object.fromEntries((agents || EMPTY).map((agent) => {
    const scope = scopeByAgent[agent.id];
    const relevantScopes = Object.entries(detailByScope)
      .filter(([, detail]) => detail.agentId === agent.id)
      .map(([key]) => key);
    const missingScope = !scope
      && (stateMap[agent.id]?.hasTranscriptSnapshot || stateMap[agent.id]?.messages?.length);
    const hydrated = relevantScopes.length > 0
      && relevantScopes.every((key) => hydratedScopes.current.has(key));
    const syncError = relevantScopes.some((key) => syncStatus[key] === 'error');
    const summaries = relevantScopes.map((key) => unreadSummary(observed[key]));
    const incomplete = Boolean(
      missingScope || syncError || summaries.some((summary) => summary.incomplete)
    );
    if (!hydrated) {
      return [agent.id, {
        count: 0,
        incomplete,
        badge: '',
        loading: Boolean(relevantScopes.length),
        cacheError: false,
        storageError: syncError,
        syncError,
      }];
    }
    const count = summaries.reduce((total, summary) => total + summary.count, 0);
    return [agent.id, {
      count,
      incomplete,
      badge: count > 99 ? '99+' : count ? String(count) : '',
      loading: false,
      cacheError: false,
      storageError: syncError,
      syncError,
    }];
  })), [agents, scopeByAgent, observed, stateMap, syncStatus, detailByScope]);

  return {
    unreadByAgent,
    scopeByAgent,
    captureRendered,
    acknowledgeRendered,
    markAgentsRead,
  };
}
