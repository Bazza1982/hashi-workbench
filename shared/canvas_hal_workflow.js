/**
 * The Canvas ↔ HAL automation contract.
 *
 * HAL executes the script it stores; the Canvas draws that automation. Keeping
 * the projection rules in shared code lets the server (edge saves) and the
 * renderer (node text, route edges, badges) agree instead of each inventing a
 * slightly different answer.
 *
 * Three questions are answered here, and nowhere else:
 *   1. Which routes does a HAL script actually dispatch along?
 *   2. Which Canvas edge therefore *is* a route (as opposed to a drawing
 *      relationship such as `related`)?
 *   3. Which script should the board show for a HAL node — HAL's saved one, or
 *      the local Canvas draft?
 */

const AGENT_TARGET = /^@([A-Za-z_][A-Za-z0-9_-]*)(?:@([A-Za-z_][A-Za-z0-9_-]*))?$/;
const AGENT_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const AGENT_INSTANCE = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/** `@kqs@HASHI4` → `kqs`; anything that is not a plain Agent target → ''. */
export function halTargetBaseName(value) {
  const match = AGENT_TARGET.exec(String(value ?? '').trim());
  return match ? match[1] : '';
}

/** `kqs`, `@kqs` and `@kqs@HASHI4` all name the same Agent: `kqs`. */
export function halAgentName(value) {
  const text = String(value ?? '').trim().replace(/^@/, '');
  return text.split('@')[0];
}

/** The instance suffix of `@kqs@HASHI4`, or '' when the target is unqualified. */
export function halTargetInstance(value) {
  const match = AGENT_TARGET.exec(String(value ?? '').trim());
  return match ? (match[2] || '') : '';
}

/**
 * The target token for an Agent id, keeping the instance qualifier the rule
 * already used. A Canvas agent node names a local Agent; the rule may address
 * the same Agent through its verified instance, and that precision survives a
 * retarget.
 */
export function halTargetForAgent(agentId, previousTarget = '') {
  const name = String(agentId ?? '').trim().replace(/^@/, '').split('@')[0];
  if (!AGENT_NAME.test(name)) return '';
  const instance = halTargetInstance(previousTarget);
  if (instance && AGENT_INSTANCE.test(instance)) return `@${name}@${instance}`;
  return `@${name}`;
}

/**
 * Statement ranges of a HAL script, split on `;`/`.` outside double quotes.
 * Mirrors the HASHI compiler's scanner: a terminator inside a prompt is text.
 */
function statementRanges(source) {
  const ranges = [];
  let start = 0;
  let inString = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === '"') {
      inString = !inString;
      continue;
    }
    if (!inString && (char === ';' || char === '.')) {
      ranges.push({ start, end: index });
      start = index + 1;
    }
  }
  return ranges;
}

/** First standalone occurrence of `keyword` outside a quoted prompt. */
function findKeyword(source, from, to, keyword) {
  let inString = false;
  for (let index = from; index < to; index += 1) {
    const char = source[index];
    if (char === '"') {
      inString = !inString;
      continue;
    }
    if (inString || !source.startsWith(keyword, index)) continue;
    const before = index === 0 ? ' ' : source[index - 1];
    const after = source[index + keyword.length] ?? ' ';
    if (!/[A-Za-z0-9_@]/.test(before) && !/[A-Za-z0-9_@-]/.test(after)) return index;
  }
  return -1;
}

/**
 * Every prompt route of a HAL script, in script order.
 *
 * A route is one `… then <target> $prompt "…"` statement. `/command` actions
 * carry no target and therefore no route. `start`/`end` are the exact source
 * offsets of the target token, so a rewrite can change that token and nothing
 * else — no re-formatting, no rewritten prompt text.
 */
export function halScriptRoutes(script) {
  const source = typeof script === 'string' ? script : '';
  const routes = [];
  for (const { start, end } of statementRanges(source)) {
    const thenIndex = findKeyword(source, start, end, 'then');
    if (thenIndex < 0) continue;
    const actionStart = thenIndex + 'then'.length;
    const promptIndex = findKeyword(source, actionStart, end, '$prompt');
    if (promptIndex < 0) continue;
    const raw = source.slice(actionStart, promptIndex);
    const offset = raw.length - raw.trimStart().length;
    const target = raw.trim();
    if (!target) continue;
    routes.push({
      target,
      baseName: halTargetBaseName(target),
      start: actionStart + offset,
      end: actionStart + offset + target.length,
    });
  }
  return routes;
}

