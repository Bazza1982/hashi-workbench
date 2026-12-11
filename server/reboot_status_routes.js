import express from 'express';

import {
  readRebootStatus,
  rebootStatusUnavailableBody,
  startQueryBudget,
} from './reboot_status_response.js';

export const REBOOT_OPERATION_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * `GET /api/runtime/reboot/operations` and its per-operation sibling.
 *
 * Both are read while the Remote restarts, so both must answer in a controlled
 * way at exactly that moment. A restart window is not an internal defect: an
 * upstream that is unavailable, unreadable, or slower than the query deadline
 * answers 503 with a readable body, while normal answers and business 4xx pass
 * through untouched.
 */
export function createRebootStatusRouter({
  connectionFor,
  sendFor,
  observe = async (payload) => payload,
  timeoutMs = 30_000,
  record = () => {},
  sendError,
} = {}) {
  if (typeof connectionFor !== 'function' || typeof sendFor !== 'function') {
    throw new TypeError('A reboot status router needs connectionFor and sendFor.');
  }
  if (typeof sendError !== 'function') {
    throw new TypeError('A reboot status router needs sendError.');
  }
  const router = express.Router();

  const unavailable = (res, reason, extra = {}) => res.status(503).set(NO_STORE)
    .json(rebootStatusUnavailableBody(reason, extra));

  async function answer(req, res, { path, connection, logName, logFields }) {
    const send = sendFor(connection);
    // One budget covers the status read *and* the health reading that follows a
    // completed receipt. The receipt is a fact as soon as it arrives, but the
    // entry is still one query: a health body that never finishes must not hold
    // the answer past the deadline the caller was promised.
    const budget = startQueryBudget(timeoutMs);
    try {
      const outcome = await readRebootStatus(
        (signal) => send(path, { method: 'GET', headers: NO_STORE, signal }),
        { timeoutMs: budget.remaining() },
      );
      if (outcome.kind === 'failed') throw outcome.error;
      if (outcome.kind === 'answer') {
        // An observation that cannot finish keeps the receipt and leaves the
        // recovery unconfirmed; it never turns the answer into a failure.
        const payload = outcome.ok
          ? await observe(outcome.payload, send, { signal: budget.signal })
          : outcome.payload;
        return res.status(outcome.status).set(NO_STORE).json(payload);
      }
      record(logName, { ...logFields, status: outcome.status, outcome: outcome.kind },
        { severity: 'warning', correlationId: req.hashiCorrelationId });
      if (outcome.kind === 'timeout') return unavailable(res, 'query_timeout');
      if (outcome.kind === 'upstream_unavailable') {
        return unavailable(res, 'upstream_unavailable', { upstream_status: outcome.status });
      }
      return unavailable(res, 'unreadable', { upstream_status: outcome.status });
    } finally {
      budget.stop();
    }
  }

  router.get('/reboot/operations', async (req, res) => {
    let connection = null;
    try {
      const requested = String(req.query.connection_id || '').trim();
      connection = requested ? connectionFor(requested) : null;
    } catch (error) {
      return sendError(res, error);
    }
    if (!connection?.enabled) {
      return res.status(409).json({ ok: false, error_code: 'reboot_connection_unavailable' });
    }
    try {
      return await answer(req, res, {
        path: '/api/runtime/reboot/operations',
        connection,
        logName: 'runtime.reboot.status_unreadable',
        logFields: { instance_id: connection.id },
      });
    } catch (error) {
      return sendError(res, error);
    }
  });

  router.get('/reboot/operations/:operationId', async (req, res) => {
    const operationId = String(req.params.operationId || '').trim();
    const agentId = String(req.query.agent_id || '').trim();
    const afterSequenceText = String(req.query.after_sequence ?? '0').trim();
    const validAgentId = agentId.length > 0 && agentId.length <= 160
      && !/[\u0000-\u001F\u007F/?#&=]/u.test(agentId);
    if (!REBOOT_OPERATION_ID.test(operationId) || !validAgentId || !/^\d{1,12}$/.test(afterSequenceText)) {
      return res.status(400).json({
        ok: false,
        error_code: 'reboot_operation_query_invalid',
        error: 'A valid reboot operation id, agent_id, and after_sequence are required.',
      });
    }
    let connection = null;
    if (req.query.connection_id) {
      try {
        connection = connectionFor(String(req.query.connection_id));
      } catch (error) {
        return sendError(res, error);
      }
      if (!connection || !connection.enabled) {
        return res.status(409).json({ ok: false, error_code: 'reboot_connection_unavailable' });
      }
    }
    const path = `/api/runtime/reboot/operations/${encodeURIComponent(operationId)}`
      + `?agent_id=${encodeURIComponent(agentId)}`
      + `&after_sequence=${encodeURIComponent(afterSequenceText)}`;
    const logFields = { operation_id: operationId, agent_id: agentId };
    try {
      return await answer(req, res, {
        path,
        connection,
        logName: 'runtime.reboot.operation_status_unreadable',
        logFields,
      });
    } catch (error) {
      record('runtime.reboot.operation_read_failed', {
        ...logFields,
        error: String(error?.message || error),
      }, { severity: 'warning', correlationId: req.hashiCorrelationId });
      return sendError(res, error);
    }
  });

  return router;
}
