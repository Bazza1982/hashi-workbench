/**
 * Client for the Workbench self-update API plus pure presentation policies.
 * Kept separate from the React panel so policies stay testable without a DOM.
 */
// Includes legacy phases ('switching', 'restarting') that an already-running
// sidecar from a previous build may still report during its final update, so
// the UI keeps polling until those old runs reach a terminal phase.
const RUNNING_PHASES = ['queued', 'fetching', 'switching', 'staging', 'installing', 'building', 'preflight', 'cutover', 'verifying', 'restarting', 'rolling_back'];

export function selfUpdateRefusalKey(errorCode) {
  switch (String(errorCode || '')) {
    case 'token_required': return 'updateFailed';
    case 'local_ahead': return 'localAhead';
    case 'ancestry_unknown': return 'localAhead';
    case 'fetch_failed': return 'fetchFailed';
    case 'remote_not_found': return 'remoteNotFound';
    case 'worktree_dirty': return 'dirtyWorktree';
    case 'local_changes_require_mode': return 'localChangesRequireMode';
    case 'stash_failed': return 'localChangesStashFailed';
    case 'update_in_progress': return 'updateInProgress';
    case 'gate_blocks_update': return 'gateBlocked';
    case 'shared_checkout_instances': return 'updateSharedCheckout';
    case 'head_branch_mismatch': return 'localAhead';
    case 'divergent_history': return 'localAhead';
    case 'supervisor_legacy': return 'supervisorLegacy';
    case 'supervisor_protocol_unsupported': return 'supervisorLegacy';
    case 'supervisor_port_mismatch': return 'supervisorPortMismatch';
    default: return null;
  }
}

export function selfUpdatePhaseLabelKey(phase) {
  if (RUNNING_PHASES.includes(phase)) {
    const camel = phase.replace(/_(.)/gu, (_match, ch) => ch.toUpperCase());
    return `phase${camel[0].toUpperCase()}${camel.slice(1)}`;
  }
  if (phase === 'done') return 'updatedTo';
  if (phase === 'cancelled') return 'updateCancelled';
  if (phase === 'failed') return 'updateFailed';
  return null;
}

export function selfUpdateIsRunningPhase(phase) {
  return RUNNING_PHASES.includes(phase);
}

const TERMINAL_FRESHNESS_MS = 24 * 60 * 60 * 1000;

/**
 * True only when the running server process itself reports the commit the
 * record claims. A historical verified lastRun is preserved and presented,
 * but without runtime corroboration it must never trigger a "the current
 * update succeeded" notice (P1-03/P2: a missing runtime identity is not
 * proof either).
 */
export function selfUpdateRecordCorroboratesRuntime(status, recordedCommit) {
  const runtime = String(status?.runtimeSourceCommit || '').toLowerCase();
  if (!runtime) return false;
  return runtime === String(recordedCommit).toLowerCase();
}

/**
 * Authoritative presentation of the server's persisted update result. The
 * panel derives its display from this record both after a browser refresh and
 * while polling, so the six terminal states (running / completed & verified /
 * cancelled / failed before cutover / rolled back / recovery required) always
 * come from the verified server record. Success is ONLY reported from the
 * sidecar's verified terminal result (verified === true) AND the running
 * process corroborating the recorded commit - never by comparing the current
 * commit to a requested target, and never from a stale record after the tree
 * was rebuilt from a different commit.
 */
export function selfUpdateTerminalDisplay(status, { now = Date.now() } = {}) {
  const lastRun = status?.lastRun;
  if (!lastRun) return null;
  const phase = String(lastRun.phase || '');
  const completedAt = lastRun.completedAt || lastRun.cancelledAt || lastRun.failedAt || lastRun.rolledBackAt || '';
  const ageMs = completedAt ? now - Date.parse(completedAt) : 0;
  if (!Number.isFinite(ageMs) || ageMs > TERMINAL_FRESHNESS_MS) return null;
  if (phase === 'done') {
    if (lastRun.verified === true && lastRun.to) {
      if (!selfUpdateRecordCorroboratesRuntime(status, lastRun.to)) {
        return { kind: 'notice', key: 'updateRecordMismatch' };
      }
      return {
        kind: 'success', commit: lastRun.to,
        localChanges: lastRun.localChanges || null,
      };
    }
    return { kind: 'neutral' };
  }
  if (phase === 'cancelled') return { kind: 'notice', key: 'updateCancelled' };
  if (phase === 'failed') {
    return { kind: 'error', key: 'updateFailed', detail: String(lastRun.error || lastRun.step || '') };
  }
  if (phase === 'rolled_back') return { kind: 'error', key: 'updateRolledBack' };
  if (phase === 'recovery_required') return { kind: 'error', key: 'updateRecoveryRequired' };
  return null;
}