/**
 * Move one prompt route to another Agent, verbatim elsewhere.
 *
 * `fromTarget` identifies the branch being moved. When it is omitted the script
 * must have exactly one route: a board connection cannot choose between two
 * branches on its own, and guessing would silently re-point the wrong one.
 */
export function retargetHalScript(script, { fromTarget = '', toTarget } = {}) {
  const source = typeof script === 'string' ? script : '';
  const routes = halScriptRoutes(source);
  if (!routes.length) return { ok: false, reason: 'no_route', changed: false, script: source };
  const replacement = halTargetForAgent(toTarget, routes[0]?.target || '');
  if (!replacement) return { ok: false, reason: 'invalid_target', changed: false, script: source };
  const fromName = halTargetBaseName(fromTarget);
  const candidates = fromName ? routes.filter((route) => route.baseName === fromName) : routes;
  if (!candidates.length) {
    return { ok: false, reason: 'no_route', changed: false, script: source };
  }
  if (candidates.length > 1) {
    return { ok: false, reason: 'ambiguous_route', changed: false, script: source };
  }
  const [route] = candidates;
  const nextName = halTargetBaseName(replacement);
  if (route.baseName === nextName) {
    return { ok: true, changed: false, script: source, previous_target: route.target };
  }
  const target = halTargetForAgent(nextName, route.target);
  return {
    ok: true,
    changed: true,
    script: `${source.slice(0, route.start)}${target}${source.slice(route.end)}`,
    previous_target: route.target,
    target,
  };
}

/**
 * The route an edge represents, or null when the edge is a drawing relationship.
 *
 * Only `sent_to` from a HAL node to an Agent node can be a route: the relation
 * says the automation sends to that Agent, and both endpoints exist on the
 * Canvas. `related`/`derived_from`/`depends_on` keep their document-only
 * meaning. A rule that is bound elsewhere never matches.
 */
export function halRouteIntent({ edge, nodes, rule = null, canvasId } = {}) {
  if (!edge || edge.relation !== 'sent_to') return null;
  const list = Array.isArray(nodes) ? nodes : [];
  const source = list.find((node) => node?.id === edge.source) || null;
  const target = list.find((node) => node?.id === edge.target) || null;
  if (!source || source.type !== 'hal' || !source.data?.hal_rule_id) return null;
  if (!target || target.type !== 'agent') return null;
  const agentId = String(target.data?.agent_id || '').trim();
  if (!agentId) return null;
  if (rule && (
    String(rule.canvas_id || '').trim() !== String(canvasId || '').trim()
    || String(rule.node_id || '').trim() !== String(source.id)
  )) return null;
  return { halNode: source, agentNode: target, agentId, rule: rule || null };
}

/**
 * The rule a Canvas HAL node is exactly bound to, from the last HAL read.
 *
 * A rule id stored on the node proves nothing on its own: the rule may belong
 * to another Canvas or to another node. Only an exact match may be projected
 * as this node's automation.
 */
function boundRule({ node, rules, canvasId }) {
  const ruleId = String(node?.data?.hal_rule_id || '').trim();
  if (!ruleId) return null;
  const rule = (Array.isArray(rules) ? rules : [])
    .find((candidate) => candidate?.rule_id === ruleId) || null;
  if (!rule) return null;
  if (String(rule.canvas_id || '').trim() !== String(canvasId || '').trim()) return null;
  if (String(rule.node_id || '').trim() !== String(node?.id || '')) return null;
  return rule;
}

/**
 * Routes HAL dispatches along that the Canvas does not draw yet.
 *
 * HAL changes its script from its own side; the board must show the new path
 * without rewriting the document (an unsaved edit would otherwise be lost).
 * These edges are rendered, never persisted, and never selectable.
 */
