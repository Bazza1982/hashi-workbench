/**
 * HAL v0.1 proxy: forwards Canvas automation management to the connected
 * HASHI instance's own HAL API (POST /api/v1/hal/*). Workbench implements no
 * HAL execution, validation or rule engine of its own.
 *
 * Rule management uses the selected connection. Bound receipt reads go to
 * the rule's verified owning instance.
 */
import { randomUUID } from 'node:crypto';
import express from 'express';
import { HashiConnectionError } from './hashi_connections.js';
import { retargetHalScript } from '../shared/canvas_hal_workflow.js';

const MAX_BODY_BYTES = 128 * 1024;
const HAL_ROUTES = Object.freeze({
  status: { method: 'GET', target: '/api/v1/hal/status' },
  validate: { method: 'POST', target: '/api/v1/hal/validate' },
  listRules: { method: 'GET', target: '/api/v1/hal/rules' },
  upsertRule: { method: 'POST', target: '/api/v1/hal/rules' },
  enableRule: { method: 'POST', target: '/api/v1/hal/rules/{ruleId}/enable' },
  disableRule: { method: 'POST', target: '/api/v1/hal/rules/{ruleId}/disable' },
  deleteRule: { method: 'DELETE', target: '/api/v1/hal/rules/{ruleId}' },
  listCanvases: { method: 'GET', target: '/api/v1/hal/canvases' },
  activateCanvas: { method: 'POST', target: '/api/v1/hal/canvases/{canvasId}/activate' },
  closeCanvas: { method: 'POST', target: '/api/v1/hal/canvases/{canvasId}/close' },
  deleteCanvas: { method: 'DELETE', target: '/api/v1/hal/canvases/{canvasId}' },
  listRuns: { method: 'GET', target: '/api/v1/hal/runs' },
  runDetail: { method: 'GET', target: '/api/v1/hal/runs/{execId}' },
});

function encodeSegment(value) {
  return encodeURIComponent(String(value));
}

/**
 * Delete one Canvas node's rule on the connected HASHI instance.
 *
 * Used by the Canvas command route so deleting a node through the API (not
 * only through the UI) cannot leave an invisible rule running. A 404 is
 * treated as success: the rule is already gone, which is the desired end state.
 */
export function deleteHalRule(options) {
  return mutateCanvasRule(options, false);
}

/**
 * Move one Canvas HAL rule's prompt route to another Agent.
 *
 * Called by the Canvas command route when a saved `sent_to` connection changes
 * which Agent the automation addresses. The rule is saved with the exact
 * revision the Canvas saw (never a blind overwrite), keeps its Canvas/node
 * binding, and is re-enabled only when it was enabled before — a rewrite turns
 * a rule into a draft, and leaving it stopped would silently change behaviour.
 */
