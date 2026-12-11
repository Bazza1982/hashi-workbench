import {
  serializeIntentBrief,
} from '../../canvas_store.js';
import {
  CanvasAgentError,
  requireAuthenticatedCanvasCaller,
} from './errors.js';
import { canvasBindingSummary } from './binding_store.js';
import { sha256Json } from './canonical_json.js';

export const CANVAS_AGENT_OPERATION_CONTRACT = 'HASHI_CANVAS_AGENT_OPERATIONS_V1';

export function canvasGrantNodeIds(document, scope) {
  if (scope.kind === 'whole') return document.nodes.map((node) => node.id);
  if (scope.kind === 'selection') return scope.node_ids;
  if (scope.kind === 'summary') return [];
  const roots = new Set(scope.root_node_ids || []);
  const selected = new Set(roots);
  let frontier = [...roots];
  for (let depth = 0; depth < scope.depth && frontier.length; depth += 1) {
    const next = [];
    for (const edge of document.edges) {
      if (frontier.includes(edge.source) && !selected.has(edge.target)) {
        selected.add(edge.target);
        next.push(edge.target);
      }
      if (frontier.includes(edge.target) && !selected.has(edge.source)) {
        selected.add(edge.source);
        next.push(edge.source);
      }
    }
    frontier = next;
  }
  return [...selected];
}

function structureView(document, scope, binding = null) {
  const ids = new Set(canvasGrantNodeIds(document, scope));
  const semanticByNodeId = new Map(
    Object.entries(binding?.semantic_key_map || {}).map(([key, nodeId]) => [nodeId, key]),
  );
  const semanticByEdgeId = new Map(
    Object.entries(binding?.relation_key_map || {}).map(([key, edgeId]) => [edgeId, key]),
  );
  const nodes = document.nodes
    .filter((node) => ids.has(node.id))
    .map((node) => ({
      key: semanticByNodeId.get(node.id) || node.id,
      type: node.type,
      title: node.data?.title || node.type,
      ...(node.parentId && ids.has(node.parentId)
        ? { parent_key: semanticByNodeId.get(node.parentId) || node.parentId }
        : {}),
      ...(node.type === 'agent' && node.data?.agent_id
        ? { ref: { type: 'agent', id: node.data.agent_id } }
        : {}),
      ...(node.type === 'artefact' && node.data?.artefact_id
        ? { ref: { type: 'artefact', id: node.data.artefact_id } }
        : {}),
      ...(node.type === 'group' && node.data?.bluebox
        ? {
          bluebox: {
            reference: node.data.bluebox.reference,
            identity: node.data.bluebox.id,
            version: node.data.bluebox.version,
            name: node.data.bluebox.name,
            purpose: node.data.bluebox.purpose,
            input_hint: node.data.bluebox.input_hint,
            output_hint: node.data.bluebox.output_hint,
            modified: Boolean(node.data.bluebox.modified),
            meaning: 'Reusable versioned Canvas intent; the Group envelope does not itself execute a Nagare or workflow.',
          },
        }
        : {}),
    }));
  return {
    nodes,
    relations: document.edges
      .filter((edge) => ids.has(edge.source) && ids.has(edge.target))
      .map((edge) => ({
        key: semanticByEdgeId.get(edge.id) || edge.id,
        from: semanticByNodeId.get(edge.source) || edge.source,
        to: semanticByNodeId.get(edge.target) || edge.target,
        relation: edge.relation,
      })),
  };
}

function canvasSummary(document) {
  return {
    id: document.id,
    title: document.title,
    revision: document.revision,
    updated_at: document.updated_at,
    node_count: document.nodes.length,
    edge_count: document.edges.length,
  };
}

export class CanvasAgentOperationService {
  constructor({
    canvasService,
    grants,
    proposals = null,
    bindings = null,
    blueboxService = null,
    compiler = null,
    debugLog = null,
    operationLedger = null,
  } = {}) {
    if (!canvasService || !grants) {
      throw new TypeError('CanvasAgentOperationService requires canvasService and grants');
    }
    this.canvasService = canvasService;
    this.grants = grants;
    this.proposals = proposals;
    this.bindings = bindings;
    this.blueboxService = blueboxService;
    this.compiler = compiler;
    this.debugLog = debugLog;
    this.operationLedger = operationLedger;
  }

  list(context) {
    const caller = requireAuthenticatedCanvasCaller(context?.caller);
    const allowed = new Map(
      this.grants.listForCaller(caller, { operation: 'discover' })
        .map((grant) => [grant.canvas_id, grant]),
    );
    const canvases = this.canvasService.list()
      .filter((canvas) => allowed.has(canvas.id))
      .map((canvas) => ({
        ...canvas,
        access: allowed.get(canvas.id).scope.kind,
      }));
    return {
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      canvases,
    };
  }

