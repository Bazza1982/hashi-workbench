import crypto from 'node:crypto';
import express from 'express';

import {
  AGENT_ACCESS_REASONS,
  agentAccessHeaders,
  agentAccessPayloadHash,
  agentCallerIsOwner,
} from '../../agent_access_auth.js';
import { minatoCallerHasScope } from '../../minato_caller.js';
import { normalizeGrantScope } from './access_grants.js';
import {
  CANVAS_AGENT_OPERATION_CONTRACT,
  canvasGrantNodeIds,
} from './operation_service.js';
import {
  CanvasAgentError,
  requireAuthenticatedCanvasCaller,
} from './errors.js';

/**
 * The cross-machine Agent entry.
 *
 * It is a thin façade over the Canvas Agent services the local MCP handler
 * already uses, so grant checks, proposal diff/risk, the confirmation token,
 * the operation ledger and source binding keep exactly one implementation.
 * Nothing here is a new write path: every mutation still goes through the
 * service that enforces the owner's grant and confirmation rules.
 *
 * Reaching this router requires an identity the guard verified, so a request
 * that somehow arrives without one is refused rather than treated as local.
 */
const ACTIONS = Object.freeze({
  list_canvases: 'canvas.discover',
  read_canvas: 'canvas.read',
  read_canvas_status: 'canvas.read',
  read_grants: 'canvas.read',
  issue_grant: 'canvas.grant',
  read_proposal: 'canvas.read',
  propose: 'canvas.propose',
  apply: 'canvas.apply',
  read_operation: 'canvas.read',
  read_ledger: 'canvas.read',
  read_source: 'canvas.source.read',
  prepare_handoff: 'canvas.handoff.prepare',
  deliver_handoff: 'canvas.handoff.deliver',
});

/**
 * Actions whose target is a proposal rather than a path. Their Canvas is the
 * one the proposal belongs to; the id a caller writes into the body is a
 * claim, never the target.
 */
const PROPOSAL_ACTIONS = new Set(['read_proposal', 'apply']);

/**
 * Actions that name no Canvas. They read state the caller already owns
 * (its grants, one operation receipt, its own audit trail) and must not mint
 * authority on any Canvas as a side effect.
 */
const NO_CANVAS_ACTIONS = new Set(['read_grants', 'read_operation', 'read_ledger']);

/** The one action whose purpose is the Canvas list itself. */
const DISCOVERY_ACTION = 'list_canvases';

/**
 * Actions that write their own grant, on their own terms, and must therefore
 * never receive the automatic one the wrapper hands out before the handler.
 */
const SELF_GRANTED_ACTIONS = new Set(['issue_grant', 'apply']);

/**
 * Which Canvas grant operation each Agent scope buys. A signed Agent's
 * credential is the authority; the Canvas grant it receives here is derived
 * from that credential and is never wider, so a read-only Agent ends up
 * holding a read-only grant instead of a whole-canvas one.
 */
const GRANT_OPERATION_BY_SCOPE = Object.freeze({
  'canvas.discover': 'discover',
  'canvas.read': 'read',
  'canvas.propose': 'propose',
  'canvas.apply': 'apply',
  'canvas.grant': 'approval',
  'canvas.source.read': 'source',
  'canvas.handoff.prepare': 'handoff',
  'canvas.handoff.deliver': 'handoff',
});

const ALL_GRANT_OPERATIONS = Object.freeze([
  'approval', 'apply', 'discover', 'handoff', 'propose', 'read', 'source',
]);

/** Grant operations covered by the scopes this credential actually holds. */
export function grantOperationsForScopes(scopes) {
  const held = new Set(Array.isArray(scopes) ? scopes : []);
  if (held.has('*') || held.has('canvas.owner')) return [...ALL_GRANT_OPERATIONS];
  const operations = new Set();
  for (const [scope, operation] of Object.entries(GRANT_OPERATION_BY_SCOPE)) {
    const prefix = `${scope.split('.').slice(0, -1).join('.')}.*`;
    if (held.has(scope) || held.has(prefix)) operations.add(operation);
  }
  return ALL_GRANT_OPERATIONS.filter((operation) => operations.has(operation));
}

