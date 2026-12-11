import crypto from 'node:crypto';

import { approvalConfigurationHash } from '../../canvas_approval.js';
import { matchesNamespacedContract } from '../../../shared/namespaced_contract.js';
import {
  normalizeCanvasDocument,
} from '../../canvas_store.js';
import { sha256Json } from './canonical_json.js';
import { diffCanvasDocuments } from './diff.js';
import { CanvasAgentError, requireAuthenticatedCanvasCaller } from './errors.js';
import {
  CANVAS_AGENT_OPERATION_CONTRACT,
  canvasGrantNodeIds,
} from './operation_service.js';
import {
  mergeSourceProjection,
  sourceProjectionFingerprints,
} from './source_overlay.js';

const APPROVAL_RUNTIME_FIELDS = [
  'approval_decisions',
  'approval_dispatches',
  'approval_history',
  'approval_request',
  'approval_requester_dispatch',
  'approval_status',
];

function requireOperationId(value) {
  const operationId = String(value || '');
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(operationId)) {
    throw new CanvasAgentError('CANVAS_SPEC_INVALID', 'operation_id is invalid.');
  }
  return operationId;
}

function requireContract(value) {
  if (!matchesNamespacedContract(value, CANVAS_AGENT_OPERATION_CONTRACT)) {
    throw new CanvasAgentError(
      'CANVAS_SPEC_UNSUPPORTED',
      'Canvas Agent operation contract is unsupported.',
    );
  }
}

function preserveExistingState(base, target, preservePositions) {
  const baseNodes = new Map(base.nodes.map((node) => [node.id, node]));
  return normalizeCanvasDocument({
    ...target,
    id: base.id,
    title: target.title || base.title,
    revision: base.revision,
    created_at: base.created_at,
    updated_at: base.updated_at,
    nodes: target.nodes.map((node) => {
      const previous = baseNodes.get(node.id);
      if (!previous) return node;
      const next = {
        ...node,
        ...(preservePositions
          ? {
            position: previous.position,
            ...(previous.parentId ? { parentId: previous.parentId } : {}),
          }
          : {}),
      };
      if (
        node.type === 'approval'
        && previous.type === 'approval'
        && approvalConfigurationHash(node) === approvalConfigurationHash(previous)
      ) {
        next.data = { ...node.data };
        for (const field of APPROVAL_RUNTIME_FIELDS) {
          if (previous.data?.[field] !== undefined) {
            next.data[field] = structuredClone(previous.data[field]);
          }
        }
      }
      return next;
    }),
  });
}

function seedSemanticMaps(base, binding, spec) {
  const nodeIds = new Set(base.nodes.map((node) => node.id));
  const edgeIds = new Set(base.edges.map((edge) => edge.id));
  const semantic = { ...(binding?.semantic_key_map || {}) };
  const relations = { ...(binding?.relation_key_map || {}) };
  for (const item of spec?.items || []) {
    if (!semantic[item.key] && nodeIds.has(item.key)) semantic[item.key] = item.key;
  }
  for (const relation of spec?.relations || []) {
    if (!relations[relation.key] && edgeIds.has(relation.key)) relations[relation.key] = relation.key;
  }
  return { semantic, relations };
}

function safeProposalResult(proposal, operationId, idempotent) {
  return {
    contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
    operation: {
      operation_id: operationId,
      status: 'proposal_created',
      idempotent,
    },
    proposal,
    canvas: {
      id: proposal.canvas_id,
      revision: proposal.base_revision,
    },
    warnings: proposal.diff?.warnings || [],
    links: {
      workbench_surface: 'canvas',
      canvas_id: proposal.canvas_id,
      proposal_id: proposal.proposal_id,
    },
  };
}

function requireWholeProposalGrant(grant) {
  if (grant.scope.kind !== 'whole') {
    throw new CanvasAgentError(
      'CANVAS_PERMISSION_DENIED',
      'A whole-Canvas grant is required for semantic desired-state proposals.',
      { status: 403 },
    );
  }
  return grant;
}