  read(args, context) {
    const caller = requireAuthenticatedCanvasCaller(context?.caller);
    const canvasId = String(args?.canvas_id || '');
    const grant = this.grants.require({
      caller,
      canvas_id: canvasId,
      operation: 'read',
      grant_id: args?.grant_id,
    });
    const storedDocument = this.canvasService.get(canvasId).document;
    const document = this.blueboxService?.decorateDocument?.(storedDocument) || storedDocument;
    const view = String(args?.view || 'structure');
    const result = {
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      canvas: canvasSummary(document),
      grant_scope: grant.scope.kind,
    };
    if (view === 'summary') return result;
    if (view === 'structure') {
      if (grant.scope.kind === 'summary') {
        throw new CanvasAgentError(
          'CANVAS_PERMISSION_DENIED',
          'This grant permits summary metadata only.',
          { status: 403 },
        );
      }
      return {
        ...result,
        structure: structureView(document, grant.scope, this.bindings?.get?.(canvasId)),
      };
    }
    if (view === 'brief') {
      if (grant.scope.kind === 'summary') {
        throw new CanvasAgentError(
          'CANVAS_PERMISSION_DENIED',
          'This grant does not permit Canvas body content.',
          { status: 403 },
        );
      }
      const nodeIds = canvasGrantNodeIds(document, grant.scope);
      return {
        ...result,
        brief: serializeIntentBrief(
          document,
          nodeIds.map((nodeId) => ({ node_id: nodeId, mode: 'full' })),
          { scope: grant.scope.kind === 'whole' ? 'whole' : 'selection' },
        ),
      };
    }
    if (view === 'document') {
      if (grant.scope.kind !== 'whole') {
        throw new CanvasAgentError(
          'CANVAS_PERMISSION_DENIED',
          'A whole-Canvas grant is required for the document view.',
          { status: 403 },
        );
      }
      return { ...result, document };
    }
    throw new CanvasAgentError('CANVAS_SPEC_INVALID', 'Canvas read view is unsupported.');
  }

  status(args, context) {
    const caller = requireAuthenticatedCanvasCaller(context?.caller);
    const canvasId = String(args?.canvas_id || '');
    const grant = this.grants.require({
      caller,
      canvas_id: canvasId,
      operation: 'read',
      grant_id: args?.grant_id,
    });
    const document = this.canvasService.get(canvasId).document;
    const wholeAccess = grant.scope.kind === 'whole';
    const visibleNodeIds = new Set(canvasGrantNodeIds(document, grant.scope));
    const approvalNodes = wholeAccess || visibleNodeIds.size
      ? document.nodes.filter(
        (node) => node.type === 'approval' && visibleNodeIds.has(node.id),
      )
      : [];
    return {
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      canvas: canvasSummary(document),
      access: grant.scope.kind,
      binding: wholeAccess
        ? canvasBindingSummary(this.bindings?.get?.(canvasId))
        : null,
      proposal_count: wholeAccess
        ? this.proposals?.listForCanvas?.(canvasId)?.length || 0
        : 0,
      approval: {
        gate_count: approvalNodes.length,
        pending_count: approvalNodes.filter(
          (node) => ['awaiting_approval', 'pending'].includes(node.data?.approval_status),
        ).length,
      },
    };
  }

