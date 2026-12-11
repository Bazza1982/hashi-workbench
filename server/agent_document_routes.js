import express from 'express';
import { readBoundedResponse } from './bounded_response.js';
import { documentEffectState, documentFailureCode } from '../shared/agent_document_failure_contract.js';

const AGENT = /^[A-Za-z0-9_.:-]{1,160}$/u;
const REVISION = /^[a-f0-9]{64}$/u;
const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
const CONNECTION_CHANGED = new Set(['connection_changed', 'hashi_connection_changed']);

// Transport failures that Workbench itself classified, and that therefore say
// why the exchange stopped. Preserving them is what lets the dialog name the
// reason instead of reporting one generic outage.
const CLASSIFIED_CODES = new Set(['upstream_body_timeout', 'upstream_body_too_large']);

function classifiedFailure(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  const status = Number(error?.status);
  if (!code || CONNECTION_CHANGED.has(code)) return null;
  if (!CLASSIFIED_CODES.has(code) && !/^hashi_[a-z0-9_]+$/u.test(code)) return null;
  if (!Number.isInteger(status) || status < 400 || status > 599) return null;
  return { code, status };
}

/**
 * Describe a failed Agent document exchange without leaking a path or a
 * credential: the Agent, the instance the dialog was pointed at, and the
 * machine-readable reason are what a user needs in order to act.
 */
function agentDocumentFailure(errorCode, { agent, connection, status, effect } = {}) {
  const target = {};
  if (connection) target.instance = String(connection);
  if (agent) target.agent = String(agent);
  if (errorCode) target.error_code = String(errorCode);
  if (Number.isFinite(status) && status > 0) target.upstream_status = Number(status);
  const declared = documentEffectState(effect);
  if (declared) target.effect_state = declared;
  return { ok: false, ...target };
}

// HASHI's Agent management guard answers with a fixed sentence in `error` and
// no error_code. Only these exact pairs are translated, so a dialog can name
// the reason; any other sentence keeps the status and is reported as such.
const GUARD_SENTENCES = new Map([
  ['401|not authenticated', 'not_authenticated'],
  ['403|management access required', 'management_required'],
  ['404|agent not found', 'agent_not_found'],
]);

/** The reason to report for a refusal: the instance's code, then a known guard. */
function instanceFailureCode(result, status) {
  const standard = documentFailureCode(result?.error_code);
  if (standard) return standard;
  const sentence = typeof result?.error === 'string' ? result.error.trim().toLowerCase() : '';
  // An unrecognised sentence is not turned into a code: the dialog then shows
  // the HTTP status rather than echoing prose where a reason belongs.
  return GUARD_SENTENCES.get(`${Number(status)}|${sentence}`) || '';
}

export function createAgentDocumentRouter({ connectionForRequest, bridgeForConnection }) {
  const router = express.Router();
  async function forward(req, res) {
    res.set('Cache-Control', 'private, no-store');
    const agent = req.params.agentId;
    if (!AGENT.test(agent) || agent === '.' || agent === '..') {
      return res.status(400).json(agentDocumentFailure('invalid_target', { agent }));
    }
    if (req.method === 'PUT') {
      const value = req.body;
      if (!value || typeof value !== 'object' || Array.isArray(value)
          || Object.keys(value).sort().join(',') !== 'content,expected_revision'
          || !REVISION.test(value.expected_revision)
          || typeof value.content !== 'string' || Buffer.byteLength(value.content, 'utf8') > MAX_DOCUMENT_BYTES) {
        return res.status(400).json(agentDocumentFailure('invalid_action', { agent }));
      }
    }
    let bridge;
    let connectionLabel = '';
    try {
      // The browser fence is the only proof of which instance the dialog
      // addresses. Without it there is no safe target, so the request stops
      // instead of falling back to whichever connection is selected.
      const connection = connectionForRequest(req, 'Agent document');
      connectionLabel = connection?.id || '';
      bridge = bridgeForConnection(connection, 'Agent document');
    } catch (error) {
      const code = CONNECTION_CHANGED.has(error?.code) ? 'connection_changed' : (error?.code || 'connection_changed');
      return res.status(Number(error?.status) || 409).json(agentDocumentFailure(
        code, { agent, connection: connectionLabel },
      ));
    }
    const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
    // Relay only what the browser itself authenticated with. Workbench never
    // mints an owner credential for this hop: that boundary belongs to the
    // instance, after it has authorized the caller.
    for (const name of ['authorization', 'x-workbench-session']) {
      const value = req.get(name);
      if (typeof value === 'string' && value.trim()) headers[name] = value;
    }
    try {
      const response = await bridge(`/api/agents/${encodeURIComponent(agent)}/agent-document`, {
        method: req.method, headers,
        ...(req.method === 'PUT' ? { body: JSON.stringify(req.body) } : {}),
        cache: 'no-store',
      });
      let result;
      let readFailure = null;
      try { result = JSON.parse((await readBoundedResponse(response, {
        maxBytes: 6 * MAX_DOCUMENT_BYTES + 4096, timeoutMs: 10000,
      })).toString('utf8')); } catch (readError) { result = null; readFailure = readError; }
      if (!result || typeof result !== 'object' || Array.isArray(result)) {
        const classified = classifiedFailure(readFailure);
        const code = classified?.code || (req.method === 'PUT' ? 'outcome_unknown' : 'pcm_unavailable');
        return res.status(classified?.status || 502).json(agentDocumentFailure(
          code, { agent, connection: connectionLabel, status: response.status },
        ));
      }
      const effect = documentEffectState(result.effect_state);
      if (req.method === 'PUT' && response.status >= 500) {
        // A gateway that proves the write never reached the instance states a
        // known outcome, not an unknown one. Only a genuinely unconfirmed
        // write may be checked by reading the document back.
        const notStarted = effect === 'not_started' || effect === 'not_requested';
        return res.status(response.status).json(agentDocumentFailure(
          notStarted ? instanceFailureCode(result, response.status) : 'outcome_unknown',
          { agent, connection: connectionLabel, status: response.status, effect },
        ));
      }
      if (!response.ok) {
        // Preserve the instance's verdict, but always name what failed.
        return res.status(response.status).json(agentDocumentFailure(
          instanceFailureCode(result, response.status),
          { agent, connection: connectionLabel, status: response.status, effect },
        ));
      }
      return res.status(response.status).json(result);
    } catch (error) {
      const classified = classifiedFailure(error);
      if (classified) {
        return res.status(classified.status).json(agentDocumentFailure(
          classified.code, { agent, connection: connectionLabel },
        ));
      }
      if (CONNECTION_CHANGED.has(error?.code)) {
        return res.status(Number(error?.status) || 409).json(agentDocumentFailure(
          'connection_changed', { agent, connection: connectionLabel },
        ));
      }
      return res.status(502).json(agentDocumentFailure(
        req.method === 'PUT' ? 'outcome_unknown' : 'pcm_unavailable',
        { agent, connection: connectionLabel },
      ));
    }
  }
  router.get('/agents/:agentId/agent-document', forward);
  router.put('/agents/:agentId/agent-document', forward);
  return router;
}
