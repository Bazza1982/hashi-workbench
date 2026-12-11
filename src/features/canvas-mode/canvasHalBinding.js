export { resetHalNodeBinding } from '../../../shared/canvas_hal_binding.js';

/** Opening a Canvas lets the server confirm its saved HAL bindings. */
export async function requestHalCanvasActivation({
  canvasId, fetchImpl = globalThis.fetch,
}) {
  if (!canvasId) return null;
  try {
    const response = await fetchImpl(
      `/api/hal/canvases/${encodeURIComponent(canvasId)}/activate`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({}),
      },
    );
    if (!response?.ok) return null;
    const receipt = await response.json();
    return receipt?.ok === true && receipt.active_canvas_id === canvasId ? receipt : null;
  } catch {
    return null;
  }
}

export function linkedHalRules(nodes) {
  return (Array.isArray(nodes) ? nodes : []).filter(
    (node) => node?.type === 'hal' && Boolean(node?.data?.hal_rule_id),
  );
}

/**
 * Why a HAL node is — or is not — bound to the rule it points at.
 *
 * A rule id stored on the node proves nothing: the rule may be gone, may still
 * carry a legacy migration binding without a canvas/node, may belong to another
 * Canvas, or may never have been confirmed against the Canvas's real node list.
 * The Canvas is the source of truth, so only an exact, confirmed binding counts.
 */
export function halRuleBinding({ node, rule, canvasId } = {}) {
  if (!String(node?.data?.hal_rule_id || '').trim()) {
    return { state: 'unbound', reason: 'no_rule' };
  }
  if (!rule) return { state: 'unbound', reason: 'missing_rule' };
  const boundCanvas = String(rule.canvas_id || '').trim();
  if (!boundCanvas) return { state: 'unbound', reason: 'no_canvas' };
  if (boundCanvas !== String(canvasId || '').trim()) {
    return { state: 'unbound', reason: 'other_canvas' };
  }
  const boundNode = String(rule.node_id || '').trim();
  if (!boundNode) return { state: 'unbound', reason: 'no_node' };
  if (boundNode !== String(node?.id || '')) {
    return { state: 'unbound', reason: 'other_node' };
  }
  // Older rules carry no flag; only an explicit hook-time "0" is a refusal.
  if (rule.node_verified === false) {
    return { state: 'unbound', reason: 'node_unverified' };
  }
  return { state: 'bound', reason: '' };
}

/**
 * Which HAL node points at which rule, independent of scripts and layout.
 *
 * A Canvas document event that leaves this unchanged (a drag, a note edit)
 * cannot have changed any binding, so it must not trigger another HAL read.
 */
export function halNodeBindingSignature(nodes) {
  return (Array.isArray(nodes) ? nodes : [])
    .filter((node) => node?.type === 'hal')
    .map((node) => `${node.id}:${String(node?.data?.hal_rule_id || '')}`)
    .sort()
    .join('|');
}

/**
 * The state a Canvas HAL node shows on the board.
 *
 * `unverified` is deliberately distinct from `unbound`: when HAL cannot be read
 * the node's real binding is unknown, and claiming either bound or unbound would
 * be a guess. The same holds when the rule list came back but the *status* read
 * failed: the rule is readable, yet whether HASHI would dispatch it is not.
 *
 * `enabled_no_canvas` is a confirmed answer, not a missing one: HAL reports no
 * active Canvas, so an enabled rule cannot run — claiming plain "enabled" would
 * promise a dispatch that will not happen.
 */
export function halNodeWorkflowState({
  node, rule, canvasId, activeCanvasId, halReadable, halStatusKnown = true,
} = {}) {
  if (!halReadable || !halStatusKnown) return 'unverified';
  const binding = halRuleBinding({ node, rule, canvasId });
  if (binding.state !== 'bound') return 'unbound';
  if (!rule.enabled) return 'disabled';
  const active = String(activeCanvasId || '').trim();
  if (!active) return 'enabled_no_canvas';
  return active !== String(canvasId || '').trim() ? 'enabled_inactive' : 'enabled';
}