export async function retargetCanvasHalRule({
  gateway, getActiveConnection, ruleId, canvasId, nodeId, fromTarget, toAgentId, instanceId = '',
  expectedRevision = null,
}) {
  const connectionId = resolveConnectionId(getActiveConnection());
  if (!connectionId) {
    const error = new Error('hal_hashi_unavailable');
    error.status = 503;
    throw error;
  }
  let verified = null;
  if (typeof gateway.verifiedInstanceId === 'function') {
    verified = await gateway.verifiedInstanceId(connectionId).catch(() => null);
  }
  if (!verified) {
    const error = new Error('hal_hashi_identity_unavailable');
    error.status = 503;
    throw error;
  }
  if (instanceId && String(instanceId).toLowerCase() !== String(verified).toLowerCase()) {
    const error = new Error('hal_wrong_instance');
    error.status = 409;
    throw error;
  }

  const listResponse = await gateway.request(
    '/api/v1/hal/rules',
    { method: 'GET', headers: { Accept: 'application/json' } },
    connectionId,
  );
  let listed = null;
  try {
    listed = JSON.parse(await listResponse.text());
  } catch {
    listed = null;
  }
  const rule = (Array.isArray(listed?.rules) ? listed.rules : [])
    .find((candidate) => candidate?.rule_id === ruleId) || null;
  const fail = (code, status = 409) => {
    const error = new Error(code);
    error.status = status;
    throw error;
  };
  if (!listResponse.ok || !rule) fail('hal_rule_missing', 404);
  if (String(rule.canvas_id || '').trim() !== String(canvasId || '').trim()) fail('hal_rule_not_this_canvas');
  if (String(rule.node_id || '').trim() !== String(nodeId || '').trim()) fail('hal_rule_not_this_node');
  if (expectedRevision != null && Number(rule.revision) !== Number(expectedRevision)) {
    fail('hal_rule_revision_conflict');
  }

  const planned = retargetHalScript(rule.script, { fromTarget, toTarget: toAgentId });
  if (!planned.ok) fail(`hal_route_${planned.reason}`);
  if (!planned.changed) {
    return {
      rule_id: rule.rule_id, revision: rule.revision, script: rule.script, enabled: Boolean(rule.enabled), changed: false,
    };
  }

  const saveId = randomUUID();
  const nextRevision = Number(rule.revision) + 1;
  const sameBinding = (candidate) => candidate?.rule_id === rule.rule_id
    && candidate.canvas_id === rule.canvas_id && candidate.node_id === rule.node_id;
  const matchesSave = (candidate) => sameBinding(candidate)
    && candidate.script === planned.script
    && Number.isSafeInteger(nextRevision) && Number(candidate.revision) === nextRevision;
  let savedRule = null;
  let saveWarning = '';
  try {
    const saveResponse = await gateway.request(
      '/api/v1/hal/rules',
      {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rule_id: rule.rule_id,
          name: rule.name,
          script: planned.script,
          enabled: false,
          canvas_id: rule.canvas_id,
          node_id: rule.node_id,
          expected_revision: rule.revision,
          save_id: saveId,
          hal_instance_id: verified,
        }),
      },
      connectionId,
    );
    let saved;
    try {
      saved = JSON.parse(await saveResponse.text());
    } catch (cause) {
      throw new Error('hal_route_save_receipt_unreadable', { cause });
    }
    if (!saveResponse.ok || saved?.ok !== true || !matchesSave(saved.rule)
        || (saved.rule.save_id != null && saved.rule.save_id !== saveId)) {
      const error = new Error(saved?.error_code || saved?.error || `hal_route_save_failed_${saveResponse.status}`);
      const status = saveResponse.status;
      // Only a complete rejection means the save was refused. A gateway
      // timeout, upstream error, or incomplete success leaves it uncertain.
      error.halSaveRefused = status >= 400 && status < 500 && status !== 408
        && saved?.ok === false && typeof saved.error_code === 'string';
      error.status = status >= 400 ? status : 502;
      throw error;
    }
    savedRule = saved.rule;
  } catch (thrown) {
    if (thrown?.halSaveRefused) throw thrown;
    saveWarning = thrown?.code || thrown?.message || 'hal_route_save_unconfirmed';
    const observed = await readHalRule({ gateway, connectionId, ruleId: rule.rule_id });
    const state = {
      confirmed: false,
      rewritten: false,
      reverted: false,
      superseded: false,
      restored: false,
      enabled: null,
      expected_enabled: Boolean(rule.enabled),
      previous_target: planned.previous_target,
      target: planned.target,
      revision: null,
      reason: saveWarning,
    };
    if (!sameBinding(observed) || typeof observed.script !== 'string') {
      throw halRouteStateError(saveWarning, state, 502);
    }
    state.revision = observed.revision ?? null;
    state.enabled = Boolean(observed.enabled);
    if (!matchesSave(observed) || (observed.save_id != null && observed.save_id !== saveId)) {
      state.confirmed = true;
      state.unchanged = observed.script === rule.script
        && Number(observed.revision) === Number(rule.revision);
      state.superseded = !state.unchanged;
      throw halRouteStateError(saveWarning, state, state.superseded ? 409 : 502);
    }
    if (observed.save_id !== saveId) {
      // An older HAL may show the expected revision and script, but neither
      // identifies the writer. Leave the current enable state untouched.
      throw halRouteStateError(saveWarning, state, 502);
    }
    savedRule = observed;
  }
  const result = {
    rule_id: savedRule?.rule_id || rule.rule_id,
    revision: savedRule?.revision ?? null,
    script: planned.script,
    previous_target: planned.previous_target,
    target: planned.target,
    enabled: Boolean(savedRule.enabled),
    changed: true,
    warning: saveWarning,
  };
  if (!rule.enabled || result.enabled) return result;

  const reenableFailure = await enableHalRule({
    gateway,
    connectionId,
    verifiedInstanceId: verified,
    ruleId: savedRule.rule_id,
    revision: savedRule.revision,
  });
  if (!reenableFailure) {
    result.enabled = true;
    result.warning = saveWarning;
    return result;
  }

  // A failed enable receipt proves nothing on its own: the proxy answers 502
  // when the upstream response is cut off even though HASHI committed the
  // enable. Read the rule back and describe what it really holds.
  const observed = await readHalRule({ gateway, connectionId, ruleId: rule.rule_id });
  if (sameBinding(observed) && observed.enabled && observed.script === planned.script
      && Number(observed.revision) === Number(savedRule.revision)) {
    // The route moved and the automation is running; only the receipt was lost.
    result.enabled = true;
    result.warning = reenableFailure;
    return result;
  }

  // The revision this edit actually wrote. Everything below is allowed to
  // undo only that exact revision.
  const savedRevision = Number(savedRule?.revision);
  const state = {
    confirmed: false,
    rewritten: false,
    reverted: false,
    superseded: false,
    restored: false,
    enabled: null,
    expected_enabled: true,
    previous_target: planned.previous_target,
    target: planned.target,
    revision: Number.isSafeInteger(savedRevision) ? savedRevision : null,
    reason: reenableFailure,
  };
  if (!sameBinding(observed) || typeof observed.script !== 'string') {
    // Nothing can be asserted about the rule, so nothing is restored either:
    // an unverified rewrite would be another blind write.
    throw halRouteStateError(reenableFailure, state, 502);
  }
  state.confirmed = true;
  state.revision = observed.revision ?? state.revision;
  state.enabled = Boolean(observed.enabled);
  if (observed.script !== planned.script) {
    // Another writer replaced the script after this save. The Canvas did not
    // cause what HAL now holds and must not claim it did.
    state.superseded = true;
    throw halRouteStateError(reenableFailure, state, 409);
  }
  state.rewritten = true;

  // The route moved and the automation stopped. Put the previous route back so
  // an edit that failed leaves no trace — but only on the exact revision this
  // edit wrote. Another window that saved afterwards — even with the same
  // script, or only a new title — owns the current revision; overwriting it
  // would destroy their edit and could re-enable something they stopped.
  const ownsRevision = Number.isSafeInteger(savedRevision)
    && Number(observed.revision) === savedRevision;
  if (!ownsRevision) {
    state.superseded = true;
    state.revision_advanced = true;
    throw halRouteStateError(reenableFailure, state, 409);
  }

  const restoreScript = rule.script;
  const restoredRule = await saveHalRule({
    gateway,
    connectionId,
    verifiedInstanceId: verified,
    rule: { ...observed, revision: savedRevision },
    script: restoreScript,
  });
  if (!restoredRule) {
    // The rollback itself lost the race. Read what HAL holds and say that,
    // instead of claiming a restore that never happened.
    const after = await readHalRule({ gateway, connectionId, ruleId: rule.rule_id });
    if (after && typeof after.script === 'string') {
      state.revision = after.revision ?? state.revision;
      state.enabled = Boolean(after.enabled);
      if (after.script !== planned.script) {
        state.superseded = true;
        state.rewritten = false;
        throw halRouteStateError(reenableFailure, state, 409);
      }
    }
    throw halRouteStateError(reenableFailure, state, 502);
  }
  await enableHalRule({
    gateway,
    connectionId,
    verifiedInstanceId: verified,
    ruleId: restoredRule.rule_id,
    revision: restoredRule.revision,
  });
  const finalRule = await readHalRule({ gateway, connectionId, ruleId: rule.rule_id });
  if (finalRule) {
    state.revision = finalRule.revision ?? state.revision;
    state.enabled = Boolean(finalRule.enabled);
    state.reverted = finalRule.script === restoreScript;
    state.rewritten = !state.reverted;
    if (!state.reverted && finalRule.script !== planned.script) {
      // A third writer replaced the script after the rollback; nothing here
      // was restored and the Canvas must not claim otherwise.
      state.superseded = true;
    }
  }
  // "Restored" is only claimed when the read-back proves both halves: the
  // previous script and the enable state it had before the Canvas edit.
  state.restored = Boolean(
    state.reverted && state.enabled === state.expected_enabled,
  );
  throw halRouteStateError(reenableFailure, state, state.superseded ? 409 : 502);
}