/**
 * Stable identity of the last persisted run, used to present each run's
 * result exactly once (no repeated notifications across polls or refreshes).
 */
export function selfUpdateRunKey(status) {
  const lastRun = status?.lastRun;
  if (!lastRun) return '';
  return `${lastRun.phase}@${lastRun.startedAt || lastRun.completedAt || lastRun.cancelledAt || lastRun.failedAt || lastRun.rolledBackAt || ''}`;
}

export function formatSelfUpdateTimestamp(iso, { includeSeconds = false } = {}) {
  const raw = String(iso || '').trim();
  if (!raw) return '';
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return '';
  const date = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  const base = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return includeSeconds ? `${base}:${pad(date.getSeconds())}` : base;
}

/**
 * Normalize commit-distance metadata from /status or /check into a single
 * unambiguous presentation state (avoiding "Behind by 0 commits" when ahead > 0).
 */
export function describeSelfUpdateRelation(status) {
  if (!status || typeof status !== 'object') return null;
  const behind = typeof status.behind === 'number' && Number.isFinite(status.behind) ? status.behind : null;
  const ahead = typeof status.ahead === 'number' && Number.isFinite(status.ahead) ? status.ahead : null;
  if (behind === null && ahead === null) return null;
  const targetCommit = String(status.targetCommit || status.target || '').trim();
  const targetShort = String(status.targetCommitShort || status.targetShort || targetCommit.slice(0, 7)).trim();
  const targetDate = String(status.targetCommitDate || status.targetDate || '').trim();
  if (behind === 0 && (ahead === 0 || ahead === null)) {
    return { kind: 'up_to_date', behind: 0, ahead: 0, targetShort, targetDate };
  }
  if ((behind ?? 0) > 0 && (ahead ?? 0) > 0) {
    return { kind: 'diverged', behind, ahead, targetShort, targetDate };
  }
  if ((behind ?? 0) > 0) {
    return { kind: 'behind', behind, ahead: 0, targetShort, targetDate };
  }
  if ((ahead ?? 0) > 0) {
    return { kind: 'ahead', behind: 0, ahead, targetShort, targetDate };
  }
  return null;
}

async function postJson(url, body) {
  const response = await fetch(url, {
    method: 'POST', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body === undefined ? '{}' : JSON.stringify(body),
  });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(value.error_code || `self_update_${response.status}`);
    error.code = value.error_code || `self_update_${response.status}`;
    error.detail = typeof value.detail === 'string' ? value.detail.trim() : '';
    if (error.code === 'local_ahead') {
      error.currentBranch = value.current_branch;
      error.targetBranch = value.target_branch;
      error.localCommits = Array.isArray(value.local_commits) ? value.local_commits : [];
    }
    throw error;
  }
  return value;
}

export async function fetchSelfUpdateStatus() {
  const response = await fetch('/api/self-update/status', {
    headers: { Accept: 'application/json' }, cache: 'no-store',
  });
  if (!response.ok) throw new Error(`self_update_status_${response.status}`);
  return response.json();
}

/**
 * Initial status fetch with a bounded retry. Right after a browser refresh
 * the server may be mid-restart (self-update cutover), so a single transient
 * failure must not leave the panel silent while an update keeps running.
 * Retries stop as soon as the first fetch succeeds; there is no idle polling.
 */
export async function fetchSelfUpdateStatusInitial({ attempts = 10, delayMs = 2500 } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await fetchSelfUpdateStatus();
    } catch (error) {
      lastError = error;
    }
    if (attempt < attempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError || new Error('self_update_status_unavailable');
}

export function checkSelfUpdate() {
  return postJson('/api/self-update/check');
}

export function saveSelfUpdateToken(token) {
  return postJson('/api/self-update/token', { token });
}

export async function clearSelfUpdateToken() {
  const response = await fetch('/api/self-update/token', { method: 'DELETE', cache: 'no-store' });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(value.error_code || `self_update_${response.status}`);
    error.code = value.error_code || `self_update_${response.status}`;
    throw error;
  }
  return value;
}

export function startSelfUpdate(mode = 'auto') {
  return postJson('/api/self-update/start', { mode });
}

export function cancelSelfUpdate() {
  return postJson('/api/self-update/cancel');
}

/**
 * Remove the leftover backup directories the status payload reports. The
 * server applies the updater's own policy and refuses while an update runs.
 */
export function clearSelfUpdateLeftovers() {
  return postJson('/api/self-update/leftovers/cleanup');
}

export async function fetchSelfUpdateLog() {
  const response = await fetch('/api/self-update/log', { cache: 'no-store' });
  if (!response.ok) throw new Error(`self_update_log_${response.status}`);
  return response.json();
}