/**
 * The verified caller, whichever identity door let the request in: the local
 * guard sets `agentAccess`, the cross-machine gateway sets `agentPrincipal`.
 */
function callerOf(req) {
  return req?.agentAccess?.caller || req?.agentPrincipal || null;
}

function requestHash(req) {
  return agentAccessPayloadHash(req.agentRawBody || req.agentAccessRawBody || Buffer.alloc(0));
}

function denied(res, code, extra = {}) {
  return res.status(code === 'scope_denied' ? 403 : 401).json({
    ok: false,
    error_code: code,
    error: AGENT_ACCESS_REASONS[code] || 'Agent access denied.',
    ...extra,
  });
}

function actionError(error, res) {
  return res.status(Number(error?.status) || 400).json({
    ok: false,
    error_code: error?.code || 'canvas_agent_access_error',
    error: String(error?.message || error),
    details: error?.details || undefined,
  });
}

function contractOf(value) {
  return String(value || CANVAS_AGENT_OPERATION_CONTRACT);
}

/** A whole Canvas can only be backed by another whole-Canvas grant. */
function grantScopeCovers(document, held, wanted, wantedIds) {
  if (wanted.kind === 'summary' || held.kind === 'whole') return true;
  if (wanted.kind === 'whole' || held.kind === 'summary') return false;
  const heldIds = new Set(canvasGrantNodeIds(document, held));
  return wantedIds.every((nodeId) => heldIds.has(nodeId));
}

/**
 * Each operation needs one live source grant that covers its scope. Choose
 * the longest-lived qualifying source per operation, then cap the new grant
 * at the earliest expiry among those sources.
 */
function narrowedGrant({ grants, document, caller, canvasId, scope, requested }) {
  const wantedScope = normalizeGrantScope(scope);
  const wantedIds = canvasGrantNodeIds(document, wantedScope);
  if (wantedScope.kind === 'subgraph' || wantedScope.kind === 'selection') {
    const known = new Set(document.nodes.map((node) => String(node.id)));
    if (!wantedIds.length || wantedIds.some((nodeId) => !known.has(nodeId))) {
      throw new CanvasAgentError(
        'CANVAS_PERMISSION_DENIED', 'The requested scope contains an unknown Canvas node.', { status: 403 },
      );
    }
  }
  const now = Date.parse(grants.now());
  const allowed = new Set(grantOperationsForScopes(caller?.scopes));
  const backed = new Map();
  for (const grant of grants.list({ canvas_id: canvasId, principal_id: caller.principal_id })) {
    const expiresAt = Date.parse(grant.expires_at);
    if (grant.principal_type !== caller.principal_type || grant.revoked_at || !(expiresAt > now)) continue;
    let held;
    try {
      held = normalizeGrantScope(grant.scope);
    } catch {
      continue;
    }
    if (!grantScopeCovers(document, held, wantedScope, wantedIds)) continue;
    const whole = held.kind === 'whole';
    for (const operation of grant.operations || []) {
      if (!allowed.has(operation)) continue;
      const prior = backed.get(operation);
      if (!prior || expiresAt > prior.expiresAt || (expiresAt === prior.expiresAt && whole)) {
        backed.set(operation, { expiresAt, whole });
      }
    }
  }

  let operations;
  if (requested === undefined || requested === null) {
    operations = ALL_GRANT_OPERATIONS.filter((operation) => backed.has(operation));
    if (!operations.length) {
      throw new CanvasAgentError(
        'CANVAS_PERMISSION_DENIED',
        'This Agent holds no operation it could narrow a grant to on this Canvas.',
        { status: 403 },
      );
    }
  } else {
    if (!Array.isArray(requested)) {
      throw new CanvasAgentError('CANVAS_SPEC_INVALID', 'Grant operations must be an array.');
    }
    const wanted = [...new Set(requested.map(String))];
    const outside = wanted.filter((operation) => !backed.has(operation));
    if (outside.length) {
      throw new CanvasAgentError(
        'CANVAS_PERMISSION_DENIED',
        'The requested operations exceed what this Agent credential and its existing grant allow.',
        { status: 403, details: { denied_operations: outside } },
      );
    }
    operations = ALL_GRANT_OPERATIONS.filter((operation) => wanted.includes(operation));
  }

  const sources = operations.map((operation) => backed.get(operation));
  const scoped = wantedScope.kind === 'subgraph' && sources.some((source) => !source.whole)
    ? { kind: 'selection', node_ids: wantedIds }
    : wantedScope;
  return {
    operations,
    // A dynamic subgraph has room to grow only when backed by whole-Canvas
    // sources. Otherwise preserve the node set covered at issue time.
    scope: scoped,
    expiresNoLaterThan: Math.min(...sources.map((source) => source.expiresAt)),
  };
}

