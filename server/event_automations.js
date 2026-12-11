/**
 * HEA v1 public surface: catalogue, rule CRUD and status readout.
 *
 * Rules are validated against the authenticated HASHI Agent catalogue at
 * creation time (source and target must exist on the selected instance).
 * Same-Agent rules are allowed; the feed-level automation_origin guard keeps
 * the default non-recursive.
 *
 * This Workbench owns its rules and processes its own events; no other
 * Workbench may claim execution ownership or make these rules read-only.
 */
import express from 'express';

import { createLocalWorkbenchRequestGuard } from './local_workbench_request.js';
import { HEA_EVENTS, HEA_JOB_STATES, validateHeaRule } from './hea_store.js';
import { HeaStore } from './hea_store.js';
import { HeaEngine, parseRunAdmission, readGatewayJson } from './hea_engine.js';

export { HEA_EVENTS, HEA_JOB_STATES, HeaStore, HeaEngine, parseRunAdmission, validateHeaRule };

async function activateForMutation(engine) {
  if (engine.isRunning()) return;
  // Only this Workbench's local runner is involved. No shared directory lease
  // and no dependency on another Workbench process.
  const started = await engine.activate();
  if (started !== true) {
    throw Object.assign(new Error('hea_engine_unavailable'), {
      status: 503, code: 'hea_engine_unavailable',
    });
  }
}

/**
 * Enable a rule with a fresh trigger baseline, or disable it with the
 * pre-admission cancellation semantics.
 *
 * On resume, the baseline is the CURRENT authenticated HASHI event cursor
 * (after=-1&limit=1 answers {events:[], next_cursor:latest} without waiting).
 * The retrieved cursor and enabled=true are applied in ONE journal operation,
 * so events from the paused interval (cursor <= baseline) can never match and
 * no unrelated rule loses its position.
 */
async function setRuleEnabled({ store, engine, gateway, getActiveConnection, getConnection, ruleId, enabled, targetInstanceId = null }) {
  if (!enabled) {
    const entry = store.rule(ruleId);
    if (!entry) throw Object.assign(new Error('hea_rule_not_found'), { status: 404, code: 'hea_rule_not_found' });
    // A migration declares the target HASHI instance; the legacy rule must
    // belong to that same instance, otherwise pausing it is a cross-instance
    // mistake that must be refused (never silently redirected).
    if (targetInstanceId != null && String(targetInstanceId).trim() !== '') {
      if (String(entry.instance_id || '').trim().toLowerCase() !== String(targetInstanceId).trim().toLowerCase()) {
        throw Object.assign(new Error('hea_instance_mismatch'), { status: 409, code: 'hea_instance_mismatch' });
      }
    }
    return store.setEnabled(ruleId, false, { cancelPending: true });
  }
  const entry = store.rule(ruleId);
  if (!entry) throw Object.assign(new Error('hea_rule_not_found'), { status: 404, code: 'hea_rule_not_found' });
  let connection;
  try {
    connection = getConnection ? getConnection(entry.connection_id) : getActiveConnection();
  } catch {
    connection = null;
  }
  if (!connection?.id || connection.id !== entry.connection_id || connection.enabled === false) {
    throw Object.assign(new Error('hea_hashi_connection_unavailable'), { status: 503, code: 'hea_hashi_connection_unavailable' });
  }
  let baseline;
  try {
    const baselineResponse = await gateway.request(
      '/api/v1/automation/events?after=-1&limit=1', {}, connection.id,
    );
    baseline = await readGatewayJson(baselineResponse);
  } catch (error) {
    // HASHI temporarily offline: resume must not fall back to the stale
    // connection cursor, which would replay paused-interval events. The rule
    // stays paused and the caller retries when HASHI is back.
    throw Object.assign(new Error('hea_resume_baseline_unavailable'), {
      status: 503, code: 'hea_resume_baseline_unavailable',
    });
  }
  if (baseline.schema !== 'hashi.automation-events/v1'
      || String(baseline.instance_id).toUpperCase() !== String(entry.instance_id).toUpperCase()
      || !Number.isSafeInteger(baseline.next_cursor)) {
    throw Object.assign(new Error('hea_event_source_mismatch'), { status: 409, code: 'hea_event_source_mismatch' });
  }
  return store.setEnabled(ruleId, true, { startCursor: baseline.next_cursor });
}

export { setRuleEnabled };