function halRouteStateError(reason, state, status) {
  const error = new Error(String(reason || 'hal_route_reenable_failed'));
  error.status = status;
  error.halRouteState = state;
  return error;
}

/** The rule as HAL currently stores it, or null when it cannot be read. */
async function readHalRule({ gateway, connectionId, ruleId }) {
  try {
    const response = await gateway.request(
      '/api/v1/hal/rules',
      { method: 'GET', headers: { Accept: 'application/json' } },
      connectionId,
    );
    if (!response.ok) return null;
    const body = JSON.parse(await response.text());
    const rules = Array.isArray(body?.rules) ? body.rules : [];
    return rules.find((candidate) => candidate?.rule_id === ruleId) || null;
  } catch {
    return null;
  }
}

/** Save one rule's script verbatim against the revision it was read at. */
async function saveHalRule({ gateway, connectionId, verifiedInstanceId, rule, script }) {
  try {
    const response = await gateway.request(
      '/api/v1/hal/rules',
      {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rule_id: rule.rule_id,
          name: rule.name,
          script,
          enabled: false,
          canvas_id: rule.canvas_id,
          node_id: rule.node_id,
          expected_revision: rule.revision,
          hal_instance_id: verifiedInstanceId,
        }),
      },
      connectionId,
    );
    const body = JSON.parse(await response.text());
    if (!response.ok || !body?.ok) return null;
    return body.rule || null;
  } catch {
    return null;
  }
}

