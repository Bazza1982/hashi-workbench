/**
 * Canvas edge saves that are also HAL routes.
 *
 * A `sent_to` edge from a HAL node to an Agent node is not decoration: it says
 * which Agent the automation sends to. Saving such an edge therefore has to
 * move the rule's prompt target on HASHI, in the same operation; otherwise the
 * board would show one path while HAL dispatches along another.
 *
 * Everything here is planned from the pre-command document so the caller can
 * refuse *before* any local revision is written.
 */
import { halAgentName, halRouteIntent, halScriptRoutes } from '../shared/canvas_hal_workflow.js';

const ROUTE_COMMANDS = new Set(['create_edge', 'update_edge', 'delete_edges', 'delete_nodes']);

function nodesById(document) {
  return new Map((document?.nodes || []).map((node) => [node.id, node]));
}

function routeRule({ node, rules, canvasId }) {
  const ruleId = String(node?.data?.hal_rule_id || '').trim();
  if (!ruleId) return null;
  const rule = (Array.isArray(rules) ? rules : [])
    .find((candidate) => candidate?.rule_id === ruleId) || null;
  if (!rule) return null;
  if (String(rule.canvas_id || '').trim() !== String(canvasId || '').trim()) return null;
  if (String(rule.node_id || '').trim() !== String(node.id)) return null;
  return rule;
}

/** Does this command touch edges at all? Only then is a HAL read needed. */
export function commandTouchesEdges(command) {
  return ROUTE_COMMANDS.has(String(command?.type || ''));
}

/**
 * What a failed route save may truthfully tell the caller.
 *
 * A write that reached HASHI cannot be described as "nothing changed": the rule
 * may already carry the new destination, and an enable that did not confirm can
 * leave it stopped. Only the proxy's read-back verdict can identify which
 * route HAL currently holds.
 */
export function halRouteFailure({ reason = '', state = null } = {}) {
  const cause = String(reason || 'hal_route_sync_failed');
  if (!state) {
    return {
      code: cause,
      message: 'The connection was not saved. Refresh the workflow before retrying this edit.',
      retrySafe: true,
    };
  }
  if (state.unchanged) {
    // The save was never confirmed, but the read-back shows the rule still on
    // its previous script. Nothing of this edit is in HAL, and nothing is
    // claimed about the enable state beyond what was read.
    return {
      code: 'hal_route_not_saved',
      message: state.expected_enabled && !state.enabled
        ? `The connection was not saved. HASHI still holds the previous route, but the automation is stopped (${cause}). Re-enable the rule in the HAL panel, then retry this edit.`
        : `The connection was not saved. HASHI still holds the previous route and its enable state (${cause}). Retry this edit.`,
      retrySafe: true,
    };
  }
  if (state.restored) {
    return {
      code: 'hal_route_restored_previous',
      message: 'The connection was not saved. HASHI was put back on its previous route with the enable state it had before, so the automation is unchanged. Retry this edit.',
      retrySafe: true,
    };
  }
  if (state.confirmed === false) {
    return {
      code: 'hal_route_state_unconfirmed',
      message: `The connection was not saved, and HASHI could not confirm what the rule now does (${cause}). Open the HAL panel or refresh the workflow to read its actual state.`,
      retrySafe: true,
    };
  }
  if (state.superseded) {
    return {
      code: 'hal_route_superseded',
      message: `The connection was not saved. The rule changed on HASHI while this edit was being saved (${cause}), so this Canvas did not overwrite it. Refresh the workflow to see the current route.`,
      retrySafe: true,
    };
  }
  if (state.reverted) {
    // The route itself is back where it was; only the re-enable did not take.
    return {
      code: 'hal_route_restored_stopped',
      message: `The connection was not saved. HASHI is back on its previous route, but the automation could not be re-enabled and is stopped (${cause}). Re-enable the rule in the HAL panel.`,
      retrySafe: true,
    };
  }
  if (!state.expected_enabled) {
    return {
      code: 'hal_route_rewritten_draft',
      message: `The connection was not saved. HASHI stores the new destination, and the rule was already stopped, so it stays a draft (${cause}). Refresh the workflow to see the route it will use.`,
      retrySafe: true,
    };
  }
  if (state.enabled) {
    return {
      code: 'hal_route_rewritten_running',
      message: `The connection was not saved, but HASHI already stores the new destination and the automation is still running (${cause}). Refresh the workflow to see the route it dispatches on.`,
      retrySafe: true,
    };
  }
  return {
    code: 'hal_route_rewritten_stopped',
    message: `The connection was not saved, and HASHI already stores the new destination. The automation is stopped (${cause}). Re-enable the rule in the HAL panel, or retry this edit.`,
    retrySafe: true,
  };
}