export function halRouteEdges({ nodes, rules, edges, canvasId } = {}) {
  const nodeList = Array.isArray(nodes) ? nodes : [];
  const ruleList = Array.isArray(rules) ? rules : [];
  const edgeList = Array.isArray(edges) ? edges : [];
  const agents = new Map();
  for (const node of nodeList) {
    if (node?.type !== 'agent') continue;
    const agentId = String(node.data?.agent_id || '').trim();
    if (agentId && !agents.has(agentId)) agents.set(agentId, node);
  }
  const derived = [];
  const seen = new Set();
  for (const node of nodeList) {
    if (node?.type !== 'hal') continue;
    const rule = boundRule({ node, rules: ruleList, canvasId });
    if (!rule) continue;
    for (const route of halScriptRoutes(rule.script)) {
      const agentNode = agents.get(route.baseName);
      if (!agentNode) continue;
      const key = `${node.id}\u0000${agentNode.id}`;
      if (seen.has(key)) continue;
      if (edgeList.some((edge) => (
        edge.source === node.id && edge.target === agentNode.id && edge.relation === 'sent_to'
      ))) continue;
      seen.add(key);
      derived.push({
        id: `hal-route:${rule.rule_id}:${agentNode.id}`,
        source: node.id,
        target: agentNode.id,
        relation: 'sent_to',
        derivedRoute: true,
      });
    }
  }
  return derived;
}

/**
 * Which drawn connections still carry the route HAL dispatches on.
 *
 * A `sent_to` line from a HAL node is a claim about dispatch, and HAL's saved
 * script is the truth about it. When the rule moves to another Agent the old
 * line stops being a route: the board keeps drawing it (it is the user's own
 * edit, not something to delete behind their back) but it must be shown as
 * history rather than as the current path — otherwise the topology promises a
 * dispatch that will not happen.
 *
 * Returns a Map of edge id → `'route' | 'stale'`, covering only `sent_to`
 * connections whose HAL node is exactly bound to a readable rule. Relations
 * the rules cannot judge (drawing relations, unbound nodes, no rule read) are
 * absent, so their document meaning is left untouched.
 */
export function halRouteEdgeStates({ nodes, rules, edges, canvasId } = {}) {
  const nodeList = Array.isArray(nodes) ? nodes : [];
  const ruleList = Array.isArray(rules) ? rules : [];
  const edgeList = Array.isArray(edges) ? edges : [];
  const nodesById = new Map(nodeList.map((node) => [node?.id, node]));
  const states = new Map();
  for (const edge of edgeList) {
    if (edge?.relation !== 'sent_to') continue;
    const source = nodesById.get(edge.source);
    if (!source || source.type !== 'hal') continue;
    const target = nodesById.get(edge.target);
    if (!target || target.type !== 'agent') continue;
    const agentId = String(target.data?.agent_id || '').trim();
    if (!agentId) continue;
    const rule = boundRule({ node: source, rules: ruleList, canvasId });
    if (!rule) continue;
    const live = halScriptRoutes(rule.script).some((route) => route.baseName === agentId);
    states.set(edge.id, live ? 'route' : 'stale');
  }
  return states;
}

/**
 * Which script the board shows for one HAL node.
 *
 * HAL's saved script is the truth about what runs. The Canvas keeps its own
 * copy so an author can edit it, but a stale copy must never be presented as
 * current, and a real local edit must never be thrown away:
 *
 *   hal     — show HAL's script (no local edit, or HAL advanced past the copy)
 *   draft   — show the Canvas edit; it has not been applied to HAL
 *   canvas  — no rule read yet: only the Canvas copy exists
 */
export function halNodeScriptState({ node, rule, pendingDraft = false } = {}) {
  const canvasScript = typeof node?.data?.text === 'string' ? node.data.text : '';
  const halScript = typeof rule?.script === 'string' ? rule.script : '';
  if (!halScript) {
    return { mode: 'canvas', script: canvasScript, canvasScript, halScript: '' };
  }
  if (pendingDraft) {
    return { mode: 'draft', script: canvasScript, canvasScript, halScript };
  }
  const baseline = node?.data?.hal_saved_text;
  if (typeof baseline === 'string') {
    return canvasScript === baseline
      ? {
        mode: 'hal',
        script: halScript,
        canvasScript,
        halScript,
        ...(canvasScript === halScript ? {} : { staleCanvasCopy: true }),
      }
      : { mode: 'draft', script: canvasScript, canvasScript, halScript };
  }
  if (canvasScript === halScript) {
    return { mode: 'hal', script: halScript, canvasScript, halScript };
  }
  // Legacy node without a recorded baseline. A Canvas text edit never bumps the
  // HAL revision, so an equal revision proves the difference is a local edit.
  const savedRevision = Number(node?.data?.hal_revision);
  if (Number.isSafeInteger(savedRevision) && Number(rule?.revision) === savedRevision) {
    return { mode: 'draft', script: canvasScript, canvasScript, halScript };
  }
  return {
    mode: 'hal', script: halScript, canvasScript, halScript, staleCanvasCopy: true,
  };
}