/** Ask HAL to enable the rule; '' means it is enabled, otherwise the reason. */
async function enableHalRule({
  gateway, connectionId, verifiedInstanceId, ruleId, revision,
}) {
  try {
    const response = await gateway.request(
      `/api/v1/hal/rules/${encodeURIComponent(ruleId)}/enable`,
      {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hal_instance_id: verifiedInstanceId,
          ...(revision != null ? { expected_revision: revision } : {}),
        }),
      },
      connectionId,
    );
    const body = JSON.parse(await response.text());
    if (response.ok && body?.ok) return '';
    return body?.error_code || body?.error || `hal_route_reenable_failed_${response.status}`;
  } catch (error) {
    return error?.code || error?.message || 'hal_route_reenable_unconfirmed';
  }
}

/**
 * Adapt one Canvas route-plan item (snake_case, from `canvas_hal_routes.js`)
 * to the arguments `retargetCanvasHalRule` takes.
 *
 * The two shapes drifted once: the plan said `rule_id`/`canvas_id`, the proxy
 * read `ruleId`/`canvasId`, and every route save died as `hal_rule_missing`
 * before touching HASHI. Keeping the mapping in one place, covered by a test,
 * is what stops that from returning.
 */
export function canvasHalRetargetRequest(item, { gateway, getActiveConnection }) {
  return {
    gateway,
    getActiveConnection,
    ruleId: String(item?.rule_id || ''),
    canvasId: String(item?.canvas_id || ''),
    nodeId: String(item?.node_id || ''),
    fromTarget: String(item?.from_target || ''),
    toAgentId: String(item?.to_agent_id || ''),
    instanceId: String(item?.instance_id || ''),
    expectedRevision: item?.rule_revision ?? null,
  };
}

export function disableCanvasHalRule(options) {
  return mutateCanvasRule(options, true);
}