/** The shape that could be a route: HAL source, Agent target, `sent_to`. */
function routeShaped({ edge, nodes }) {
  if (edge?.relation !== 'sent_to') return null;
  const source = nodes.get(edge?.source);
  const target = nodes.get(edge?.target);
  if (!source || source.type !== 'hal' || !String(source.data?.hal_rule_id || '').trim()) return null;
  if (!target || target.type !== 'agent') return null;
  const agentId = String(target.data?.agent_id || '').trim();
  if (!agentId) return null;
  return { source, target, agentId };
}

/**
 * Plan the HAL work one Canvas command needs.
 *
 * Returns `{ retargets, refusals }`. A refusal stops the command *before* the
 * document changes: a connection that cannot become real must not be drawn.
 */
export function planHalRouteChanges({ document, command, canvasId, rules = null } = {}) {
  const retargets = [];
  const refusals = [];
  const nodes = nodesById(document);
  const edges = Array.isArray(document?.edges) ? document.edges : [];
  const type = String(command?.type || '');
  const payload = command?.payload || {};
  const graph = [...nodes.values()];

  const refuse = (code, message) => refusals.push({ code, message });

  const planAddedEdge = (edge, { halRoute = true } = {}) => {
    if (!halRoute) return;
    const shaped = routeShaped({ edge, nodes });
    if (!shaped) return;
    if (rules === null) {
      refuse('hal_hashi_unavailable', 'HAL could not be read, so the route change cannot be applied.');
      return;
    }
    const rule = routeRule({ node: shaped.source, rules, canvasId });
    if (!rule) return;
    const intent = halRouteIntent({ edge, nodes: graph, rule, canvasId });
    if (!intent) return;
    const routes = halScriptRoutes(rule.script);
    if (!routes.length) {
      refuse('hal_route_missing', 'This rule has no prompt route to move.');
      return;
    }
    if (routes.length > 1) {
      refuse(
        'hal_route_ambiguous',
        'This rule has several prompt routes, so one connection cannot choose which branch to move. Edit the script instead.',
      );
      return;
    }
    const [route] = routes;
    if (route.baseName === halAgentName(intent.agentId)) {
      // The destination already matches, which is not proof the automation is
      // running: an earlier attempt can leave the rule rewritten and stopped.
      // Read it back and report that instead of silently succeeding.
      if (!rule.enabled) {
        retargets.push({
          kind: 'verify',
          edge_id: edge.id,
          canvas_id: canvasId,
          node_id: shaped.source.id,
          rule_id: rule.rule_id,
          rule_revision: rule.revision,
          from_target: route.target,
          to_agent_id: intent.agentId,
          instance_id: shaped.source.data?.hal_instance_id || '',
        });
      }
      return;
    }
    retargets.push({
      kind: 'retarget',
      edge_id: edge.id,
      canvas_id: canvasId,
      node_id: shaped.source.id,
      rule_id: rule.rule_id,
      rule_revision: rule.revision,
      from_target: route.target,
      to_agent_id: intent.agentId,
      instance_id: shaped.source.data?.hal_instance_id || '',
    });
  };

  const planRemovedEdge = (edge) => {
    const shaped = routeShaped({ edge, nodes });
    if (!shaped) return;
    if (rules === null) {
      refuse('hal_hashi_unavailable', 'HAL could not be read, so the connection cannot be removed safely.');
      return;
    }
    const rule = routeRule({ node: shaped.source, rules, canvasId });
    if (!rule) return;
    const routes = halScriptRoutes(rule.script);
    if (routes.length !== 1) return;
    const [route] = routes;
    if (route.baseName !== halAgentName(shaped.agentId)) return;
    // The line being removed is the route HAL dispatches on. Disabling the rule
    // would silently stop someone else's automation; keeping it would dispatch
    // invisibly. Refuse and say what to do instead.
    refuse(
      'hal_route_in_use',
      'This connection is the route HAL dispatches on. Point it at another Agent first, or delete the HAL node.',
    );
  };

  if (type === 'create_edge') {
    const edge = payload.edge;
    if (edge) {
      planAddedEdge(
        { ...edge, relation: edge.relation || 'related' },
        { halRoute: payload.hal_route !== false },
      );
    }
  } else if (type === 'update_edge') {
    const existing = edges.find((edge) => edge.id === payload.edge_id);
    if (existing && payload.relation === 'sent_to' && existing.relation !== 'sent_to') {
      planAddedEdge({ ...existing, relation: 'sent_to' });
    }
  } else if (type === 'delete_edges') {
    const ids = new Set(Array.isArray(payload.edge_ids) ? payload.edge_ids : []);
    for (const edge of edges) {
      if (ids.has(edge.id)) planRemovedEdge(edge);
    }
  } else if (type === 'delete_nodes') {
    const ids = new Set(Array.isArray(payload.node_ids) ? payload.node_ids : []);
    for (const edge of edges) {
      if (ids.has(edge.source) && nodes.get(edge.source)?.type === 'hal') continue;
      if (ids.has(edge.source) || ids.has(edge.target)) planRemovedEdge(edge);
    }
  }

  return { retargets, refusals };
}