export function createHeaRouter({ store, engine, gateway, getActiveConnection, getConnection } = {}) {
  if (!store || !engine || !gateway || !getActiveConnection) throw new TypeError('HEA route dependencies required');
  const router = express.Router();
  router.use(createLocalWorkbenchRequestGuard({ maximumBodyBytes: 32 * 1024 }));

  const errorResponse = (res, error) => res.status(error.status || 500).json({
    ok: false, error_code: String(error.code || 'hea_internal_error'),
  });

  router.get('/catalogue', (_req, res) => res.json({
    ok: true, schema: 1, events: HEA_EVENTS, job_states: HEA_JOB_STATES,
  }));

  router.get('/', (req, res) => {
    const canvasId = String(req.query.canvas_id || '');
    res.json({
      ok: true,
      rules: store.list({ canvasId }),
      jobs: store.recentJobs(canvasId),
      engine: engine.state(),
      connections: [...engine.running.keys()].map((connection_id) => ({
        connection_id,
        error_code: engine.lastErrors.get(connection_id) || null,
      })),
    });
  });

  router.post('/', async (req, res) => {
    try {
      await activateForMutation(engine);
      const rule = validateHeaRule(req.body);
      const connection = getActiveConnection();
      if (!connection?.id) throw Object.assign(new Error('hea_hashi_connection_unavailable'), { status: 503, code: 'hea_hashi_connection_unavailable' });
      const identity = await gateway.probe(connection.id);
      if (!identity.online || !identity.authenticated || !identity.instance?.instance_id) {
        throw Object.assign(new Error('hea_hashi_connection_unverified'), { status: 409, code: 'hea_hashi_connection_unverified' });
      }
      // Confirm source and target Agents exist on the selected instance
      // through the established authenticated HASHI Agent catalogue. F60:
      // a rule may still be created when an Agent is not (yet) visible — the
      // outcome is recorded in the rule's validation instead of blocking
      // creation, and dispatch behaviour is unchanged at runtime.
      let sourceOk = false;
      let targetOk = false;
      try {
        const agentsResponse = await gateway.request('/api/v1/agents', {}, connection.id);
        const agentsBody = await readGatewayJson(agentsResponse);
        const known = new Set(
          (Array.isArray(agentsBody.agents) ? agentsBody.agents : [])
            .map((agent) => String(agent?.agent_id || '').trim().toLowerCase())
            .filter(Boolean),
        );
        sourceOk = known.has(rule.source_agent_id);
        targetOk = known.has(rule.target_agent_id);
      } catch {
        // Catalogue momentarily unavailable: keep both flags false and let
        // validation reflect it; creation is not blocked on availability.
      }
      // F60: the trigger baseline is only required when the rule becomes
      // active. If the event feed is unavailable now, create the rule
      // disabled and let the enable path establish the cursor atomically.
      let baseline = null;
      try {
        const baselineResponse = await gateway.request(
          '/api/v1/automation/events?after=-1&limit=1', {}, connection.id,
        );
        baseline = await readGatewayJson(baselineResponse);
      } catch {
        baseline = null;
      }
      const baselineOk = Boolean(
        baseline
        && baseline.schema === 'hashi.automation-events/v1'
        && String(baseline.instance_id).toUpperCase() === String(identity.instance.instance_id).toUpperCase()
        && Number.isSafeInteger(baseline.next_cursor),
      );
      const entry = store.add(rule, {
        connectionId: connection.id,
        instanceId: String(identity.instance.instance_id),
        startCursor: baselineOk ? baseline.next_cursor : 0,
        enabled: baselineOk,
        validation: {
          state: baselineOk && sourceOk && targetOk ? 'valid' : 'pending',
          source_ok: sourceOk,
          target_ok: targetOk,
          cursor_ok: baselineOk,
          checked_at: new Date().toISOString(),
        },
      });
      engine.refresh();
      return res.status(201).json({ ok: true, rule: entry });
    } catch (error) {
      // A failed mutation must not leave a freshly activated executor
      // heartbeating with no work: refresh falls back to idle and releases
      // the lock when nothing remains.
      engine.refresh();
      return errorResponse(res, error);
    }
  });

  router.post('/:ruleId/enabled', async (req, res) => {
    const enabled = Boolean(req.body?.enabled);
    try {
      // Pausing an existing rule is a local data operation and must never be
      // blocked by the execution engine failing to start. Resume/enable relies
      // on a real event baseline and can require the engine.
      if (enabled) {
        await activateForMutation(engine);
      }
      const rule = await setRuleEnabled({
        store, engine, gateway, getActiveConnection, getConnection,
        ruleId: req.params.ruleId, enabled,
        targetInstanceId: req.body?.target_instance_id,
      });
      engine.refresh();
      return res.json({ ok: true, rule });
    } catch (error) {
      engine.refresh();
      return errorResponse(res, error);
    }
  });

  router.delete('/:ruleId', async (req, res) => {
    try {
      await activateForMutation(engine);
      const result = store.remove(req.params.ruleId);
      engine.refresh();
      return res.json({ ok: true, ...result });
    } catch (error) {
      engine.refresh();
      return errorResponse(res, error);
    }
  });

  return router;
}