async function mutateCanvasRule({
  gateway, getActiveConnection, ruleId, canvasId, nodeId, instanceId = '',
}, disable) {
  const connectionId = resolveConnectionId(getActiveConnection());
  if (!connectionId) {
    const error = new Error('hal_hashi_unavailable');
    error.status = 503;
    throw error;
  }
  if (instanceId && typeof gateway.verifiedInstanceId === 'function') {
    const verified = await gateway.verifiedInstanceId(connectionId);
    if (verified && String(verified).toLowerCase() !== String(instanceId).toLowerCase()) {
      const error = new Error('hal_wrong_instance');
      error.status = 409;
      throw error;
    }
  }
  const rulePath = `/api/v1/hal/rules/${encodeURIComponent(ruleId)}`;
  const params = new URLSearchParams({ canvas_id: canvasId });
  if (disable) params.set('node_id', nodeId);
  const target = `${rulePath}${disable ? '/disable' : ''}?${params}`;
  const response = await gateway.request(
    target,
    { method: disable ? 'POST' : 'DELETE', headers: { Accept: 'application/json' } },
    connectionId,
  );
  if (response.ok || response.status === 404) return;
  let body = null;
  try {
    body = JSON.parse(await response.text());
  } catch {
    body = null;
  }
  const error = new Error(
    body?.error_code || body?.detail || `hal_rule_delete_failed_${response.status}`,
  );
  error.status = response.status;
  throw error;
}

function resolveConnectionId(value) {
  if (typeof value === 'string') return value.trim() || null;
  if (value && typeof value === 'object' && typeof value.id === 'string') {
    return value.id.trim() || null;
  }
  return null;
}