  createFromSpec(args, context) {
    const started = process.hrtime.bigint();
    const caller = requireAuthenticatedCanvasCaller(context?.caller);
    const contractVersion = String(args?.contract_version || '');
    if (contractVersion !== CANVAS_AGENT_OPERATION_CONTRACT) {
      throw new CanvasAgentError(
        'CANVAS_SPEC_UNSUPPORTED',
        'Canvas Agent operation contract is unsupported.',
      );
    }
    const operationId = String(args?.operation_id || '');
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(operationId)) {
      throw new CanvasAgentError('CANVAS_SPEC_INVALID', 'operation_id is invalid.');
    }
    if (!this.compiler || !this.operationLedger) {
      throw new CanvasAgentError(
        'CANVAS_STORAGE_RECOVERY_REQUIRED',
        'Canvas Agent create service is unavailable.',
      );
    }
    const canvasId = `canvas-agent-${sha256Json({
      operation_id: operationId,
      principal_id: caller.principal_id,
      principal_type: caller.principal_type,
    }).slice(-32)}`;
    this.debugLog?.record?.('canvas.agent.operation.started', {
      operation_id: operationId,
      canvas_id: canvasId,
      principal_type: caller.principal_type,
      principal_id: caller.principal_id,
      project_slug: String(args?.project || caller.project || '').slice(0, 160),
      operation_kind: 'create',
    }, { correlationId: context?.req?.hashiCorrelationId });
    try {
      let compiled;
      try {
        compiled = this.compiler.compile(args?.spec, {
          bindingId: canvasId,
          canvasId,
          compatibilityMode: args?.compatibility_mode === true,
          caller,
        });
      } catch (error) {
        if (error instanceof CanvasAgentError) throw error;
        throw new CanvasAgentError(
          error?.code || 'CANVAS_SPEC_INVALID',
          String(error?.message || 'Canvas Agent spec is invalid.'),
          {
            details: error?.field ? { field: error.field } : {},
          },
        );
      }
      const requestHash = sha256Json({
        contract_version: contractVersion,
        project: String(args?.project || caller.project || ''),
        spec: compiled.spec,
      });
      const existing = this.operationLedger.check({
        operation_id: operationId,
        kind: 'create',
        caller,
        request_hash: requestHash,
      });
      if (existing) {
        return {
          contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
          operation: {
            operation_id: operationId,
            status: existing.status,
            idempotent: true,
          },
          canvas: {
            id: existing.canvas_id,
            revision: existing.revision,
            node_count: existing.node_count,
            edge_count: existing.edge_count,
          },
          warnings: compiled.warnings,
          creator_grant_id: existing.grant_id || null,
          links: {
            workbench_surface: 'canvas',
            canvas_id: existing.canvas_id,
          },
        };
      }
      if (this.canvasService.list().some((canvas) => canvas.id === canvasId)) {
        throw new CanvasAgentError(
          'CANVAS_STORAGE_RECOVERY_REQUIRED',
          'A previous create may have completed; reconcile it before retrying.',
          {
            details: { canvas_id: canvasId },
            status: 409,
          },
        );
      }
      const document = this.canvasService.createFromDocument(compiled.document, {
        id: canvasId,
        operation_id: operationId,
        principal_id: caller.principal_id,
        principal_type: caller.principal_type,
      });
      const grant = this.grants.ensure({
        principal_type: caller.principal_type,
        principal_id: caller.principal_id,
        canvas_id: canvasId,
        scope: { kind: 'whole' },
        operations: ['approval', 'discover', 'handoff', 'propose', 'read', 'source'],
        issued_by: caller.principal_id,
      });
      this.bindings?.set?.(canvasId, {
        binding_id: `binding-${canvasId}`,
        project_ref: String(args?.project || caller.project || ''),
        source: compiled.spec.source || {
          system: 'generic',
          kind: 'spec',
          id: operationId,
          revision: compiled.spec_hash,
          content_hash: compiled.spec_hash,
        },
        adapter: { id: 'generic/v1', version: '1.0.0' },
        semantic_key_map: compiled.semantic_key_map,
        relation_key_map: compiled.relation_key_map,
        last_canvas_revision: document.revision,
        sync_state: compiled.spec.source ? 'snapshot' : 'detached',
        created_by: caller.principal_id,
      });
      const receipt = this.operationLedger.record({
        operation_id: operationId,
        kind: 'create',
        caller,
        request_hash: requestHash,
        spec_hash: compiled.spec_hash,
        canvas_id: canvasId,
        grant_id: grant.grant_id,
        revision: document.revision,
        node_count: document.nodes.length,
        edge_count: document.edges.length,
      });
      this.debugLog?.record?.('canvas.agent.operation.completed', {
        operation_id: operationId,
        canvas_id: canvasId,
        principal_type: caller.principal_type,
        principal_id: caller.principal_id,
        result_revision: document.revision,
        node_count: document.nodes.length,
        edge_count: document.edges.length,
        warning_count: compiled.warnings.length,
        duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
        idempotent: false,
      }, { correlationId: context?.req?.hashiCorrelationId });
      return {
        contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
        operation: {
          operation_id: operationId,
          status: receipt.status,
          idempotent: false,
        },
        canvas: {
          id: canvasId,
          revision: document.revision,
          node_count: document.nodes.length,
          edge_count: document.edges.length,
        },
        warnings: compiled.warnings,
        creator_grant_id: grant.grant_id,
        links: {
          workbench_surface: 'canvas',
          canvas_id: canvasId,
        },
      };
    } catch (error) {
      this.debugLog?.record?.('canvas.agent.operation.failed', {
        operation_id: operationId,
        canvas_id: canvasId,
        principal_type: caller.principal_type,
        principal_id: caller.principal_id,
        operation_kind: 'create',
        error_code: error?.code || 'CANVAS_INTERNAL_ERROR',
        duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
      }, {
        correlationId: context?.req?.hashiCorrelationId,
        severity: 'warning',
      });
      throw error;
    }
  }
}
