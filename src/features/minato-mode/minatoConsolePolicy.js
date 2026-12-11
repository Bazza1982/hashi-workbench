// Projection rules for the Operations Console.
//
// The console shows three operating surfaces and nothing else: decisions that
// are waiting for a human, the Canvas automation gate, and real issues. These
// helpers keep that projection pure so the components stay thin and the rules
// can be checked without a browser.

const PENDING_APPROVAL_STATES = new Set(['awaiting_approval', 'pending', 'waiting']);

function textOf(value, maximum = 4000) {
  return typeof value === 'string' ? value.trim().slice(0, maximum) : '';
}

function identifier(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * One row per approval gate that is actually waiting on a person.
 *
 * A row without a Canvas id or node id cannot be decided from here, so it is
 * dropped rather than rendered as a button that would always fail.
 */
export function approvalRows(view) {
  const items = Array.isArray(view?.items) ? view.items : [];
  return items.flatMap((item) => {
    const canvasId = identifier(item?.metadata?.canvas_id);
    const nodeId = identifier(item?.ref?.id);
    if (!canvasId || !nodeId || item?.ref?.kind !== 'approval') return [];
    const status = identifier(item?.status);
    const requestRevision = Number(item?.metadata?.request_revision ?? item?.ref?.revision);
    const canvasRevision = Number(item?.metadata?.canvas_revision);
    return [{
      id: identifier(item?.id) || `${canvasId}:${nodeId}`,
      canvasId,
      canvasTitle: textOf(item?.metadata?.canvas_title, 240) || canvasId,
      nodeId,
      title: textOf(item?.title, 240),
      question: textOf(item?.metadata?.question ?? item?.summary, 4000),
      proposedAction: textOf(item?.metadata?.proposed_action, 4000),
      status: PENDING_APPROVAL_STATES.has(status) ? status : 'pending',
      // The proposal this row is about. The decision is refused when the Canvas
      // has moved on to a different one, so the two identities travel with the row.
      requestRevision: Number.isSafeInteger(requestRevision) ? requestRevision : null,
      proposalHash: textOf(item?.metadata?.proposal_hash, 160),
      canvasRevision: Number.isSafeInteger(canvasRevision) ? canvasRevision : null,
    }];
  });
}

function rulesForCanvas(rules, canvasId) {
  const wanted = identifier(canvasId);
  if (!wanted) return [];
  return (Array.isArray(rules) ? rules : []).filter(
    (rule) => identifier(rule?.canvas_id) === wanted,
  );
}

/**
 * What the operator sees about one Canvas: how many of its rules are live.
 *
 * `state` is deliberately coarse. `paused` means HAL confirmed every rule is
 * off, `running` means every rule is on, `partial` is the honest middle, and
 * `unmanaged` means this Canvas has no HAL rule at all (nothing to switch).
 */
export function canvasRuleState({ rules, canvasId } = {}) {
  const scoped = rulesForCanvas(rules, canvasId);
  const enabled = scoped.filter((rule) => rule?.enabled === true).length;
  const total = scoped.length;
  let state = 'unmanaged';
  if (total) {
    if (enabled === total) state = 'running';
    else if (enabled === 0) state = 'paused';
    else state = 'partial';
  }
  return { enabled, total, state };
}

/** Canvas rows for the gate panel, in the order the surface lists them. */
export function canvasControlRows({ view, rules, activeCanvasId } = {}) {
  const items = Array.isArray(view?.items) ? view.items : [];
  return items.flatMap((item) => {
    const canvasId = identifier(item?.ref?.id);
    if (!canvasId) return [];
    const counts = canvasRuleState({ rules, canvasId });
    return [{
      id: identifier(item?.id) || canvasId,
      canvasId,
      title: textOf(item?.title, 240) || canvasId,
      nodeCount: Number(item?.metadata?.node_count) || 0,
      active: identifier(activeCanvasId) === canvasId,
      ...counts,
    }];
  });
}

/**
 * Which HAL rules one click has to move.
 *
 * Only rules that would actually change are returned, so a second click is a
 * no-op instead of a burst of redundant writes. Each entry carries its own
 * instance id when HAL reported one.
 */
export function batchTogglePlan({ rules, canvasId, action, instanceId = '' } = {}) {
  const wanted = action === 'start';
  if (action !== 'start' && action !== 'stop') return [];
  return rulesForCanvas(rules, canvasId)
    .filter((rule) => Boolean(rule?.enabled) !== wanted)
    .filter((rule) => identifier(rule?.rule_id))
    .map((rule) => ({
      ruleId: identifier(rule.rule_id),
      instanceId: identifier(rule?.instance_id || rule?.hal_instance_id) || identifier(instanceId),
    }));
}

function issueId(warning) {
  const agents = Array.isArray(warning?.affected_agents) ? warning.affected_agents : [];
  return [
    textOf(warning?.code, 80),
    textOf(warning?.component, 80),
    agents.map((agent) => textOf(agent, 80)).filter(Boolean).join(','),
  ].join(':');
}

/**
 * One line per distinct issue, with the full text kept intact.
 *
 * The old footer truncated and scrolled; here duplicates collapse to a single
 * readable entry and dismissal is by stable id, so a dismissed issue stays
 * dismissed until the same problem is reported again.
 */
export function issueRows({ warnings = [], dismissed = [] } = {}) {
  const hidden = new Set((Array.isArray(dismissed) ? dismissed : []).map((value) => textOf(value, 300)));
  const seen = new Set();
  const rows = [];
  for (const warning of Array.isArray(warnings) ? warnings : []) {
    const id = issueId(warning);
    // Ignoring hides this occurrence only: the server stamps the occurrence and
    // a later report of the same code arrives with a new one.
    // The server stamps the occurrence and hands it over; a row only falls back
    // to the code identity when the projection arrived without one.
    const instance = textOf(warning?.instance, 300);
    const dismissKey = instance || id;
    if (!id || seen.has(id) || hidden.has(dismissKey)) continue;
    seen.add(id);
    const severity = textOf(warning?.severity, 16).toLowerCase();
    // The footer only showed these three levels; anything else is not something an operator has to act on.
    if (!['critical', 'error', 'warning'].includes(severity)) continue;
    rows.push({
      id,
      instance,
      dismissKey,
      observedAt: textOf(warning?.observed_at, 40),
      code: textOf(warning?.code, 80),
      component: textOf(warning?.component, 80),
      severity,
      summary: textOf(warning?.summary, 4000),
      affectedAgents: (Array.isArray(warning?.affected_agents) ? warning.affected_agents : [])
        .map((agent) => textOf(agent, 80)).filter(Boolean),
      automaticRetry: warning?.automatic_retry === true,
    });
  }
  const rank = { critical: 0, error: 1, warning: 2 };
  return rows.sort((left, right) => rank[left.severity] - rank[right.severity]);
}

/** The exact context an Agent needs to diagnose an issue, without retyping. */
export function issueDispatchText(row, { at = '' } = {}) {
  if (!row) return '';
  const lines = [
    `[minato-issue] ${row.severity.toUpperCase()} ${row.code}`,
    row.component ? `component: ${row.component}` : '',
    row.affectedAgents.length ? `agents: ${row.affectedAgents.join(', ')}` : '',
    row.automaticRetry ? 'automatic_retry: yes' : '',
    at ? `observed_at: ${at}` : '',
    row.summary ? `summary: ${row.summary}` : '',
    'Please diagnose the root cause and report what you changed.',
  ];
  return lines.filter(Boolean).join('\n');
}

/**
 * Whether a Canvas decision still belongs to the proposal this row was drawn
 * from.
 *
 * The server records a decision against the request the Canvas holds right now,
 * so a row that outlived its proposal would silently approve something the
 * human never read. `false` covers "changed" and "cannot be established".
 */
export function approvalStillMatches(row, node) {
  const request = node?.data?.approval_request || null;
  if (!request) return false;
  if (!PENDING_APPROVAL_STATES.has(identifier(node?.data?.approval_status))) return false;
  const shownRevision = Number(row?.requestRevision);
  const liveRevision = Number(request.revision);
  if (!Number.isSafeInteger(shownRevision) || !Number.isSafeInteger(liveRevision)) return false;
  if (shownRevision !== liveRevision) return false;
  const shownHash = textOf(row?.proposalHash, 160);
  return !shownHash || textOf(request.proposal_hash, 160) === shownHash;
}

function agentNames(agents) {
  const names = new Map();
  for (const agent of Array.isArray(agents) ? agents : []) {
    const id = identifier(agent?.id);
    if (!id) continue;
    names.set(id, textOf(agent?.displayName || agent?.name, 120) || id);
  }
  return names;
}

function summaryLine(summary) {
  if (summary?.version !== 1 || !Array.isArray(summary.resources)) return '';
  return summary.resources.map((resource) => {
    const name = textOf(resource?.name || resource?.resource, 200);
    const actions = (Array.isArray(resource?.actions) ? resource.actions : [])
      .map((action) => textOf(action, 40)).filter(Boolean).join(' · ');
    return [name, actions].filter(Boolean).join(' · ');
  }).filter(Boolean).join(' | ');
}

/**
 * Runtime permission requests, one row each, in the order they expire.
 *
 * These are the requests `PermissionPrompt` shows inside a chat: they belong to
 * one Agent session, and the console keeps that identity so it can read and
 * decide through the same endpoints instead of inventing a second path.
 */
export function permissionDecisionRows(entries, { agents = [], now = Date.now() } = {}) {
  const names = agentNames(agents);
  return (Array.isArray(entries) ? entries : []).flatMap((entry) => {
    const request = entry?.request;
    const requestId = identifier(request?.request_id);
    const revision = Number(request?.revision);
    const expiresAt = Number(request?.expires_at);
    const agentId = identifier(entry?.agentId);
    if (!requestId || !agentId || !Number.isSafeInteger(revision) || !Number.isFinite(expiresAt)) return [];
    if (expiresAt * 1000 <= now) return [];
    return [{
      kind: 'permission',
      id: `${agentId}:${requestId}:${revision}`,
      agentId,
      agentName: names.get(agentId) || agentId,
      sessionId: identifier(entry?.sessionId),
      contextGeneration: Number(entry?.contextGeneration),
      requestId,
      revision,
      expiresAt,
      summary: request?.summary && typeof request.summary === 'object' ? request.summary : null,
      summaryLine: summaryLine(request?.summary),
    }];
  }).sort((left, right) => left.expiresAt - right.expiresAt);
}

/** Run questions an Agent is blocked on, with the options as one-click answers. */
export function questionDecisionRows(entries, { agents = [] } = {}) {
  const names = agentNames(agents);
  return (Array.isArray(entries) ? entries : []).flatMap((entry) => {
    const question = entry?.question;
    const questionId = identifier(question?.question_id);
    const agentId = identifier(entry?.agentId);
    if (!questionId || !agentId || question?.state !== 'pending') return [];
    return [{
      kind: 'question',
      id: `${agentId}:${questionId}`,
      agentId,
      agentName: names.get(agentId) || agentId,
      sessionId: identifier(entry?.sessionId),
      contextGeneration: Number(entry?.contextGeneration),
      questionId,
      question: textOf(question?.question, 4000),
      options: (Array.isArray(question?.options) ? question.options : [])
        .flatMap((option) => {
          const id = identifier(option?.id);
          return id ? [{
            id,
            label: textOf(option?.label, 120) || id,
            description: textOf(option?.description, 240),
          }] : [];
        })
        .slice(0, 12),
      allowFreeText: question?.allow_free_text === true,
    }];
  });
}

/** Keep the dismissal list bounded; the newest ids survive. */
export function compactDismissed(dismissed, maximum = 200) {
  const values = (Array.isArray(dismissed) ? dismissed : [])
    .map((value) => textOf(value, 200)).filter(Boolean);
  return [...new Set(values)].slice(-maximum);
}