export function createHalProxyRouter({
  gateway, getActiveConnection, listConnections, debugLog, getCanvasDocument,
}) {
  const router = express.Router();
  router.use(express.json({ limit: `${Math.ceil(MAX_BODY_BYTES / 1024)}kb`, strict: true }));

  /**
   * Verify that the active connection's proven HASHI instance identity matches
   * the instance a Canvas HAL node is persistently bound to. Returns the
   * verified instance id, or null after writing a truthful error response.
   * A first-time save declares no binding yet (declaredInstanceId is empty) and
   * is allowed only after the connection identity is itself verified. An update
   * to an existing rule (requireBinding) MUST carry a valid binding: a missing,
   * empty or mismatched instance is refused and never silently redirected.
   */
  async function verifyInstance(res, connectionId, declaredInstanceId, { requireBinding = false } = {}) {
    let verified;
    try {
      verified = await gateway.verifiedInstanceId(connectionId);
    } catch (error) {
      const status = error?.code === 'hashi_connection_changed' ? 409 : 503;
      res.status(status).json({
        ok: false,
        error_code: error?.code || 'hal_hashi_identity_unavailable',
      });
      return null;
    }
    const verifiedNorm = String(verified ?? '').trim().toLowerCase();
    if (!verifiedNorm) {
      res.status(503).json({ ok: false, error_code: 'hal_hashi_identity_unavailable' });
      return null;
    }
    const declaredNorm = declaredInstanceId == null ? '' : String(declaredInstanceId).trim();
    if (requireBinding) {
      if (!declaredNorm) {
        res.status(409).json({ ok: false, error_code: 'hal_instance_id_required' });
        return null;
      }
      if (declaredNorm.toLowerCase() !== verifiedNorm) {
        res.status(409).json({ ok: false, error_code: 'hal_instance_mismatch' });
        return null;
      }
    } else if (declaredNorm !== '' && declaredNorm.toLowerCase() !== verifiedNorm) {
      res.status(409).json({ ok: false, error_code: 'hal_instance_mismatch' });
      return null;
    }
    return verifiedNorm;
  }

  async function boundReceiptConnection(res, instanceId) {
    const wanted = instanceId.trim().toLowerCase();
    try {
      const enabled = listConnections().filter((connection) => connection.enabled);
      const verify = async ({ id }) => {
        const identity = await gateway.verifiedInstanceId(id);
        if (!identity) {
          throw new HashiConnectionError('hal_hashi_identity_unavailable', 'HASHI identity unavailable.', 503);
        }
        if (String(identity).toLowerCase() !== wanted) {
          throw new HashiConnectionError('hal_instance_mismatch', 'HASHI instance mismatch.', 409);
        }
        return id;
      };
      const known = enabled.find(({ id }) => gateway.observedInstanceId?.(id) === wanted);
      if (known) {
        const id = await verify(known).catch(() => null);
        if (id) return id;
      }
      return await Promise.any(enabled.map(verify));
    } catch (error) {
      const mismatch = error.errors?.some((cause) => cause?.code === 'hal_instance_mismatch');
      res.status(mismatch ? 409 : 503).json({
        ok: false,
        error_code: mismatch ? 'hal_instance_mismatch' : 'hal_hashi_identity_unavailable',
      });
      return null;
    }
  }

  async function forward(res, routeName, {
    pathParams = {}, query = null, body = null, requireInstance = false,
    requireBinding = false, readInstanceId = '', instanceId = '',
  } = {}) {
    const connectionId = readInstanceId
      ? await boundReceiptConnection(res, readInstanceId)
      : resolveConnectionId(getActiveConnection());
    if (readInstanceId && !connectionId) return;
    if (!connectionId) {
      return res.status(503).json({ ok: false, error_code: 'hal_hashi_unavailable' });
    }
    let verifiedInstanceId = null;
    if (requireInstance) {
      const declared = (body && typeof body === 'object' ? body.hal_instance_id : undefined)
        ?? (typeof instanceId === 'string' ? instanceId : undefined);
      if (body && typeof body === 'object') delete body.hal_instance_id; // never forwarded upstream
      // An update to an existing rule (rule_id in body, or an explicit route)
      // must carry the binding; a first-time create may establish it from the
      // verified connection identity.
      const hasRuleId = Boolean(
        body && typeof body === 'object' && typeof body.rule_id === 'string' && body.rule_id !== '',
      );
      verifiedInstanceId = await verifyInstance(res, connectionId, declared, {
        requireBinding: requireBinding || hasRuleId,
      });
      if (verifiedInstanceId === null) return;
    }
    let target = HAL_ROUTES[routeName].target;
    for (const [key, value] of Object.entries(pathParams)) {
      target = target.replace(`{${key}}`, encodeSegment(value));
    }
    if (query) {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value !== null) params.set(key, String(value));
      }
      if ([...params].length) target += `?${params}`;
    }
    const init = {
      method: HAL_ROUTES[routeName].method,
      headers: { Accept: 'application/json' },
    };
    if (body !== null && body !== undefined) {
      const serialized = JSON.stringify(body);
      if (Buffer.byteLength(serialized, 'utf8') > MAX_BODY_BYTES) {
        return res.status(413).json({ ok: false, error_code: 'hal_body_too_large' });
      }
      init.headers['Content-Type'] = 'application/json';
      init.body = serialized;
    }
    try {
      const response = await gateway.request(target, init, connectionId);
      const text = await response.text();
      let payload;
      try {
        payload = text ? JSON.parse(text) : null;
      } catch {
        payload = null;
      }
      if (!response.ok) {
        return res.status(response.status).json(
          payload || { ok: false, error_code: `hal_upstream_${response.status}` },
        );
      }
      // Return the server-verified instance identity so the Canvas can persist
      // the authoritative binding (never a stale Inspector cache value).
      const out = payload || { ok: true };
      if (verifiedInstanceId !== null) {
        out.instance_id = verifiedInstanceId;
        out.hal_instance_id = verifiedInstanceId;
      }
      return res.status(200).json(out);
    } catch (error) {
      if (debugLog?.record) {
        debugLog.record('hal.proxy.unreachable', {
          route: routeName,
          error_code: String(error?.code || error?.name || 'hal_gateway_unreachable').slice(0, 80),
        });
      }
      return res.status(502).json({ ok: false, error_code: 'hal_gateway_unreachable' });
    }
  }

  router.get('/connection', async (_req, res) => {
    const connectionId = resolveConnectionId(getActiveConnection());
    if (!connectionId) {
      return res.status(503).json({ ok: false, error_code: 'hal_hashi_unavailable' });
    }
    try {
      const identity = await gateway.probe(connectionId);
      return res.json({
        ok: true,
        online: Boolean(identity?.online),
        instance_id: identity?.instance?.instance_id ?? null,
      });
    } catch (error) {
      if (debugLog?.record) {
        debugLog.record('hal.proxy.connection_probe_failed', {
          error_code: String(error?.code || error?.name || 'hal_gateway_unreachable').slice(0, 80),
        });
      }
      return res.status(502).json({ ok: false, error_code: 'hal_gateway_unreachable' });
    }
  });

  router.get('/status', (_req, res) => forward(res, 'status'));
  router.post('/validate', (req, res) => forward(res, 'validate', { body: req.body }));
  router.get('/rules', (_req, res) => forward(res, 'listRules'));
  router.post('/rules', (req, res) => forward(res, 'upsertRule', { body: req.body, requireInstance: true }));
  router.post('/rules/:ruleId/enable', (req, res) => forward(res, 'enableRule', {
    pathParams: { ruleId: req.params.ruleId }, body: req.body ?? {}, requireInstance: true, requireBinding: true,
  }));
  router.post('/rules/:ruleId/disable', (req, res) => forward(res, 'disableRule', {
    pathParams: { ruleId: req.params.ruleId }, body: req.body ?? {}, requireInstance: true, requireBinding: true,
  }));
  // Deleting the Canvas node's rule is part of deleting the node; the Canvas
  // id is a hard guard so a stale node can never delete another Canvas's rule.
  router.delete('/rules/:ruleId', (req, res) => forward(res, 'deleteRule', {
    pathParams: { ruleId: req.params.ruleId },
    query: {
      canvas_id: typeof req.query.canvas_id === 'string' ? req.query.canvas_id : undefined,
    },
    instanceId: typeof req.query.instance_id === 'string' ? req.query.instance_id : '',
    requireInstance: true,
    requireBinding: true,
  }));
  router.get('/canvases', (_req, res) => forward(res, 'listCanvases'));
  router.post('/canvases/:canvasId/activate', (req, res) => {
    const canvasId = req.params.canvasId;
    let bindings;
    try {
      if (getCanvasDocument) {
        const { nodes } = getCanvasDocument(canvasId, { allowMissing: canvasId === 'default' });
        bindings = Object.fromEntries(nodes
          .filter((node) => node.type === 'hal' && node.data?.hal_rule_id)
          .map((node) => [node.id, node.data.hal_rule_id]));
      }
    } catch (error) {
      return res.status(error?.status || 500).json({
        ok: false, error_code: error?.code || 'canvas_binding_read_failed',
      });
    }
    return forward(res, 'activateCanvas', {
      pathParams: { canvasId },
      body: bindings ? { bindings } : {},
    });
  });
  router.post('/canvases/:canvasId/close', (req, res) => forward(res, 'closeCanvas', {
    pathParams: { canvasId: req.params.canvasId },
  }));
  router.delete('/canvases/:canvasId', (req, res) => forward(res, 'deleteCanvas', {
    pathParams: { canvasId: req.params.canvasId },
  }));
  router.get('/runs', (req, res) => forward(res, 'listRuns', {
    readInstanceId: typeof req.query.instance_id === 'string' ? req.query.instance_id : '',
    query: {
      limit: typeof req.query.limit === 'string' ? req.query.limit : undefined,
      // Forwarded so HASHI filters by rule before applying the limit; other
      // rules' runs must not crowd out the rule being inspected.
      rule_id: typeof req.query.rule_id === 'string' ? req.query.rule_id : undefined,
    },
  }));
  router.get('/runs/:execId', (req, res) => forward(res, 'runDetail', {
    pathParams: { execId: req.params.execId },
    readInstanceId: typeof req.query.instance_id === 'string' ? req.query.instance_id : '',
  }));

  return router;
}
