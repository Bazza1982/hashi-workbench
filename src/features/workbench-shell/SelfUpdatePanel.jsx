import { useEffect, useId, useRef, useState } from 'react';
import {
  cancelSelfUpdate, checkSelfUpdate, clearSelfUpdateLeftovers, clearSelfUpdateToken,
  describeSelfUpdateRelation,
  fetchSelfUpdateLog, fetchSelfUpdateStatus, fetchSelfUpdateStatusInitial,
  formatSelfUpdateTimestamp, saveSelfUpdateToken, startSelfUpdate,
  selfUpdateIsRunningPhase, selfUpdatePhaseLabelKey, selfUpdateRefusalKey,
  selfUpdateRunKey, selfUpdateTerminalDisplay,
} from './selfUpdateClient.js';
import './self-update.css';

function interpolate(text, values = {}) {
  return Object.entries(values).reduce(
    (result, [key, value]) => result.replaceAll(`{${key}}`, String(value ?? '')),
    String(text || ''),
  );
}

function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`;
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${Math.round(value)} B`;
}

function formatRelationText(relation, ui) {
  if (!relation) return '';
  if (relation.kind === 'up_to_date') return ui.upToDate;
  if (relation.kind === 'behind') {
    const base = interpolate(ui.behindCount, { n: relation.behind });
    if (!relation.targetShort) return base;
    const targetDate = formatSelfUpdateTimestamp(relation.targetDate);
    const targetLabel = interpolate(ui.latestTargetLabel, { commit: relation.targetShort });
    return targetDate ? `${base} (${targetLabel} · ${targetDate})` : `${base} (${targetLabel})`;
  }
  if (relation.kind === 'ahead') {
    return interpolate(ui.aheadCount, { n: relation.ahead });
  }
  if (relation.kind === 'diverged') {
    return interpolate(ui.divergedCount, { ahead: relation.ahead, behind: relation.behind });
  }
  return '';
}

/**
 * Viewport-anchored dialog for the one decision the panel still asks about:
 * how to handle a dirty worktree. It is a fixed overlay with a backdrop, so it
 * is visible wherever the page is scrolled — the previous in-flow block sat
 * below the fold and made the deploy button look unresponsive.
 */
function SelfUpdateDialog({ title, busy, cancelLabel, onCancel, action, children }) {
  const dialogRef = useRef(null);
  const titleId = useId();

  useEffect(() => {
    const node = dialogRef.current;
    if (!node) return;
    if (typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'center' });
    if (typeof node.focus === 'function') node.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const node = dialogRef.current;
    if (!node) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault();
        onCancel();
      }
    };
    node.addEventListener('keydown', onKeyDown);
    return () => node.removeEventListener('keydown', onKeyDown);
  }, [busy, onCancel]);

  return (
    <div className="self-update-overlay" role="presentation">
      <section ref={dialogRef} className="self-update-dialog" role="alertdialog" aria-modal="true"
        aria-labelledby={titleId} tabIndex={-1}>
        <h3 id={titleId}>{title}</h3>
        {children}
        <div className="instance-restart-dialog-actions self-update-choice-actions">
          <button type="button" data-ui-variant="secondary" disabled={busy}
            onClick={onCancel}>{cancelLabel}</button>
          {action}
        </div>
      </section>
    </div>
  );
}

/**
 * Explicit self-update controls for the Workbench system settings panel.
 * Token input is kept in the component; only the server ever stores it and
 * only a masked preview comes back.
 */

// Bounded recovery for the status read that follows an accepted update. The
// server can restart during cutover, so the first read may fail while the
// update itself is fine; the retry stops at the first success.
const ACCEPTED_STATUS_RETRY = { attempts: 5, delayMs: 800 };