function scopedLayoutOptions(base, grant, value = {}) {
  if (grant.scope.kind === 'whole') return value;
  const allowed = new Set(canvasGrantNodeIds(base, grant.scope));
  if (!allowed.size) {
    throw new CanvasAgentError(
      'CANVAS_PERMISSION_DENIED',
      'This grant does not permit Canvas layout changes.',
      { status: 403 },
    );
  }
  const requested = Array.isArray(value.node_ids) && value.node_ids.length
    ? [...new Set(value.node_ids.map(String))]
    : [...allowed];
  if (requested.some((nodeId) => !allowed.has(nodeId))) {
    throw new CanvasAgentError(
      'CANVAS_PERMISSION_DENIED',
      'Layout proposal exceeds the access grant.',
      { status: 403 },
    );
  }
  return {
    ...value,
    node_ids: requested.sort(),
    locked_node_ids: (value.locked_node_ids || [])
      .map(String)
      .filter((nodeId) => allowed.has(nodeId)),
  };
}

function requireStoredProposalGrant(document, internal, grant) {
  if (internal.kind !== 'layout') return requireWholeProposalGrant(grant);
  if (grant.scope.kind === 'whole') return grant;
  const allowed = new Set(canvasGrantNodeIds(document, grant.scope));
  const affected = internal.layout_options?.node_ids;
  if (
    !Array.isArray(affected)
    || !affected.length
    || affected.some((nodeId) => !allowed.has(nodeId))
  ) {
    throw new CanvasAgentError(
      'CANVAS_PERMISSION_DENIED',
      'Layout proposal exceeds the access grant.',
      { status: 403 },
    );
  }
  return grant;
}

export class CanvasProposalService {
  constructor({
    bindings,
    canvasService,
    compiler,
    debugLog = null,
    grants,
    operationLedger,
    proposals,
  } = {}) {
    if (!bindings || !canvasService || !compiler || !grants || !operationLedger || !proposals) {
      throw new TypeError('CanvasProposalService dependencies are incomplete');
    }
    this.bindings = bindings;
    this.canvasService = canvasService;
    this.compiler = compiler;
    this.debugLog = debugLog;
    this.grants = grants;
    this.operationLedger = operationLedger;
    this.proposals = proposals;
  }

  compileAgainst(base, spec, caller, compatibilityMode = false, {
    sourceRefresh = false,
  } = {}) {
    const binding = this.bindings.get(base.id);
    const maps = seedSemanticMaps(base, binding, spec);
    const compiled = this.compiler.compile(spec, {
      bindingId: binding?.binding_id || base.id,
      canvasId: base.id,
      caller,
      compatibilityMode,
      existingSemanticKeyMap: maps.semantic,
      existingRelationKeyMap: maps.relations,
    });
    if (!sourceRefresh) {
      const target = preserveExistingState(
        base,
        compiled.document,
        compiled.spec.layout.preserve_existing_positions,
      );
      return { binding, compiled, sourceFingerprints: null, target };
    }
    const sourceFingerprints = sourceProjectionFingerprints(
      compiled.document,
      compiled.semantic_key_map,
      compiled.relation_key_map,
    );
    const merged = mergeSourceProjection(base, compiled.document, binding, {
      desiredSemanticKeyMap: compiled.semantic_key_map,
      desiredRelationKeyMap: compiled.relation_key_map,
      preservePositions: true,
    });
    compiled.warnings = [...compiled.warnings, ...merged.warnings].slice(0, 64);
    return { binding, compiled, sourceFingerprints, target: merged.document };
  }

  layoutAgainst(base, options = {}) {
    const strategy = ['layered', 'grid'].includes(options.strategy)
      ? options.strategy
      : 'layered';
    const direction = options.direction === 'top_to_bottom'
      ? 'top_to_bottom'
      : 'left_to_right';
    const layout = this.compiler.layouts.layout(`${strategy}/v1`, {
      nodes: base.nodes,
      edges: base.edges,
      groups: base.nodes.filter((node) => node.type === 'group'),
      direction,
      previousPositions: new Map(base.nodes.map((node) => [node.id, node.position])),
      lockedNodeIds: new Set(options.locked_node_ids || []),
      hints: {},
    });
    const selected = Array.isArray(options.node_ids) && options.node_ids.length
      ? new Set(options.node_ids.map(String))
      : null;
    const positions = new Map(
      layout.positions
        .filter((entry) => !selected || selected.has(entry.id))
        .map((entry) => [entry.id, entry.position]),
    );
    const target = normalizeCanvasDocument({
      ...base,
      nodes: base.nodes.map((node) => (
        positions.has(node.id)
          ? { ...node, position: positions.get(node.id) }
          : node
      )),
    });
    return {
      target,
      warnings: layout.warnings,
      options: {
        strategy,
        direction,
        ...(selected ? { node_ids: [...selected].sort() } : {}),
      },
    };
  }