export function createAgentAccessRouter({
  grants,
  canvasService,
  proposalService = null,
  proposals = null,
  operationService = null,
  operationLedger = null,
  sourceService = null,
  handoffService = null,
  debugLog = null,
} = {}) {
  if (!grants || !canvasService) {
    throw new TypeError('createAgentAccessRouter requires grants and canvasService');
  }
  const router = express.Router();

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    // Defence in depth: the identity door sets this after verifying the
    // credential. Whichever door the request came through, an unverified
    // caller never reaches a Canvas service.
    if (!callerOf(req)) {
      return denied(res, 'missing_credentials');
    }
    return next();
  });

  function audit(req, {
    action,
    status,
    canvasId = '',
    proposalId = '',
    declaredCanvasId = '',
    reason = '',
    detail = '',
    caller = null,
  }) {
    try {
      operationLedger?.recordAccess?.({
        action,
        caller: caller || callerOf(req),
        claimed_principal_id: req.agentAccess?.agent_id
          || agentAccessHeaders(req).agentId
          || '',
        request_hash: requestHash(req),
        status,
        canvas_id: canvasId,
        proposal_id: proposalId,
        declared_canvas_id: declaredCanvasId,
        reason,
        detail,
      });
    } catch (error) {
      debugLog?.record?.('canvas.agent_access.audit_failed', {
        action,
        exception_type: error?.constructor?.name || 'Error',
      }, { severity: 'warning' });
    }
  }

  /**
   * What the request acts on.
   *
   * A proposal action's target is the Canvas the proposal itself belongs to,
   * and only when that proposal is the caller's own. The id a caller writes
   * into the body is a claim: it is kept beside the verified target so a
   * mismatched claim stays traceable, but it never decides which Canvas a
   * grant or a ledger row names. When the proposal cannot be resolved the
   * request keeps its proposal id and no Canvas at all.
   */
  function targetOf(req, actionName, caller) {
    const declaredCanvasId = String(req.params?.canvasId || req.body?.canvas_id || '');
    const proposalId = String(req.params?.proposalId || req.body?.proposal_id || '');
    if (!PROPOSAL_ACTIONS.has(actionName)) {
      return { canvasId: declaredCanvasId, proposalId, declaredCanvasId: '' };
    }
    const resolved = canvasOfProposal(caller, proposalId);
    if (resolved) {
      return {
        canvasId: resolved,
        proposalId,
        declaredCanvasId: declaredCanvasId && declaredCanvasId !== resolved
          ? declaredCanvasId
          : '',
      };
    }
    return { canvasId: '', proposalId, declaredCanvasId };
  }

  /**
   * The Canvas a proposal belongs to, but only when that proposal is the
   * caller's own: an Agent must not learn another Agent's Canvas from a refused
   * request. Anything unresolvable simply stays unnamed.
   */
  function canvasOfProposal(caller, proposalId) {
    if (!proposalId || !proposals) return '';
    try {
      const record = proposals.getInternal(proposalId);
      if (record?.created_by?.principal_id !== caller?.principal_id) return '';
      if (record?.created_by?.principal_type !== caller?.principal_type) return '';
      return String(record.canvas_id || '');
    } catch {
      return '';
    }
  }

  function ensureGrantOnCanvas(caller, canvasId, operations) {
    if (!canvasId || !operations.length) return;
    try {
      canvasService.get(canvasId);
    } catch {
      return;
    }
    try {
      grants.ensure({
        principal_type: caller.principal_type,
        principal_id: caller.principal_id,
        canvas_id: canvasId,
        scope: { kind: 'whole' },
        operations,
        issued_by: 'agent-access',
      });
    } catch (error) {
      debugLog?.record?.('canvas.agent_access.grant_failed', {
        agent_id: caller.principal_id,
        canvas_id: canvasId,
        error_code: error?.code || 'canvas_grant_failed',
      }, { severity: 'warning' });
    }
  }

  function canvasIds() {
    if (typeof canvasService.list !== 'function') return [];
    try {
      return canvasService.list().map((canvas) => String(canvas?.id || '')).filter(Boolean);
    } catch {
      return [];
    }
  }

  /**
   * Issue the Agent's Canvas grant, and only for a target the request has
   * already been held to.
   *
   * Reading the audit trail, listing its own grants and reading one operation
   * receipt name no Canvas, so they mint nothing — the earlier wrapper granted
   * every Canvas on the instance for those calls. Discovery is the one action
   * whose point is the Canvas list, so it buys the discovery operation alone.
   * Every other action grants on the Canvas it actually resolved to, with the
   * operations its credential covers, and never on a Canvas it merely claimed.
   */
  function ensureScopedGrant(caller, { action: actionName, canvasId }) {
    const operations = grantOperationsForScopes(caller?.scopes);
    if (!operations.length) return;
    if (NO_CANVAS_ACTIONS.has(actionName)) return;
    // Two actions own their grant bookkeeping and are never granted for here.
    //
    // `issue_grant` decides its own footprint from the grants the caller held
    // *before* it arrived; an automatic grant would be indistinguishable from
    // existing footing and would let the caller approve its own widening.
    //
    // `apply` has its grant written by the proposal service, after the same
    // submit validation that decides the apply — otherwise an expired or
    // conflicted proposal would leave a grant behind on a refused call.
    if (SELF_GRANTED_ACTIONS.has(actionName)) return;
    if (actionName === DISCOVERY_ACTION) {
      const discovery = operations.includes('discover') ? ['discover'] : [];
      for (const target of canvasIds()) ensureGrantOnCanvas(caller, target, discovery);
      return;
    }
    ensureGrantOnCanvas(caller, canvasId, operations);
  }

  /**
   * Wrap one action: authenticate, check the scope, run the action's own
   * pre-check (an apply without the owner's token is refused before anything is
   * granted), issue the matching grant, then hand over. The audit row is
   * written for allowed, denied and failed calls alike, so a refusal is as
   * traceable as a success.
   */
  function action(name, handler, { precheck = null } = {}) {
    const required = ACTIONS[name];
    return async (req, res) => {
      let caller;
      try {
        caller = requireAuthenticatedCanvasCaller(callerOf(req));
      } catch {
        return denied(res, 'missing_credentials');
      }
      const target = targetOf(req, name, caller);
      const { canvasId } = target;
      if (!minatoCallerHasScope(caller, required)) {
        audit(req, {
          action: name,
          status: 'denied',
          canvasId,
          proposalId: target.proposalId,
          declaredCanvasId: target.declaredCanvasId,
          reason: 'scope_denied',
          caller,
        });
        return denied(res, 'scope_denied', { required_scope: required });
      }
      if (typeof precheck === 'function') {
        try {
          precheck(req, { caller, canvasId, proposalId: target.proposalId });
        } catch (error) {
          const code = error?.code || 'canvas_agent_access_error';
          audit(req, {
            action: name,
            // Same status the handler's own failure produced before the check
            // moved in front of the grant, so the audit vocabulary is unchanged;
            // what is new is the target it now carries.
            status: 'failed',
            canvasId,
            proposalId: target.proposalId,
            declaredCanvasId: target.declaredCanvasId,
            reason: code,
            detail: error?.message,
            caller,
          });
          return actionError(error, res);
        }
      }
      ensureScopedGrant(caller, { action: name, canvasId });
      try {
        const result = await handler(req, { caller, required, canvasId, proposalId: target.proposalId });
        // The Canvas the call actually touched, when the services know it.
        const touchedCanvasId = canvasId
          || String(result?.canvas?.id || result?.proposal?.canvas_id || '');
        const touchedProposalId = target.proposalId
          || String(result?.proposal?.proposal_id || '');
        audit(req, {
          action: name,
          status: 'allowed',
          canvasId: touchedCanvasId,
          proposalId: touchedProposalId,
          declaredCanvasId: target.declaredCanvasId,
          caller,
        });
        debugLog?.record?.('canvas.agent_access.allowed', {
          action: name,
          agent_id: caller.principal_id,
          canvas_id: canvasId || null,
        });
        return res.json({ ok: true, ...result });
      } catch (error) {
        const code = error?.code || 'canvas_agent_access_error';
        audit(req, {
          action: name,
          status: 'failed',
          canvasId,
          proposalId: target.proposalId,
          declaredCanvasId: target.declaredCanvasId,
          reason: code,
          detail: error?.message,
          caller,
        });
        debugLog?.record?.('canvas.agent_access.failed', {
          action: name,
          agent_id: caller.principal_id,
          canvas_id: canvasId || null,
          error_code: code,
        }, { severity: 'warning' });
        return actionError(error, res);
      }
    };
  }

  function proposeService() {
    if (!proposalService) {
      throw new CanvasAgentError(
        'CANVAS_STORAGE_RECOVERY_REQUIRED',
        'Canvas proposal service is unavailable.',
      );
    }
    return proposalService;
  }

  router.get('/canvases', action('list_canvases', (_req, { caller }) => {
    if (!operationService) {
      throw new CanvasAgentError(
        'CANVAS_STORAGE_RECOVERY_REQUIRED',
        'Canvas Agent operation service is unavailable.',
      );
    }
    return operationService.list({ caller });
  }));

  router.get('/canvases/:canvasId', action('read_canvas', (req, { caller }) => {
    if (!operationService) {
      throw new CanvasAgentError(
        'CANVAS_STORAGE_RECOVERY_REQUIRED',
        'Canvas Agent operation service is unavailable.',
      );
    }
    return operationService.read({
      canvas_id: String(req.params.canvasId || ''),
      view: req.query.view ? String(req.query.view) : 'structure',
      grant_id: req.query.grant_id ? String(req.query.grant_id) : undefined,
    }, { caller });
  }));

  router.get('/canvases/:canvasId/status', action('read_canvas_status', (req, { caller }) => {
    if (!operationService) {
      throw new CanvasAgentError(
        'CANVAS_STORAGE_RECOVERY_REQUIRED',
        'Canvas Agent operation service is unavailable.',
      );
    }
    return operationService.status({
      canvas_id: String(req.params.canvasId || ''),
      grant_id: req.query.grant_id ? String(req.query.grant_id) : undefined,
    }, { caller });
  }));

  router.get('/grants', action('read_grants', (req, { caller }) => ({
    grants: grants.list({
      canvas_id: req.query.canvas_id ? String(req.query.canvas_id) : undefined,
      // An Agent sees its own grants only, never another principal's.
      principal_id: caller.principal_id,
    }),
  })));

  router.post('/grants', action('issue_grant', (req, { caller }) => {
    const canvasId = String(req.body?.canvas_id || '');
    const { document } = canvasService.get(canvasId);
    const scope = req.body?.scope || { kind: 'summary' };
    // The footprint may only narrow, and one operation at a time: what the
    // credential allows and what a single grant the Agent already holds both
    // carries and covers for the requested scope. Asking for more is refused
    // before anything is written.
    const narrowed = narrowedGrant({
      grants,
      document,
      caller,
      canvasId,
      scope,
      requested: req.body?.operations,
    });
    const grant = grants.issue({
      principal_type: 'agent',
      // A cross-machine Agent can only ever mint a grant for itself.
      principal_id: caller.principal_id,
      canvas_id: canvasId,
      scope: narrowed.scope,
      operations: narrowed.operations,
      expires_at: req.body?.expires_at,
      issued_by: caller.principal_id,
    }, { expiresNoLaterThan: narrowed.expiresNoLaterThan });
    debugLog?.record?.('canvas.agent_access.grant_issued', {
      agent_id: caller.principal_id,
      canvas_id: canvasId,
      grant_id: grant.grant_id,
      scope: grant.scope.kind,
    });
    return { grant };
  }));

  router.get('/proposals/:proposalId', action('read_proposal', (req, { caller }) => {
    const service = proposeService();
    const proposal = service.get({
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      proposal_id: String(req.params.proposalId || ''),
      grant_id: req.query.grant_id ? String(req.query.grant_id) : undefined,
    }, { caller });
    return { proposal };
  }));

  router.post('/proposals', action('propose', (req, { caller }) => proposeService().proposeUpdate({
    contract_version: contractOf(req.body?.contract_version),
    canvas_id: String(req.body?.canvas_id || ''),
    operation_id: String(req.body?.operation_id || ''),
    expected_revision: req.body?.expected_revision,
    spec: req.body?.spec,
    summary: req.body?.summary,
    grant_id: req.body?.grant_id,
    compatibility_mode: req.body?.compatibility_mode === true,
  }, { caller, req })));

  router.post('/proposals/:proposalId/apply', action('apply', (req, { caller, canvasId }) => {
    const token = String(req.body?.confirmation_token || '');
    const operations = grantOperationsForScopes(caller?.scopes);
    return proposeService().apply({
      contract_version: contractOf(req.body?.contract_version),
      proposal_id: String(req.params.proposalId || ''),
      expected_revision: req.body?.expected_revision,
      idempotency_key: String(req.body?.idempotency_key || ''),
      confirmation_token: token || undefined,
      grant_id: req.body?.grant_id,
    }, { caller, req }, {
      // The credential is the Agent's authority; its Canvas grant is the same
      // authority materialised on this Canvas. The proposal service checks the
      // candidate under the normal grant rules and only writes it once the
      // apply itself has passed validation and committed, so every refusal —
      // expired, conflicted, failed commit — ends with the grant store
      // unchanged and no grant of the caller's revoked or left behind.
      grantCandidate: canvasId && operations.length
        ? grants.provisional({
          principal_type: 'agent',
          principal_id: caller.principal_id,
          canvas_id: canvasId,
          scope: { kind: 'whole' },
          operations,
          issued_by: 'agent-access',
        })
        : null,
      persistGrant: canvasId
        ? () => ensureGrantOnCanvas(caller, canvasId, operations)
        : null,
    });
  }, {
    // The owner's confirmation is the only thing that turns a proposal into a
    // Canvas change. An Agent credential that is not explicitly owner-scoped
    // must present that token; a credential that is, may act in the owner's
    // place — never the other way round.
    //
    // The token is checked here by the proposal service itself, the same code
    // apply uses, so a well-formed but wrong token is refused before any grant
    // is written rather than after the write path has already opened.
    precheck(req, { caller, proposalId }) {
      if (agentCallerIsOwner(caller)) return;
      proposeService().requireApplyConfirmation({
        proposal_id: proposalId || String(req.params?.proposalId || ''),
        confirmation_token: req.body?.confirmation_token,
      });
    },
  }));

  router.get('/operations/:operationId', action('read_operation', (req, { caller }) => {
    if (!operationLedger) {
      throw new CanvasAgentError(
        'CANVAS_STORAGE_RECOVERY_REQUIRED',
        'Canvas operation ledger is unavailable.',
      );
    }
    const kind = String(req.query.kind || 'propose');
    const record = operationLedger.find({
      operation_id: String(req.params.operationId || ''),
      kind,
      caller,
    });
    if (!record) {
      throw new CanvasAgentError('CANVAS_REFERENCE_UNRESOLVED', 'Operation was not found.', {
        rpcMessage: 'NOT_FOUND',
        status: 404,
      });
    }
    return { operation: record };
  }));

  router.get('/canvases/:canvasId/source', action('read_source', async (req, { caller }) => {
    if (!sourceService) {
      throw new CanvasAgentError(
        'CANVAS_STORAGE_RECOVERY_REQUIRED',
        'Canvas source service is unavailable.',
      );
    }
    return sourceService.check({
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      canvas_id: String(req.params.canvasId || ''),
      grant_id: req.query.grant_id ? String(req.query.grant_id) : undefined,
    }, { caller });
  }));

  router.post('/handoffs/prepare', action('prepare_handoff', (req, { caller }) => {
    if (!handoffService) {
      throw new CanvasAgentError(
        'CANVAS_STORAGE_RECOVERY_REQUIRED',
        'Canvas handoff service is unavailable.',
      );
    }
    return handoffService.prepare({
      contract_version: contractOf(req.body?.contract_version),
      canvas_id: String(req.body?.canvas_id || ''),
      grant_id: req.body?.grant_id,
      node_ids: req.body?.node_ids,
      root_node_ids: req.body?.root_node_ids,
      depth: req.body?.depth,
      locale_hint: req.body?.locale_hint,
    }, { caller });
  }));

  router.post('/handoffs/deliver', action('deliver_handoff', (req, { caller }) => {
    if (!handoffService) {
      throw new CanvasAgentError(
        'CANVAS_STORAGE_RECOVERY_REQUIRED',
        'Canvas handoff service is unavailable.',
      );
    }
    return handoffService.deliver({
      contract_version: contractOf(req.body?.contract_version),
      canvas_id: String(req.body?.canvas_id || ''),
      grant_id: req.body?.grant_id,
      target_agent_id: req.body?.target_agent_id,
      node_ids: req.body?.node_ids,
      root_node_ids: req.body?.root_node_ids,
      depth: req.body?.depth,
      locale_hint: req.body?.locale_hint,
      operation_id: req.body?.operation_id,
    }, { caller });
  }));

  // The calling Agent can read back its own trail: what it did, what was
  // refused and when. Rows of other Agents are out of reach by construction.
  router.get('/audit/access', action('read_ledger', (req, { caller }) => {
    if (!operationLedger) {
      throw new CanvasAgentError(
        'CANVAS_STORAGE_RECOVERY_REQUIRED',
        'Canvas operation ledger is unavailable.',
      );
    }
    const requested = Number.parseInt(String(req.query.limit || '50'), 10);
    return {
      principal_id: caller.principal_id,
      entries: operationLedger.listAccess({
        principal_id: caller.principal_id,
        limit: Number.isSafeInteger(requested) ? requested : 50,
      }),
    };
  }));

  // Everything else is out of reach on this entry by design.
  router.use((_req, res) => res.status(404).json({
    ok: false,
    error_code: 'agent_access_route_not_found',
    error: 'This entry exposes Canvas actions only.',
  }));

  return router;
}