/**
 * Coarse identity of everything the Canvas renders about its own automation.
 *
 * A poll re-reads the same list every cycle; only a real change (revision,
 * enable state, binding, or which Canvas is active) may replace component state.
 */
export function halWorkflowFingerprint({
  rules, canvasId, activeCanvasId, halReadable, halStatusKnown = true,
} = {}) {
  if (!halReadable) return 'unverified';
  const scoped = (Array.isArray(rules) ? rules : [])
    .filter((rule) => String(rule?.canvas_id || '').trim() === String(canvasId || '').trim())
    .map((rule) => [
      rule.rule_id,
      rule.revision,
      rule.enabled ? 1 : 0,
      rule.node_id || '',
      rule.node_verified === false ? 0 : 1,
      typeof rule.script === 'string' ? rule.script : '',
    ].join(':'))
    .sort();
  // A failed status read changes what the board may claim even when every rule
  // row is identical, so it belongs in the fingerprint.
  return [halStatusKnown ? 'status' : 'nostatus', String(activeCanvasId || ''), ...scoped].join('|');
}

/**
 * The server-verified HASHI instance id of the active connection.
 *
 * HAL refuses to delete or disable a rule without the node's instance binding,
 * and an orphan rule has no node left to read it from. The id therefore comes
 * from the proxy, which verifies it against the live connection — never from a
 * cached UI value.
 */
async function verifiedInstanceId(fetchImpl) {
  try {
    const response = await fetchImpl('/api/hal/connection', {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return '';
    const body = await response.json();
    return String(body?.instance_id || '').trim();
  } catch {
    return '';
  }
}

/**
 * Clean up legacy rules with no recorded node. HAL stops other detached
 * rules during activation and keeps them available to restore.
 *
 * The Canvas id is sent as a hard guard: a stale node whose rule now belongs to
 * another Canvas can never delete the wrong rule. If the deletion is refused,
 * an enabled orphan is at least stopped so it cannot keep dispatching.
 */
export async function reconcileCanvasRules({
  canvasId, nodes, fetchImpl = globalThis.fetch,
}) {
  const visibleRuleIds = new Set(linkedHalRules(nodes).map((node) => node.data.hal_rule_id));
  let response;
  try {
    response = await fetchImpl('/api/hal/rules', { headers: { Accept: 'application/json' } });
  } catch {
    return [];
  }
  if (!response.ok) return [];
  let body = null;
  try {
    body = await response.json();
  } catch {
    return [];
  }
  const rules = Array.isArray(body?.rules) ? body.rules : [];
  const orphans = rules.filter(
    (rule) => rule?.canvas_id === canvasId && !rule.node_id && !visibleRuleIds.has(rule.rule_id),
  );
  if (!orphans.length) return [];
  // Without a proven instance the proxy would refuse every call (409), which
  // used to make this repair silently do nothing on every Canvas open.
  const instanceId = await verifiedInstanceId(fetchImpl);
  if (!instanceId) return [];
  const removed = [];
  for (const rule of orphans) {
    try {
      const params = new URLSearchParams({ canvas_id: canvasId, instance_id: instanceId });
      const deleteResponse = await fetchImpl(
        `/api/hal/rules/${encodeURIComponent(rule.rule_id)}?${params.toString()}`,
        { method: 'DELETE', headers: { Accept: 'application/json' } },
      );
      if (deleteResponse.ok || deleteResponse.status === 404) {
        removed.push(rule.rule_id);
        continue;
      }
      if (rule.enabled) {
        await fetchImpl(
          `/api/hal/rules/${encodeURIComponent(rule.rule_id)}/disable`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ hal_instance_id: instanceId }),
          },
        );
      }
    } catch {
      // A failed reconciliation is retried the next time the Canvas loads.
    }
  }
  return removed;
}
