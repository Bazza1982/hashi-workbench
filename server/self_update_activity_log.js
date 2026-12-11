// User-facing self-update activity log.
//
// Stores concise, human-readable records of every update check, deployment
// start/refusal, lifecycle milestone, cancellation, and terminal outcome in
// <stateDir>/self-update/activity.jsonl. Raw low-level subprocess traces remain
// separate in log.txt for deep operator troubleshooting.
import fs from 'node:fs';
import path from 'node:path';

export const ACTIVITY_LOG_FILENAME = 'activity.jsonl';
const MAX_STORED_ENTRIES = 200;
const ROTATE_THRESHOLD = 250;
const VALID_OUTCOMES = new Set(['info', 'success', 'warning', 'error']);

export function redactSecret(text, secret) {
  const value = String(text || '');
  const token = String(secret || '');
  if (!token) return value;
  return value.split(token).join('\u2022\u2022\u2022');
}

export function isIsoTimestamp(value) {
  const text = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/u.test(text)) return false;
  return Number.isFinite(Date.parse(text));
}

export function formatUtcDateTime(iso) {
  if (!isIsoTimestamp(iso)) return '';
  const date = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} UTC`;
}

export function formatCommitRef(commit, commitDate = '') {
  const short = String(commit || '').trim().slice(0, 7);
  if (!short) return 'unknown';
  const dateText = isIsoTimestamp(commitDate) ? formatUtcDateTime(commitDate).slice(0, 16) + ' UTC' : '';
  return dateText ? `${short} (${dateText})` : short;
}

export function describeErrorCode(errorCode) {
  switch (String(errorCode || '')) {
    case 'update_in_progress': return 'another update is already running';
    case 'remote_not_found': return 'git remote is not configured';
    case 'token_required': return 'GitHub token is not configured';
    case 'fetch_failed': return 'could not fetch from GitHub';
    case 'target_unresolvable': return 'fetched commit could not be resolved';
    case 'target_missing': return 'fetched commit object is missing';
    case 'gate_blocks_update': return 'release safety gate is not ready';
    case 'worktree_status_unknown': return 'could not verify local git status';
    case 'head_branch_mismatch': return 'HEAD does not match the branch tip';
    case 'local_ahead': return 'local checkout has unpublished commits';
    case 'divergent_history': return 'local and remote histories have diverged';
    case 'ancestry_unknown': return 'could not verify commit history';
    case 'local_changes_require_mode': return 'local changes require choosing stash before updating';
    case 'supervisor_legacy': return 'Workbench service needs a one-time restart to activate the safe-update supervisor';
    case 'supervisor_port_mismatch': return 'supervisor port does not match this Workbench server';
    case 'shared_checkout_instances': return 'another Workbench instance is running from this same checkout';
    case 'stash_failed': return 'could not stash local changes';
    case 'acl_setup_failed': return 'could not secure private state directory permissions';
    default: return String(errorCode || 'unknown error');
  }
}

export function appendActivityEntry(activityPath, entry, { secret = '' } = {}) {
  if (!activityPath) return null;
  const at = isIsoTimestamp(entry?.at) ? String(entry.at) : new Date().toISOString();
  const kind = String(entry?.kind || 'update').slice(0, 32);
  const outcome = VALID_OUTCOMES.has(entry?.outcome) ? entry.outcome : 'info';
  const rawMessage = String(entry?.message || '').replace(/\r?\n/gu, ' ').trim().slice(0, 600);
  const message = redactSecret(rawMessage, secret);
  if (!message) return null;
  const record = { at, kind, outcome, message };
  try {
    fs.mkdirSync(path.dirname(activityPath), { recursive: true });
    fs.appendFileSync(activityPath, `${JSON.stringify(record)}\n`, 'utf8');
    // Keep file bounded so reading recent activity stays instant.
    const content = fs.readFileSync(activityPath, 'utf8');
    const lines = content.split(/\r?\n/u).filter(Boolean);
    if (lines.length > ROTATE_THRESHOLD) {
      const kept = lines.slice(-MAX_STORED_ENTRIES);
      const tmp = `${activityPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${kept.join('\n')}\n`, 'utf8');
      fs.renameSync(tmp, activityPath);
    }
  } catch {
    // Activity logging is best-effort and must never break update control paths.
  }
  return record;
}

function synthesizeFallbackEntries({ check = null, lastRun = null, deployed = null } = {}) {
  const entries = [];
  if (check && isIsoTimestamp(check.checkedAt)) {
    const targetRef = formatCommitRef(check.target, check.targetDate);
    const fromRef = formatCommitRef(check.checkoutCommit);
    const branchRef = `${check.remote || 'origin'}/${check.branch || 'main'}`;
    let message = '';
    let outcome = 'info';
    if (check.behind === 0 && check.ahead === 0) {
      outcome = 'success';
      message = `Checked for updates (${branchRef}): already up to date at ${fromRef}.`;
    } else if (typeof check.behind === 'number' && check.behind > 0 && (!check.ahead || check.ahead === 0)) {
      outcome = 'warning';
      message = `Checked for updates (${branchRef}): ${check.behind} commit(s) behind. Current: ${fromRef} -> Latest: ${targetRef}.`;
    } else if (typeof check.ahead === 'number' && check.ahead > 0 && (!check.behind || check.behind === 0)) {
      outcome = 'warning';
      message = `Checked for updates (${branchRef}): local checkout is ${check.ahead} commit(s) ahead of ${branchRef}.`;
    } else if (typeof check.behind === 'number' && typeof check.ahead === 'number') {
      outcome = 'warning';
      message = `Checked for updates (${branchRef}): diverged (${check.ahead} ahead, ${check.behind} behind; current ${fromRef}, latest ${targetRef}).`;
    } else {
      outcome = 'info';
      message = `Checked for updates (${branchRef}): latest remote commit is ${targetRef}.`;
    }
    entries.push({ at: check.checkedAt, kind: 'check', outcome, message });
  }

  if (lastRun && typeof lastRun === 'object') {
    const at = lastRun.completedAt || lastRun.failedAt || lastRun.cancelledAt || lastRun.rolledBackAt || lastRun.updatedAt || lastRun.startedAt;
    if (isIsoTimestamp(at)) {
      const fromShort = String(lastRun.from || '').slice(0, 7) || 'unknown';
      const toShort = String(lastRun.to || '').slice(0, 7) || 'unknown';
      if (lastRun.phase === 'done' && lastRun.verified === true) {
        entries.push({
          at,
          kind: 'update',
          outcome: 'success',
          message: `Previous update completed: ${fromShort} -> ${toShort} (verified on port ${lastRun.port || 'unknown'}).`,
        });
      } else if (lastRun.phase === 'done') {
        entries.push({
          at,
          kind: 'update',
          outcome: 'success',
          message: `Previous update finished: already up to date at ${toShort}.`,
        });
      } else if (lastRun.phase === 'rolled_back') {
        const restored = String(lastRun.restoredTo || lastRun.from || '').slice(0, 7) || 'previous version';
        entries.push({
          at,
          kind: 'update',
          outcome: 'error',
          message: `Previous update failed and automatically rolled back to ${restored}.`,
        });
      } else if (lastRun.phase === 'failed') {
        entries.push({
          at,
          kind: 'update',
          outcome: 'error',
          message: `Previous update failed during ${lastRun.step || 'update'}: ${lastRun.error || 'unknown error'}.`,
        });
      } else if (lastRun.phase === 'cancelled') {
        entries.push({
          at,
          kind: 'cancel',
          outcome: 'warning',
          message: 'Previous update was cancelled before switching versions.',
        });
      } else if (lastRun.phase === 'recovery_required') {
        entries.push({
          at,
          kind: 'update',
          outcome: 'error',
          message: `Previous update requires manual recovery (${lastRun.step || 'cutover'}): ${lastRun.error || 'unknown error'}.`,
        });
      }
    }
  } else if (deployed && deployed.commit && isIsoTimestamp(deployed.verifiedAt || deployed.writtenAt)) {
    entries.push({
      at: deployed.verifiedAt || deployed.writtenAt,
      kind: 'update',
      outcome: 'success',
      message: `Deployed ${String(deployed.branch || 'main')} · ${String(deployed.commit).slice(0, 7)}.`,
    });
  }

  return entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

export function readActivityEntries(activityPath, { limit = 50, fallback = null } = {}) {
  const parsed = [];
  try {
    if (activityPath && fs.existsSync(activityPath)) {
      const content = fs.readFileSync(activityPath, 'utf8');
      const lines = content.split(/\r?\n/u).filter(Boolean);
      for (const line of lines) {
        try {
          const row = JSON.parse(line);
          if (row && typeof row === 'object' && typeof row.message === 'string' && row.message.trim()) {
            parsed.push({
              at: isIsoTimestamp(row.at) ? row.at : '',
              kind: String(row.kind || 'update'),
              outcome: VALID_OUTCOMES.has(row.outcome) ? row.outcome : 'info',
              message: row.message.trim(),
            });
          }
        } catch {
          // Skip malformed line without discarding valid history.
        }
      }
    }
  } catch {
    // Fall back gracefully if unreadable.
  }

  if (parsed.length > 0) {
    // Newest first so the latest check/update result is immediately visible.
    return parsed.slice(-limit).reverse();
  }
  if (fallback) {
    return synthesizeFallbackEntries(fallback).slice(0, limit);
  }
  return [];
}

export function formatActivityEntriesText(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return '';
  return entries
    .map((entry) => {
      const ts = formatUtcDateTime(entry.at) || entry.at || 'unknown time';
      return `[${ts}] ${entry.message}`;
    })
    .join('\n');
}