export default function SelfUpdatePanel({ ui, readOnly = false, hubManaged = false, statusRetry = ACCEPTED_STATUS_RETRY }) {
  const sectionId = useId();
  const [status, setStatus] = useState(null);
  const [tokenInput, setTokenInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  // `starting` covers the gap between the click and the server reporting a
  // running phase. The deploy button is one-click: the click itself starts
  // pull -> build -> restart, so the panel must show progress immediately
  // instead of asking a second time.
  const [starting, setStarting] = useState(false);
  // After the server answers 202 the update exists on the server. `awaiting`
  // keeps that accepted state on screen while the follow-up status read is
  // retried, so a single failed read cannot drop the panel back to an idle,
  // clickable button with no progress and no error.
  const [awaiting, setAwaiting] = useState(false);
  // A cancel is only a request until the server's own status says the update
  // stopped, so the cancel click has its own pending state.
  const [cancelling, setCancelling] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [cleaningLeftovers, setCleaningLeftovers] = useState(false);
  const [leftoverNotice, setLeftoverNotice] = useState('');
  const [showLog, setShowLog] = useState(false);
  const [logEntries, setLogEntries] = useState(null);
  const [logTail, setLogTail] = useState('');
  const showLogRef = useRef(false);
  const shownRunKeyRef = useRef('');
  const errorRef = useRef(null);
  showLogRef.current = showLog;

  const runningPhase = status?.running?.phase;
  const running = selfUpdateIsRunningPhase(runningPhase);
  // The server's persisted update result is authoritative: derived both after
  // a browser refresh and while polling. Success is never inferred from the
  // current commit matching a requested target.
  const terminal = status && !status.running ? selfUpdateTerminalDisplay(status) : null;
  const terminalRunKey = selfUpdateRunKey(status);
  const refreshLog = async () => {
    try {
      const result = await fetchSelfUpdateLog();
      if (Array.isArray(result?.entries)) {
        setLogEntries(result.entries);
      } else {
        setLogEntries(null);
      }
      setLogTail(result?.tail || '');
    } catch {
      setLogEntries(null);
      setLogTail('');
    }
  };
  const load = async () => {
    try {
      const next = await fetchSelfUpdateStatus();
      setStatus(next);
      if (showLogRef.current) void refreshLog();
      return next;
    } catch {
      return null;
    }
  };

  // Apply a fresh authoritative status read. The accepted state may only go
  // away once the server itself says the update is no longer running: a read
  // that fails (or carries only the pre-click snapshot) must never drop the
  // panel back to an idle, clickable deploy button while the update lives.
  const applyStatus = (next) => {
    setStatus(next);
    if (!selfUpdateIsRunningPhase(next?.running?.phase)) setAwaiting(false);
    if (showLogRef.current) void refreshLog();
    return next;
  };

  // A 202 from /start is the server's acceptance, so the receipt drives the
  // panel from then on. Re-read the status a bounded number of times: one
  // transient failure (the server restarts during cutover) must not leave the
  // panel claiming it is idle. The start request is never sent again.
  const confirmAcceptedStart = async () => {
    try {
      const next = await applyStatus(await fetchSelfUpdateStatusInitial(statusRetry));
      setError('');
      return next;
    } catch {
      // Still accepted: the progress row stays, and the user gets an explicit
      // way to retry instead of a stale, clickable deploy button.
      setError(ui.acceptedProgressUnknown);
      return null;
    }
  };

  // Initial load with bounded retry: refreshing the browser mid-update can
  // land exactly in the server-restart window, where one transient failure
  // must not leave the panel silent. The retry stops at the first success.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const next = await fetchSelfUpdateStatusInitial();
        if (!cancelled) setStatus(next);
      } catch {
        // The user can still press Refresh; no idle polling is started.
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Present each terminal run exactly once from the server's persisted
  // record. A browser refresh loses no state: the same verified record is
  // re-derived, and a completed update is only shown as successful when the
  // sidecar's terminal result says verified === true.
  useEffect(() => {
    if (hubManaged) return;
    if (!terminal || !terminalRunKey || shownRunKeyRef.current === terminalRunKey) return;
    shownRunKeyRef.current = terminalRunKey;
    if (terminal.kind === 'success') {
      let message = interpolate(ui.updatedTo, { commit: String(terminal.commit || '').slice(0, 7) });
      if (terminal.localChanges?.kind === 'stash' && terminal.localChanges.stashRef) {
        message += ` ${interpolate(ui.stashSavedNotice, { ref: terminal.localChanges.stashRef })}`;
      }
      setNotice(message);
    } else if (terminal.kind === 'neutral') {
      setNotice(ui.upToDate);
    } else if (terminal.kind === 'notice') {
      setNotice(ui[terminal.key] || '');
    } else if (terminal.kind === 'error') {
      const label = ui[terminal.key] || ui.updateFailed;
      setError(terminal.detail ? `${label}：${terminal.detail}` : label);
    }
  }, [terminal, terminalRunKey, ui]);

  // Poll while a server-side update is running. Requests may fail briefly
  // while the server restarts; polling continues with the last known state.
  useEffect(() => {
    if (hubManaged || !running) return undefined;
    const id = setInterval(async () => {
      try {
        // A successful read while polling is authoritative: once it reports
        // the update stopped, the accepted state is done being needed.
        applyStatus(await fetchSelfUpdateStatus());
      } catch {
        setStatus((current) => (current ? { ...current } : current));
      }
    }, 2500);
    return () => clearInterval(id);
  }, [runningPhase]); // eslint-disable-line react-hooks/exhaustive-deps

  // A failed start must be readable from where the button is. The message is
  // rendered next to the deploy controls; this pulls it into view when the
  // panel is taller than the viewport.
  useEffect(() => {
    if (!error) return;
    const node = errorRef.current;
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest' });
    }
  }, [error]);

  const handleSaveToken = async () => {
    const token = tokenInput.trim();
    if (!token) return;
    if (token.length < 8 || token.length > 256 || /\s/u.test(token)) {
      setError(ui.tokenInvalid);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await saveSelfUpdateToken(token);
      setTokenInput('');
      setNotice(ui.tokenSaved);
      await load();
    } catch (saveError) {
      setError(saveError?.code === 'token_invalid' ? ui.tokenInvalid : ui.updateFailed);
    } finally {
      setBusy(false);
    }
  };

  const handleClearToken = async () => {
    setBusy(true);
    setError('');
    try {
      await clearSelfUpdateToken();
      setNotice(ui.tokenCleared);
      await load();
    } catch {
      setError(ui.updateFailed);
    } finally {
      setBusy(false);
    }
  };

  const handleCheck = async () => {
    setChecking(true);
    setError('');
    setNotice('');
    try {
      const checkResult = await checkSelfUpdate();
      const refreshed = await load();
      const relation = describeSelfUpdateRelation(refreshed) || describeSelfUpdateRelation(checkResult);
      if (relation) {
        setNotice(formatRelationText(relation, ui));
      } else {
        setError(ui.checkResultUnknown);
      }
    } catch (checkError) {
      const key = selfUpdateRefusalKey(checkError?.code);
      const label = key ? ui[key] : ui.fetchFailed;
      setError(checkError?.detail ? `${label}：${checkError.detail}` : label);
      if (showLogRef.current) void refreshLog();
    } finally {
      setChecking(false);
    }
  };

  const handleStart = async (mode = 'auto') => {
    setChoosing(false);
    setStarting(true);
    setBusy(true);
    setError('');
    setNotice('');
    let accepted = false;
    try {
      await startSelfUpdate(mode);
      accepted = true;
    } catch (startError) {
      // The check may be stale: if the server now wants an explicit local-
      // changes choice, surface the choice dialog instead of a dead-end error.
      if (startError?.code === 'local_changes_require_mode') {
        setChoosing(true);
      } else {
        const key = selfUpdateRefusalKey(startError?.code);
        const label = key ? ui[key] : ui.updateFailed;
        if (startError?.code === 'local_ahead' && startError.localCommits?.length) {
          setError(interpolate(ui.localAheadDetails, {
            current: startError.currentBranch || ui.detachedHead,
            target: startError.targetBranch,
            commits: startError.localCommits.join(', '),
          }));
        } else {
          setError(startError?.detail ? `${label}：${startError.detail}` : label);
        }
      }
      if (showLogRef.current) void refreshLog();
    } finally {
      setBusy(false);
      setStarting(false);
    }
    if (accepted) {
      // The click already did its job. Keep the accepted state visible and
      // recover the status read in the background, without ever re-sending
      // the start request.
      setAwaiting(true);
      await confirmAcceptedStart();
    }
  };

  // One click starts the update. The old flow asked a second time in a block
  // that rendered below the fold, so the button looked dead until the user
  // scrolled. A dirty worktree still needs an explicit handling mode, but that
  // is a real content decision, and its dialog is rendered as a viewport
  // overlay rather than an in-flow block.
  const handleDeployClick = () => {
    setError('');
    setNotice('');
    // Untracked files that the target version never touches are kept in
    // place automatically; tracked changes or conflicting untracked files
    // require an explicit, user-chosen handling mode. Without a fresh
    // classification (no /check yet) the choice is shown whenever the tree
    // is dirty — the user always decides, never a default.
    const classification = status?.localChangesCheck;
    const requiresChoice = Boolean(status?.dirty) && (
      !classification || classification.requiresChoice === true
    );
    if (requiresChoice) {
      setChoosing(true);
      return;
    }
    void handleStart('auto');
  };

  // Cancelling is a request, not a fact. The endpoint only records the
  // cancellation, and it may not even be reachable. In both cases the update
  // can still be running, so the progress row and the accepted state stay and
  // the authoritative status decides when they may go away. This used to
  // clear `awaiting` unconditionally and then fall back to the pre-click
  // snapshot, which put a clickable deploy button back while the update kept
  // running.
  const handleCancel = async () => {
    if (cancelling) return;
    setCancelling(true);
    setError('');
    setNotice('');
    try {
      await cancelSelfUpdate();
    } catch {
      setError(ui.cancelUpdateFailed);
      setCancelling(false);
      return;
    }
    // Accepted: keep showing the running update until the server reports it
    // stopped, and say so explicitly instead of looking like nothing happened.
    setAwaiting(true);
    setNotice(ui.cancelRequestedWaiting);
    try {
      applyStatus(await fetchSelfUpdateStatusInitial(statusRetry));
      setError('');
    } catch {
      // The cancel request went out but the status is unreadable: keep the
      // accepted state and let the user re-read it.
      setError(ui.acceptedProgressUnknown);
    } finally {
      setCancelling(false);
    }
  };

  const handleViewLog = async () => {
    if (showLog) {
      setShowLog(false);
      return;
    }
    await refreshLog();
    setShowLog(true);
  };

  // C: leftover backup dirs are pure garbage but deleting them is never
  // implicit: the panel shows what they cost and asks for one explicit click.
  const leftoverItems = Array.isArray(status?.leftovers?.items) ? status.leftovers.items : [];
  const leftoverTotal = Number(status?.leftovers?.totalBytes) || 0;
  const handleClearLeftovers = async () => {
    if (readOnly || busy || cleaningLeftovers) return;
    setCleaningLeftovers(true);
    setError('');
    setLeftoverNotice('');
    try {
      const result = await clearSelfUpdateLeftovers();
      const freed = result?.freedHuman || formatBytes(result?.freedBytes);
      setLeftoverNotice(result?.removed?.length
        ? interpolate(ui.leftoversCleared, { size: freed, count: result.removed.length })
        : ui.leftoversNothingRemoved);
      if (result?.leftovers) {
        setStatus((previous) => (previous ? { ...previous, leftovers: result.leftovers } : previous));
      }
    } catch (failure) {
      setError(failure?.code === 'update_in_progress' ? ui.leftoversRunning : ui.leftoversFailed);
    } finally {
      setCleaningLeftovers(false);
    }
  };

  const phaseLabelKey = runningPhase ? selfUpdatePhaseLabelKey(runningPhase) : null;
  const phaseLabel = phaseLabelKey && ui[phaseLabelKey] ? ui[phaseLabelKey] : '';
  const canUpdate = Boolean(status && !readOnly && !running);
  // Progress replaces the deploy controls from the click itself, so a slow
  // server hand-off never leaves the button looking dead.
  const showProgress = running || starting || awaiting;
  const versionText = status
    ? `${status.branch || ui.versionUnknown} · ${status.commitShort || ui.versionUnknown}`
    : ui.versionUnknown;
  const commitDateText = formatSelfUpdateTimestamp(status?.commitDate);
  const checkedAtText = formatSelfUpdateTimestamp(status?.checkedAt, { includeSeconds: true });
  const relation = !running ? describeSelfUpdateRelation(status) : null;
  const relationText = formatRelationText(relation, ui);
  const runningBuildText = status?.runtimeSourceCommit
    ? `${String(status.runtimeSourceCommit).slice(0, 7)}`
    : '';
  const checkoutDiffersFromRunning = Boolean(
    status?.runtimeSourceCommit && status?.commit
    && String(status.runtimeSourceCommit).toLowerCase() !== String(status.commit).toLowerCase(),
  );
  const dirtyCount = (status?.trackedChanges?.length || 0) + (status?.untracked?.length || 0);

  if (hubManaged) {
    return (
      <section className="self-update-panel" aria-labelledby={sectionId} data-hub-managed="true">
        <div className="instance-restart-copy">
          <h2 id={sectionId}>{ui.selfUpdateSection}</h2>
          <p>{ui.selfUpdateHubManagedNote}</p>
        </div>
        <div className="self-update-row">
          <span className="self-update-label">
            {ui.currentVersion}: <strong>{versionText}</strong>
            {commitDateText ? <span className="self-update-muted"> ({commitDateText})</span> : null}
          </span>
        </div>
      </section>
    );
  }

  return (
    <section className="self-update-panel" aria-labelledby={sectionId}>
      <div className="instance-restart-copy">
        <h2 id={sectionId}>{ui.selfUpdateSection}</h2>
        <p>{ui.selfUpdateHint}</p>
      </div>

      <div className="self-update-row">
        <span className="self-update-label">
          {ui.tokenLabel}:{' '}
          {status?.configured
            ? <strong>{ui.tokenConfigured} · {status.masked}</strong>
            : <span className="self-update-muted">{ui.tokenMissing}</span>}
        </span>
        <div className="self-update-token-controls">
          <input type="password" value={tokenInput} placeholder={ui.tokenPlaceholder}
            aria-label={ui.tokenLabel} autoComplete="off" disabled={readOnly || busy}
            onChange={(event) => setTokenInput(event.target.value)} />
          <button type="button" data-ui-variant="secondary" disabled={readOnly || busy || !tokenInput.trim()}
            onClick={() => void handleSaveToken()}>{ui.tokenSave}</button>
          <button type="button" data-ui-variant="quiet" disabled={readOnly || busy || !status?.configured}
            onClick={() => void handleClearToken()}>{ui.tokenClear}</button>
        </div>
      </div>

      <div className="self-update-row">
        <span className="self-update-label">
          {ui.currentVersion}: <strong>{versionText}</strong>
          {commitDateText ? <span className="self-update-muted"> ({commitDateText})</span> : null}
        </span>
        {checkoutDiffersFromRunning
          ? <span className="self-update-warning">
              {ui.checkoutLabel} {versionText} · {ui.runningBuildLabel} {runningBuildText}
            </span>
          : null}
        {status?.checkoutStale || status?.gitStatusOk === false
          ? <span className="self-update-warning">{ui.checkoutStale}</span>
          : null}
        {status?.supervisor && !status.supervisor.gateCapable
          ? <span className="self-update-warning">{ui.supervisorLegacyNotice}</span>
          : null}
        {relation && relationText
          ? <span className={relation.kind === 'up_to_date' ? 'self-update-muted' : 'self-update-warning'}>
              {relationText}
            </span>
          : null}
        {status?.remoteHost
          ? <span className="self-update-muted">@ {status.remoteHost}</span>
          : null}
      </div>

      {checkedAtText ? (
        <div className="self-update-row">
          <span className="self-update-muted self-update-meta">
            {interpolate(ui.lastCheckedAt, { time: checkedAtText })}
          </span>
        </div>
      ) : null}

      {status?.dirty ? (
        <details className="self-update-dirty-files">
          <summary className="self-update-warning">
            {ui.dirtyWorktree}
            {dirtyCount > 0 ? ` (${dirtyCount})` : ''}
          </summary>
          <ul className="self-update-dirty-list">
            {(status.trackedChanges || []).map((row) => (
              <li key={`tracked-${row.path}`}><span className="self-update-muted">{ui.dirtyTracked}</span> {row.path}</li>
            ))}
            {(status.untracked || []).map((row) => (
              <li key={`untracked-${row.path}`}><span className="self-update-muted">{ui.dirtyUntracked}</span> {row.path}</li>
            ))}
          </ul>
        </details>
      ) : null}

      {leftoverItems.length > 0 || leftoverNotice ? (
        <div className="self-update-row self-update-leftovers">
          <span className="self-update-label">
            {ui.leftoversLabel}: <strong>{formatBytes(leftoverTotal)}</strong>
            <span className="self-update-muted">
              {' '}({interpolate(ui.leftoversCount, { count: leftoverItems.length })})
            </span>
          </span>
          <details className="self-update-dirty-files">
            <summary className="self-update-muted">{ui.leftoversShow}</summary>
            <ul className="self-update-dirty-list">
              {leftoverItems.map((row) => (
                <li key={`leftover-${row.name}`}>
                  {row.name} <span className="self-update-muted">{formatBytes(row.bytes)}</span>
                </li>
              ))}
            </ul>
          </details>
          <button type="button" data-ui-variant="quiet"
            disabled={readOnly || busy || cleaningLeftovers || leftoverItems.length === 0}
            onClick={() => void handleClearLeftovers()}>
            {cleaningLeftovers ? ui.leftoversCleaning : ui.leftoversCleanup}
          </button>
          {leftoverNotice ? <span className="self-update-muted">{leftoverNotice}</span> : null}
        </div>
      ) : null}

      {showProgress ? (
        <div className="self-update-progress" role="status">
          <span className="self-update-spinner" aria-hidden="true" />
          <span>{phaseLabel || ui.phaseFetching}</span>
          <button type="button" data-ui-variant="quiet" disabled={busy || cancelling}
            onClick={() => void handleCancel()}>{cancelling ? ui.cancellingUpdate : ui.cancelUpdate}</button>
          {/* A failed status read no longer hides the deploy button only to
              reopen it: the accepted state stays, and this re-reads it. */}
          <button type="button" data-ui-variant="quiet" disabled={busy || cancelling}
            onClick={() => void confirmAcceptedStart()}>{ui.refreshVersion}</button>
          {/* The former confirmation copy stays as the in-progress
              explanation: it describes what is happening now, and no longer
              gates the action. */}
          <p className="self-update-muted self-update-progress-note">{ui.deployConfirmEffect}</p>
        </div>
      ) : (
        <div className="instance-restart-buttons">
          <button type="button" data-ui-variant="secondary"
            disabled={readOnly || busy || checking || !status}
            onClick={() => void handleCheck()}>{checking ? ui.checkingUpdate : ui.checkUpdate}</button>
          <button type="button" data-ui-variant="secondary" className="self-update-deploy"
            disabled={!canUpdate || busy || checking}
            onClick={() => handleDeployClick()}>{ui.deployButton}</button>
          <button type="button" data-ui-variant="quiet"
            disabled={readOnly || busy || checking}
            onClick={() => void load()}>{ui.refreshVersion}</button>
        </div>
      )}

      {notice ? <p className="self-update-notice" role="status">{notice}</p> : null}
      {error ? <p ref={errorRef} className="self-update-error" role="alert">{error}</p> : null}

      <button type="button" data-ui-variant="quiet" className="self-update-log-toggle"
        onClick={() => void handleViewLog()}>
        {showLog ? ui.hideLog : ui.viewLog}
      </button>
      {showLog ? (
        Array.isArray(logEntries) ? (
          logEntries.length > 0 ? (
            <ul className="self-update-activity-list" aria-label={ui.viewLog}>
              {logEntries.map((entry, idx) => {
                const when = formatSelfUpdateTimestamp(entry.at, { includeSeconds: true }) || entry.at || '';
                const outcomeClass = `self-update-activity-item self-update-activity-${entry.outcome || 'info'}`;
                return (
                  <li key={`${entry.at || 'na'}-${idx}`} className={outcomeClass}>
                    {when ? <span className="self-update-activity-time">{when}</span> : null}
                    <span className="self-update-activity-message">{entry.message}</span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="self-update-muted self-update-meta">{ui.logEmpty}</p>
          )
        ) : (
          <pre className="self-update-log">{logTail || ui.logEmpty}</pre>
        )
      ) : null}

      {choosing ? (
        <SelfUpdateDialog
          title={ui.localChangesChoiceTitle}
          busy={busy}
          cancelLabel={ui.cancelButton}
          onCancel={() => setChoosing(false)}
          action={(
            <button type="button" data-ui-variant="danger" disabled={busy}
              onClick={() => void handleStart('stash')}>{ui.localChangesOptionStash}</button>
          )}
        >
          <p>{ui.localChangesChoiceEffect}</p>
          <ul className="self-update-dirty-list">
            {(status?.localChangesCheck?.conflicting || []).map((row) => (
              <li key={`conflict-${row.path}`}>{row.path}</li>
            ))}
          </ul>
        </SelfUpdateDialog>
      ) : null}
    </section>
  );
}