/**
 * The hook the local provenance guard calls before letting an Agent access
 * request through. Refusals are audited here because the router never runs for
 * them, while the claim in the header is still worth recording.
 */
export function createAgentAccessVerificationHook({
  verify,
  operationLedger = null,
  debugLog = null,
} = {}) {
  if (typeof verify !== 'function') {
    throw new TypeError('createAgentAccessVerificationHook requires a verifier');
  }
  return function verifyAgentAccessRequest(req, rawBody) {
    const outcome = verify({ req, rawBody });
    if (!outcome?.ok) {
      const claimed = agentAccessHeaders(req).agentId;
      try {
        operationLedger?.recordAccess?.({
          action: 'authenticate',
          claimed_principal_id: claimed,
          request_hash: agentAccessPayloadHash(rawBody),
          status: 'denied',
          reason: outcome?.code || 'bad_signature',
        });
      } catch {}
      debugLog?.record?.('canvas.agent_access.rejected', {
        reason: outcome?.code || 'bad_signature',
        claimed_agent_id: String(claimed || '').slice(0, 160) || null,
        route: String(req?.originalUrl || req?.url || '').split('?')[0].slice(0, 200),
      }, { severity: 'warning' });
    }
    return outcome;
  };
}

export function agentAccessRequestHash(body) {
  return crypto.createHash('sha256').update(Buffer.isBuffer(body) ? body : Buffer.from(String(body || ''))).digest('hex');
}