  proposeUpdate(args, context, { sourceRefresh = false } = {}) {
    requireContract(args?.contract_version);
    const caller = requireAuthenticatedCanvasCaller(context?.caller);
    const operationId = requireOperationId(args?.operation_id);
    const canvasId = String(args?.canvas_id || '');
    const grant = this.grants.require({
      caller,
      canvas_id: canvasId,
      operation: 'propose',
      grant_id: args?.grant_id,
    });
    requireWholeProposalGrant(grant);
    const base = this.canvasService.get(canvasId).document;
    const expectedRevision = Number(args?.expected_revision);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== base.revision) {
      throw new CanvasAgentError(
        'CANVAS_REVISION_CONFLICT',
        'Canvas revision changed before proposal compilation.',
        {
          details: { current_revision: base.revision },
          status: 409,
        },
      );
    }
    const {
      binding,
      compiled,
      sourceFingerprints,
      target,
    } = this.compileAgainst(
      base,
      args?.spec,
      caller,
      args?.compatibility_mode === true,
      { sourceRefresh },
    );
    const diff = diffCanvasDocuments(base, target);
    diff.warnings = compiled.warnings;
    const requestHash = sha256Json({
      canvas_id: canvasId,
      base_revision: base.revision,
      proposal_kind: sourceRefresh ? 'source_refresh' : 'semantic',
      spec: compiled.spec,
    });
    const existing = this.operationLedger.check({
      operation_id: operationId,
      kind: 'propose',
      caller,
      request_hash: requestHash,
    });
    if (existing) {
      return safeProposalResult(this.proposals.get(existing.proposal_id), operationId, true);
    }
    const created = this.proposals.create({
      ...(sourceRefresh ? { kind: 'source_refresh' } : {}),
      canvas_id: canvasId,
      base_revision: base.revision,
      base_document_hash: sha256Json(base),
      created_by: {
        principal_type: caller.principal_type,
        principal_id: caller.principal_id,
      },
      operation_id: operationId,
      status: 'ready',
      summary: String(args?.summary || 'Agent-proposed Canvas revision').slice(0, 2000),
      spec_hash: compiled.spec_hash,
      compiled_change_hash: sha256Json(target),
      diff,
      risk: diff.risk,
      required_confirmation: diff.risk === 'high' ? 'owner_explicit' : 'owner',
      source_binding_id: binding?.binding_id || null,
      spec: compiled.spec,
      compiled_document: target,
      semantic_key_map: compiled.semantic_key_map,
      relation_key_map: compiled.relation_key_map,
      ...(sourceFingerprints || {}),
    });
    this.operationLedger.record({
      operation_id: operationId,
      kind: 'propose',
      caller,
      request_hash: requestHash,
      spec_hash: compiled.spec_hash,
      canvas_id: canvasId,
      proposal_id: created.proposal.proposal_id,
      revision: base.revision,
      node_count: target.nodes.length,
      edge_count: target.edges.length,
      risk: diff.risk,
    });
    this.canvasService.events.publish({
      type: 'canvas.agent.proposal.created',
      canvas_id: canvasId,
      proposal_id: created.proposal.proposal_id,
      base_revision: base.revision,
      principal_type: caller.principal_type,
      principal_id: caller.principal_id,
      risk: diff.risk,
      change_counts: diff.change_counts,
    });
    this.debugLog?.record?.('canvas.agent.proposal.created', {
      operation_id: operationId,
      canvas_id: canvasId,
      proposal_id: created.proposal.proposal_id,
      principal_type: caller.principal_type,
      principal_id: caller.principal_id,
      base_revision: base.revision,
      change_counts: diff.change_counts,
      risk: diff.risk,
      proposal_kind: sourceRefresh ? 'source_refresh' : 'semantic',
    }, { correlationId: context?.req?.hashiCorrelationId });
    return safeProposalResult(created.proposal, operationId, false);
  }

  proposeLayout(args, context) {
    requireContract(args?.contract_version);
    const caller = requireAuthenticatedCanvasCaller(context?.caller);
    const operationId = requireOperationId(args?.operation_id);
    const canvasId = String(args?.canvas_id || '');
    const grant = this.grants.require({
      caller,
      canvas_id: canvasId,
      operation: 'propose',
      grant_id: args?.grant_id,
    });
    const base = this.canvasService.get(canvasId).document;
    const expectedRevision = Number(args?.expected_revision);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== base.revision) {
      throw new CanvasAgentError(
        'CANVAS_REVISION_CONFLICT',
        'Canvas revision changed before layout proposal compilation.',
        {
          details: { current_revision: base.revision },
          status: 409,
        },
      );
    }
    const laidOut = this.layoutAgainst(
      base,
      scopedLayoutOptions(base, grant, args?.layout || {}),
    );
    const diff = diffCanvasDocuments(base, laidOut.target);
    diff.warnings = laidOut.warnings;
    const requestHash = sha256Json({
      canvas_id: canvasId,
      base_revision: base.revision,
      layout: laidOut.options,
    });
    const existing = this.operationLedger.check({
      operation_id: operationId,
      kind: 'layout',
      caller,
      request_hash: requestHash,
    });
    if (existing) {
      return safeProposalResult(this.proposals.get(existing.proposal_id), operationId, true);
    }
    const binding = this.bindings.get(canvasId);
    const created = this.proposals.create({
      kind: 'layout',
      canvas_id: canvasId,
      base_revision: base.revision,
      base_document_hash: sha256Json(base),
      created_by: {
        principal_type: caller.principal_type,
        principal_id: caller.principal_id,
      },
      operation_id: operationId,
      status: 'ready',
      summary: String(args?.summary || 'Agent-proposed Canvas layout').slice(0, 2000),
      spec_hash: requestHash,
      compiled_change_hash: sha256Json(laidOut.target),
      diff,
      risk: diff.risk,
      required_confirmation: 'owner',
      source_binding_id: binding?.binding_id || null,
      layout_options: laidOut.options,
      compiled_document: laidOut.target,
      semantic_key_map: binding?.semantic_key_map || {},
      relation_key_map: binding?.relation_key_map || {},
    });
    this.operationLedger.record({
      operation_id: operationId,
      kind: 'layout',
      caller,
      request_hash: requestHash,
      canvas_id: canvasId,
      proposal_id: created.proposal.proposal_id,
      revision: base.revision,
      node_count: laidOut.target.nodes.length,
      edge_count: laidOut.target.edges.length,
      risk: diff.risk,
    });
    this.canvasService.events.publish({
      type: 'canvas.agent.proposal.created',
      canvas_id: canvasId,
      proposal_id: created.proposal.proposal_id,
      base_revision: base.revision,
      principal_type: caller.principal_type,
      principal_id: caller.principal_id,
      risk: diff.risk,
      change_counts: diff.change_counts,
    });
    return safeProposalResult(created.proposal, operationId, false);
  }

  get(args, context) {
    const caller = requireAuthenticatedCanvasCaller(context?.caller);
    const internal = this.proposals.getInternal(String(args?.proposal_id || ''));
    const proposal = this.proposals.get(internal.proposal_id);
    const grant = this.grants.require({
      caller,
      canvas_id: proposal.canvas_id,
      operation: 'read',
      grant_id: args?.grant_id,
    });
    requireStoredProposalGrant(
      this.canvasService.get(proposal.canvas_id).document,
      internal,
      grant,
    );
    return {
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      proposal,
    };
  }

  discard(args, context, { localOwner = false } = {}) {
    requireContract(args?.contract_version);
    const caller = requireAuthenticatedCanvasCaller(context?.caller);
    const proposal = this.proposals.get(String(args?.proposal_id || ''));
    const ownerEquivalent = localOwner || caller.owner_equivalent === true;
    if (!ownerEquivalent) {
      const grant = this.grants.require({
        caller,
        canvas_id: proposal.canvas_id,
        operation: 'propose',
        grant_id: args?.grant_id,
      });
      requireStoredProposalGrant(
        this.canvasService.get(proposal.canvas_id).document,
        this.proposals.getInternal(proposal.proposal_id),
        grant,
      );
    }
    if (!ownerEquivalent && (
      proposal.created_by.principal_type !== caller.principal_type
      || proposal.created_by.principal_id !== caller.principal_id
    )) {
      throw new CanvasAgentError(
        'CANVAS_PERMISSION_DENIED',
        'Only the proposal creator or local owner may discard it.',
        { status: 403 },
      );
    }
    const discarded = this.proposals.update(proposal.proposal_id, {
      status: 'discarded',
      discarded_by: {
        principal_type: caller.principal_type,
        principal_id: caller.principal_id,
      },
    });
    this.canvasService.events.publish({
      type: 'canvas.agent.proposal.discarded',
      canvas_id: proposal.canvas_id,
      proposal_id: proposal.proposal_id,
      principal_type: caller.principal_type,
      principal_id: caller.principal_id,
    });
    return {
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      proposal: discarded,
    };
  }

  rebase(args, context, { localOwner = false } = {}) {
    requireContract(args?.contract_version);
    const caller = requireAuthenticatedCanvasCaller(context?.caller);
    const internal = this.proposals.getInternal(String(args?.proposal_id || ''));
    if (internal.schema === 'hashi_canvas_proposal_tombstone/v1') {
      throw new CanvasAgentError(
        'CANVAS_PROPOSAL_EXPIRED',
        'Canvas proposal content has expired; create a new proposal instead.',
        { status: 409 },
      );
    }
    const base = this.canvasService.get(internal.canvas_id).document;
    if (!(localOwner || caller.owner_equivalent === true)) {
      const grant = this.grants.require({
        caller,
        canvas_id: internal.canvas_id,
        operation: 'propose',
        grant_id: args?.grant_id,
      });
      requireStoredProposalGrant(base, internal, grant);
    }
    const binding = this.bindings.get(base.id);
    let target;
    let specHash;
    let semanticKeyMap;
    let relationKeyMap;
    let sourceFingerprints = null;
    let warnings;
    if (internal.kind === 'layout') {
      const laidOut = this.layoutAgainst(base, internal.layout_options);
      target = laidOut.target;
      specHash = internal.spec_hash;
      semanticKeyMap = internal.semantic_key_map || binding?.semantic_key_map || {};
      relationKeyMap = internal.relation_key_map || binding?.relation_key_map || {};
      warnings = laidOut.warnings;
    } else {
      const compiledResult = this.compileAgainst(
        base,
        internal.spec,
        caller,
        args?.compatibility_mode === true,
        { sourceRefresh: internal.kind === 'source_refresh' },
      );
      target = compiledResult.target;
      specHash = compiledResult.compiled.spec_hash;
      semanticKeyMap = compiledResult.compiled.semantic_key_map;
      relationKeyMap = compiledResult.compiled.relation_key_map;
      sourceFingerprints = compiledResult.sourceFingerprints;
      warnings = compiledResult.compiled.warnings;
    }
    const diff = diffCanvasDocuments(base, target);
    diff.warnings = warnings;
    const rebased = this.proposals.update(internal.proposal_id, {
      base_revision: base.revision,
      base_document_hash: sha256Json(base),
      status: 'ready',
      spec_hash: specHash,
      compiled_change_hash: sha256Json(target),
      compiled_document: target,
      semantic_key_map: semanticKeyMap,
      relation_key_map: relationKeyMap,
      ...(sourceFingerprints || {}),
      diff,
      risk: diff.risk,
      required_confirmation: diff.risk === 'high' ? 'owner_explicit' : 'owner',
      source_binding_id: binding?.binding_id || null,
    });
    this.canvasService.events.publish({
      type: 'canvas.agent.proposal.rebased',
      canvas_id: rebased.canvas_id,
      proposal_id: rebased.proposal_id,
      base_revision: rebased.base_revision,
      principal_type: caller.principal_type,
      principal_id: caller.principal_id,
      risk: rebased.risk,
      change_counts: rebased.diff.change_counts,
    });
    return {
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      proposal: rebased,
    };
  }

  /**
   * The owner's confirmation, in one place.
   *
   * apply uses it to decide whether the proposal may become a Canvas change;
   * the cross-machine entry calls it before it writes any grant, so a token
   * that is well formed but wrong is refused with the grant store untouched.
   * Both callers therefore agree on what "confirmed" means.
   */
  requireApplyConfirmation(args) {
    const internal = this.proposals.getInternal(String(args?.proposal_id || ''));
    const tokenHash = crypto.createHash('sha256')
      .update(String(args?.confirmation_token || ''), 'utf8')
      .digest('hex');
    if (tokenHash !== internal.confirmation_hash) {
      throw new CanvasAgentError(
        'CANVAS_CONFIRMATION_REQUIRED',
        'Explicit owner confirmation is required to apply this proposal.',
        { status: 403 },
      );
    }
    return internal;
  }

  apply(args, context, { localOwner = false, grantCandidate = null, persistGrant = null } = {}) {
    requireContract(args?.contract_version);
    const caller = requireAuthenticatedCanvasCaller(context?.caller);
    const internal = this.proposals.getInternal(String(args?.proposal_id || ''));
    const proposal = this.proposals.get(internal.proposal_id);
    const idempotencyKey = requireOperationId(args?.idempotency_key);
    // The Agent gateway authenticates an owner-equivalent remote Agent, so the
    // grant and confirmation gates below resolve to "already satisfied" for it
    // while every other caller keeps the original rules.
    const ownerEquivalent = localOwner || caller.owner_equivalent === true;
    // A grant the caller does not hold yet, offered by the entry that derived it
    // from the caller's credential. It is checked by exactly the same rules as a
    // stored one, but it is only written once this call's own submit validation
    // has passed and the Canvas has taken the change — so an expired or
    // conflicted proposal, a failed commit or any other refusal leaves the grant
    // store exactly as it found it.
    let pendingGrant = null;
    if (!ownerEquivalent) {
      // A named grant is the authority the caller chose to act under: it is
      // checked by id and nothing may stand in for it. Only when the call names
      // no grant may the credential-derived candidate be used in place of a
      // stored one — and even then it is written only after this apply
      // commits.
      let grant = args?.grant_id
        ? this.grants.require({
          caller,
          canvas_id: proposal.canvas_id,
          operation: 'apply',
          grant_id: args?.grant_id,
        })
        : this.grants.active({
          caller,
          canvas_id: proposal.canvas_id,
          operation: 'apply',
        });
      if (!grant) {
        if (grantCandidate) {
          grant = grantCandidate;
          pendingGrant = grantCandidate;
        } else {
          grant = this.grants.require({
            caller,
            canvas_id: proposal.canvas_id,
            operation: 'apply',
          });
        }
      }
      requireStoredProposalGrant(
        this.canvasService.get(proposal.canvas_id).document,
        internal,
        grant,
      );
    }
    if (proposal.status === 'applied') {
      if (internal.apply_idempotency_key !== idempotencyKey) {
        throw new CanvasAgentError(
          'CANVAS_IDEMPOTENCY_CONFLICT',
          'This proposal was already applied with a different idempotency key.',
          { status: 409 },
        );
      }
      return {
        contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
        operation: {
          operation_id: proposal.operation_id,
          status: 'completed',
          idempotent: true,
        },
        proposal,
        canvas: {
          id: proposal.canvas_id,
          revision: proposal.applied_revision,
        },
      };
    }
    if (proposal.status === 'expired') {
      throw new CanvasAgentError(
        'CANVAS_PROPOSAL_EXPIRED',
        'Canvas proposal has expired.',
        { status: 409 },
      );
    }
    if (proposal.status !== 'ready') {
      throw new CanvasAgentError(
        'CANVAS_PROPOSAL_CONFLICTED',
        `Canvas proposal is ${proposal.status}.`,
        { status: 409 },
      );
    }
    const ownerConfirmed = ownerEquivalent && (
      caller.owner_equivalent === true
      || (
        caller.principal_type === 'human'
        && caller.principal_id === 'local-owner'
        && args?.confirmed === true
      )
    );
    if (!ownerConfirmed) this.requireApplyConfirmation(args);
    const current = this.canvasService.get(proposal.canvas_id).document;
    const expectedRevision = Number(args?.expected_revision);
    if (
      !Number.isSafeInteger(expectedRevision)
      || expectedRevision !== proposal.base_revision
      || current.revision !== proposal.base_revision
      || sha256Json(current) !== proposal.base_document_hash
    ) {
      this.proposals.update(proposal.proposal_id, { status: 'conflicted' });
      throw new CanvasAgentError(
        'CANVAS_PROPOSAL_CONFLICTED',
        'Canvas changed after this proposal was prepared; rebase is required.',
        {
          details: { current_revision: current.revision },
          status: 409,
        },
      );
    }
    const requestHash = String(internal.compiled_change_hash).replace(/^sha256:/, '');
    const committed = this.canvasService.commitDocument(
      proposal.canvas_id,
      internal.compiled_document,
      {
        expected_revision: proposal.base_revision,
        request_id: `proposal-${idempotencyKey}`.slice(0, 160),
        request_hash: requestHash,
        operation_id: proposal.operation_id,
        proposal_id: proposal.proposal_id,
        principal_type: caller.principal_type,
        principal_id: caller.principal_id,
      },
    );
    // Point of no return: the submit validation passed and the Canvas carries
    // the change. Only now does the credential-derived grant become real; a
    // grant that already existed is never touched, revoked or replaced here.
    if (pendingGrant && typeof persistGrant === 'function') {
      try {
        persistGrant();
      } catch (error) {
        this.debugLog?.record?.('canvas.agent.proposal.grant_persist_failed', {
          canvas_id: proposal.canvas_id,
          proposal_id: proposal.proposal_id,
          principal_id: caller.principal_id,
          error_code: error?.code || 'canvas_grant_persist_failed',
        }, { severity: 'warning' });
      }
    }
    const applied = this.proposals.update(proposal.proposal_id, {
      status: 'applied',
      applied_at: new Date().toISOString(),
      applied_by: {
        principal_type: caller.principal_type,
        principal_id: caller.principal_id,
      },
      applied_revision: committed.document.revision,
      apply_idempotency_key: idempotencyKey,
    });
    const currentBinding = this.bindings.get(proposal.canvas_id) || {};
    this.bindings.set(proposal.canvas_id, {
      ...currentBinding,
      semantic_key_map: internal.semantic_key_map,
      relation_key_map: internal.relation_key_map,
      ...(internal.kind === 'source_refresh'
        ? {
          source_document_fingerprint: internal.source_document_fingerprint || null,
          source_node_fingerprints: internal.source_node_fingerprints || {},
          source_edge_fingerprints: internal.source_edge_fingerprints || {},
        }
        : {}),
      last_canvas_revision: committed.document.revision,
      sync_state: internal.source_binding_update
        ? 'snapshot'
        : (currentBinding.sync_state || 'detached'),
      ...(internal.source_binding_update?.source
        ? { source: internal.source_binding_update.source }
        : {}),
      ...(internal.source_binding_update?.adapter
        ? { adapter: internal.source_binding_update.adapter }
        : {}),
      ...(internal.source_binding_update?.checked_at
        ? { checked_at: internal.source_binding_update.checked_at }
        : {}),
    });
    this.debugLog?.record?.('canvas.agent.proposal.applied', {
      canvas_id: proposal.canvas_id,
      proposal_id: proposal.proposal_id,
      principal_type: caller.principal_type,
      principal_id: caller.principal_id,
      base_revision: proposal.base_revision,
      result_revision: committed.document.revision,
      change_counts: proposal.diff.change_counts,
      risk: proposal.risk,
      idempotent: committed.idempotent,
    }, { correlationId: context?.req?.hashiCorrelationId });
    return {
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      operation: {
        operation_id: proposal.operation_id,
        status: 'completed',
        idempotent: committed.idempotent,
      },
      proposal: applied,
      canvas: {
        id: committed.document.id,
        revision: committed.document.revision,
      },
    };
  }
}
