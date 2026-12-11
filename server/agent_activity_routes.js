import express from 'express';
import { readBoundedResponse } from './bounded_response.js';
import { operationFailureDetails } from '../shared/operation_failure_contract.js';

const AGENT = /^[A-Za-z0-9_.:-]{1,160}$/u;
const JOB = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u;
const REVISION = /^[a-f0-9]{64}$/u;
const KINDS = new Set(['cron', 'heartbeat', 'nudge']);

function forwardedHeaders(req) {
  const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
  for (const name of ['authorization', 'x-workbench-session']) {
    const value = req.get(name);
    if (typeof value === 'string' && value.trim()) headers[name] = value;
  }
  return headers;
}

export function createAgentActivityRouter({ connectionForRequest, bridgeForConnection }) {
  const router = express.Router();
  async function forward(req, res, operation) {
    res.set('Cache-Control', 'no-store');
    const { agentId, jobId, slot } = req.params;
    const body = req.body;
    const workzoneOperation = operation === 'workzone-set' || operation === 'workzone-delete';
    if (!AGENT.test(agentId) || agentId === '.' || agentId === '..' || (jobId && !JOB.test(jobId))
        || (slot && (workzoneOperation ? !/^(?:main|[1-9])$/u.test(slot) : operation === 'parked'
          ? !/^[1-9][0-9]*$/u.test(slot) || !Number.isSafeInteger(Number(slot))
          : !/^(?:[1-9]|10)$/u.test(slot)))
        || !body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ ok: false, error_code: 'invalid_target' });
    }
    const keys = Object.keys(body);
    if (operation === 'toggle') {
      if (!KINDS.has(body.kind) || typeof body.enabled !== 'boolean'
          || keys.some(key => !['kind', 'enabled'].includes(key))) {
        return res.status(400).json({ ok: false, error_code: 'invalid_action' });
      }
    } else if (workzoneOperation) {
      const setting = operation === 'workzone-set';
      const allowed = setting ? ['expected_revision', 'mode', 'path'] : ['expected_revision', 'authorization'];
      if (!Number.isSafeInteger(body.expected_revision) || body.expected_revision < 0
          || keys.some(key => !allowed.includes(key))
          || (setting && (!['add', 'replace'].includes(body.mode) || typeof body.path !== 'string'
            || !body.path.trim() || [...body.path].length > 4096 || /[\u0000-\u001f\u007f]/u.test(body.path)))
          || (!setting && body.authorization !== 'explicit_user_authorization')) {
        return res.status(400).json({ ok: false, error_code: 'invalid_action' });
      }
    } else {
      const allowed = operation === 'job'
        ? ['kind', 'expected_revision', 'only_disabled', 'authorization']
        : ['expected_revision', 'authorization'];
      if (body.authorization !== 'explicit_user_authorization'
          || typeof body.expected_revision !== 'string' || !REVISION.test(body.expected_revision)
          || keys.some(key => !allowed.includes(key))
          || (operation === 'job' && (!KINDS.has(body.kind) || typeof body.only_disabled !== 'boolean'))) {
        return res.status(400).json({ ok: false, error_code: 'invalid_confirmation' });
      }
    }
    let bridge;
    try {
      const connection = connectionForRequest(req, 'Agent management');
      bridge = bridgeForConnection(connection, 'Agent management');
    } catch (error) {
      return res.status(Number(error.status) || 409).json({ ok: false, error_code: error.code || 'connection_changed' });
    }
    const root = `/api/agents/${encodeURIComponent(agentId)}`;
    const path = workzoneOperation
      ? `${root}/workzones/${encodeURIComponent(slot)}${operation === 'workzone-delete' ? '/delete-if-unchanged' : ''}`
      : operation === 'prompt'
        ? `${root}/system-prompts/${encodeURIComponent(slot)}/delete-if-unchanged`
        : operation === 'parked'
          ? `${root}/parked-topics/${encodeURIComponent(slot)}/delete-if-unchanged`
          : `${root}/scheduler/jobs/${encodeURIComponent(jobId)}${operation === 'job' ? '/delete-if-unchanged' : ''}`;
    try {
      const response = await bridge(path, {
        method: operation === 'toggle' ? 'PATCH' : operation === 'workzone-set' ? 'PUT' : 'POST',
        headers: forwardedHeaders(req),
        body: JSON.stringify(body),
        cache: 'no-store',
      });
      let result;
      try { result = JSON.parse((await readBoundedResponse(response, { maxBytes: 65536, timeoutMs: 10000 })).toString('utf8')); } catch { result = null; }
      if (!result || typeof result !== 'object' || Array.isArray(result)) {
        return res.status(502).json({ ok: false, error_code: 'outcome_unknown' });
      }
      if (response.status >= 500 && result.error_code !== 'snapshot_changed') {
        return res.status(response.status).json({ ok: false, error_code: 'outcome_unknown',
          ...operationFailureDetails(result) });
      }
      // The existing toggle endpoint reports both conflicts and durability errors
      // as 409; its response cannot prove whether a write was committed.
      if (operation === 'toggle' && response.status === 409) {
        return res.status(409).json({ ok: false, error_code: 'outcome_unknown' });
      }
      return res.status(response.status).json(result);
    } catch (error) {
      if (error.code === 'connection_changed' || error.code === 'hashi_connection_changed') {
        return res.status(Number(error.status) || 409).json({ ok: false, error_code: 'connection_changed' });
      }
      return res.status(502).json({ ok: false, error_code: 'outcome_unknown' });
    }
  }

  router.patch('/agents/:agentId/scheduler/jobs/:jobId', (req, res) => forward(req, res, 'toggle'));
  router.post('/agents/:agentId/scheduler/jobs/:jobId/delete-if-unchanged', (req, res) => forward(req, res, 'job'));
  router.post('/agents/:agentId/system-prompts/:slot/delete-if-unchanged', (req, res) => forward(req, res, 'prompt'));
  router.post('/agents/:agentId/parked-topics/:slot/delete-if-unchanged', (req, res) => forward(req, res, 'parked'));
  router.put('/agents/:agentId/workzones/:slot', (req, res) => forward(req, res, 'workzone-set'));
  router.post('/agents/:agentId/workzones/:slot/delete-if-unchanged', (req, res) => forward(req, res, 'workzone-delete'));
  return router;
}
