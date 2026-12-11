import { issueBaseKey, issueObservedAt } from './minato_issue_dismissals.js';

const DISPLAYED_SEVERITIES = new Set(['warning', 'error', 'critical']);
const SEVERITY_ORDER = Object.freeze({ critical: 0, error: 1, warning: 2 });

// A startup warning says a component failed to come up. Once the same health
// read reports that component healthy, the warning is history and Minato drops
// it instead of asking an operator to dismiss something that fixed itself. One
// entry per component we can corroborate from the payload already fetched: no
// extra probe, and no guessing for components we cannot see.
const RECOVERY_EVIDENCE = Object.freeze({
  remote: health => health?.remote?.available === true,
});

function boundedText(value, maximum) {
  return typeof value === 'string' ? value.trim().slice(0, maximum) : '';
}

function affectedAgents(issue) {
  const values = Array.isArray(issue?.details?.agents) ? issue.details.agents : [];
  return [...new Set(values
    .filter(value => typeof value === 'string' && value.trim().length > 0
      && value.trim().length <= 80)
    .map(value => value.trim()))].sort();
}

function recovered(issue, health) {
  const probe = RECOVERY_EVIDENCE[boundedText(issue?.component, 80)];
  if (!probe) return false;
  try {
    return probe(health) === true;
  } catch {
    return false;
  }
}

// Every issue this health read still reports, with the occurrence fingerprint
// it carries. Recovery filtering happens here, so "what is live" is one answer
// shared by the projection and by dismissal.
function liveOccurrences(health, { dismissals = null, source = '' } = {}) {
  const issues = Array.isArray(health?.issues) ? health.issues : [];
  const bases = new Set();
  const instances = new Set();
  const rows = [];
  issues.forEach((issue, index) => {
    const code = boundedText(issue?.code, 80);
    const component = boundedText(issue?.component, 80);
    const severity = boundedText(issue?.severity, 16).toLowerCase();
    if (!code || !DISPLAYED_SEVERITIES.has(severity)) return;
    if (recovered(issue, health)) return;
    const agents = affectedAgents(issue);
    const warning = {
      id: `${code}:${component}:${agents.join(',')}`,
      code,
      component,
      severity,
      summary: boundedText(issue?.summary, 500),
      affected_agents: agents,
      automatic_retry: issue?.automatic_retry === true,
      observed_at: issueObservedAt(issue),
    };
    // Live issues stay "active" even while dismissed: their occurrence stamp
    // must not lapse, or the dismissal would stop matching on the next poll.
    bases.add(issueBaseKey(warning, source));
    const instance = dismissals ? dismissals.instanceOf(warning, source) : '';
    if (instance) instances.add(instance);
    rows.push({ index, instance, warning: instance ? { ...warning, instance } : warning });
  });
  return { rows, bases, instances };
}

/**
 * Decide whether a health read may be attributed to the connection it started on.
 *
 * The gateway request is pinned to that connection, so the payload describes the
 * instance it was asked for — not whatever the operator selected while the read
 * was in flight. Handing such a payload to the new selection would stamp one
 * instance's alerts with the other's identity, and an "Ignore" on that row would
 * silence the new instance's report of the same code.
 */
export function settleBoundIssueRead({ boundId = '', currentId = '', health = null } = {}) {
  if (String(boundId || '') !== String(currentId || '')) {
    return { stale: true, health: null, source: '' };
  }
  const source = String(boundId || '').toLowerCase()
    || String(health?.instance_id || 'hashi').toLowerCase();
  return { stale: false, health, source };
}

/** The fingerprints this health read is currently reporting, dismissed or not. */
export function activeIssueInstances(health, { dismissals = null, source = '' } = {}) {
  if (!dismissals) return new Set();
  const { bases, instances } = liveOccurrences(health, { dismissals, source });
  // Reading answers "what is live" exactly as the projection does, so an
  // occurrence this read no longer reports has ended here too. Without retiring
  // its first-seen stamp the next report of the same code would inherit the old
  // stamp, and a page still holding the old row would hide the new report.
  dismissals.retainActive?.(bases, source);
  return instances;
}

/**
 * Project active HASHI health issues into a small, presentation-safe queue.
 *
 * `dismissals` (a MinatoIssueDismissals) hides the occurrence a reader already
 * put away while leaving a later occurrence of the same code visible, and
 * `source` names the HASHI connection the issues belong to.
 */
export function projectOperationalWarnings(health, { dismissals = null, source = '' } = {}) {
  const { rows, bases } = liveOccurrences(health, { dismissals, source });
  const visible = rows
    .filter(({ instance }) => !(dismissals && instance && dismissals.has(instance)))
    .sort((left, right) => (SEVERITY_ORDER[left.warning.severity] - SEVERITY_ORDER[right.warning.severity])
      || left.index - right.index);

  dismissals?.retainActive?.(bases, source);
  const seen = new Set();
  return visible.flatMap(({ warning }) => {
    if (seen.has(warning.id)) return [];
    seen.add(warning.id);
    return [warning];
  });
}

/**
 * Ignore one occurrence, by the fingerprint the reader was given.
 *
 * The fingerprint is never derived here: a client holding an older row posts a
 * stamp that is no longer live, and that must be refused rather than resolved to
 * whatever the same code is reporting now.
 */
export function dismissIssueOccurrence(dismissals, health, {
  instance = '', code = '', component = '', source = '',
} = {}) {
  // Never clip what the caller posted: a shortened value matches no live
  // occurrence and is refused as if the alert had gone away. Clipping is what
  // made a long fingerprint impossible to dismiss.
  const wanted = typeof instance === 'string' ? instance.trim() : '';
  if (!wanted) return { ok: false, status: 400, error_code: 'issue_instance_required' };
  if (!dismissals) return { ok: false, status: 503, error_code: 'issue_dismissals_unavailable' };
  const live = activeIssueInstances(health, { dismissals, source });
  if (!live.has(wanted)) {
    return { ok: false, status: 409, error_code: 'issue_occurrence_not_active' };
  }
  const recorded = dismissals.record(wanted, { code, component });
  if (!recorded) return { ok: false, status: 400, error_code: 'issue_instance_required' };
  return { ok: true, instance: recorded };
}