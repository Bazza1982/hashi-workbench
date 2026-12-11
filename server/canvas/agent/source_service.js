import { minatoCallerHasScope } from '../../minato_caller.js';
import { matchesNamespacedContract } from '../../../shared/namespaced_contract.js';
import { sha256Json } from './canonical_json.js';
import {
  CanvasAgentError,
  requireAuthenticatedCanvasCaller,
} from './errors.js';
import {
  canvasBindingSummary,
  canvasSourceSummary,
} from './binding_store.js';
import { CANVAS_AGENT_OPERATION_CONTRACT } from './operation_service.js';
import { sourceProjectionFingerprints } from './source_overlay.js';

function requireContract(value) {
  if (!matchesNamespacedContract(value, CANVAS_AGENT_OPERATION_CONTRACT)) {
    throw new CanvasAgentError(
      'CANVAS_SPEC_UNSUPPORTED',
      'Canvas Agent operation contract is unsupported.',
    );
  }
}

function requireScope(caller, scope) {
  if (!minatoCallerHasScope(caller, scope)) {
    throw new CanvasAgentError(
      'CANVAS_PERMISSION_DENIED',
      `Canvas scope '${scope}' is required.`,
      { status: 403 },
    );
  }
}

function sameSource(left, right) {
  return left
    && right
    && left.system === right.system
    && left.kind === right.kind
    && left.id === right.id;
}

function safeProjectionResult(projected) {
  return {
    source: canvasSourceSummary(projected.source),
    adapter: projected.adapter
      ? {
        id: projected.adapter.id,
        version: projected.adapter.version,
      }
      : null,
    diagnostics: (projected.diagnostics || []).map((diagnostic) => ({
      code: diagnostic.code,
      count: diagnostic.count,
    })),
  };
}

function safeCompilerWarnings(value) {
  return (Array.isArray(value) ? value : []).slice(0, 64).map((warning) => ({
    code: String(warning?.code || 'CANVAS_PREVIEW_WARNING').slice(0, 120),
    ...(warning?.message_key
      ? { message_key: String(warning.message_key).slice(0, 160) }
      : {}),
    ...(warning?.item_key ? { item_key: String(warning.item_key).slice(0, 160) } : {}),
  }));
}

function requireWholeSourceGrant(grant) {
  if (grant?.scope?.kind !== 'whole') {
    throw new CanvasAgentError(
      'CANVAS_PERMISSION_DENIED',
      'A whole-Canvas grant is required for source operations.',
      { status: 403 },
    );
  }
  return grant;
}

export class CanvasSourceProjectionService {
  constructor({
    bindings,
    canvasService,
    compiler,
    debugLog = null,
    grants,
    operationLedger,
    operationService,
    proposalService,
    sources,
  } = {}) {
    if (
      !bindings
      || !canvasService
      || !compiler
      || !grants
      || !operationLedger
      || !operationService
      || !proposalService
      || !sources
    ) {
      throw new TypeError('CanvasSourceProjectionService dependencies are incomplete');
    }
    this.bindings = bindings;
    this.canvasService = canvasService;
    this.compiler = compiler;
    this.debugLog = debugLog;
    this.grants = grants;
    this.operationLedger = operationLedger;
    this.operationService = operationService;
    this.proposalService = proposalService;
    this.sources = sources;
  }

  async preview(args, context) {
    requireContract(args?.contract_version);
    const caller = requireAuthenticatedCanvasCaller(context?.caller);
    requireScope(caller, 'canvas.source.read');
    const started = process.hrtime.bigint();
    try {
      const projected = await this.sources.project(args?.source, caller, {
        localeHint: args?.locale_hint,
        project: args?.project || caller.project,
      });
      const fingerprint = sha256Json({
        source: projected.source,
        adapter: projected.adapter,
      }).replace(/^sha256:/, '').slice(0, 24);
      const previewId = `preview-${fingerprint}`;
      const compiled = this.compiler.compile(projected.spec, {
        bindingId: previewId,
        canvasId: previewId,
        caller,
        compatibilityMode: args?.compatibility_mode === true,
      });
      const warnings = safeCompilerWarnings(compiled.warnings);
      this.debugLog?.record?.('canvas.agent.source_preview.completed', {
        principal_type: caller.principal_type,
        principal_id: caller.principal_id,
        source_adapter: projected.adapter.id,
        source_kind: projected.source.kind,
        node_count: compiled.document.nodes.length,
        edge_count: compiled.document.edges.length,
        diagnostic_count: projected.diagnostics.length,
        warning_count: warnings.length,
        duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
      }, { correlationId: context?.req?.hashiCorrelationId });
      return {
        contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
        projection: safeProjectionResult(projected),
        preview: {
          ephemeral: true,
          canvas: {
            id: compiled.document.id,
            title: compiled.document.title,
            revision: compiled.document.revision,
            node_count: compiled.document.nodes.length,
            edge_count: compiled.document.edges.length,
          },
          document: compiled.document,
          semantic_spec: {
            ...compiled.spec,
            source: canvasSourceSummary(projected.source),
          },
          layout: compiled.layout,
          warnings,
        },
      };
    } catch (error) {
      this.debugLog?.record?.('canvas.agent.source_preview.failed', {
        principal_type: caller.principal_type,
        principal_id: caller.principal_id,
        source_kind: String(args?.source?.kind || 'unknown').slice(0, 40),
        error_code: String(error?.code || 'CANVAS_SOURCE_UNAVAILABLE').slice(0, 120),
        exception_type: String(error?.constructor?.name || 'Error').slice(0, 80),
        duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
      }, { severity: 'warning', correlationId: context?.req?.hashiCorrelationId });
      throw error;
    }
  }

  async render(args, context) {
    requireContract(args?.contract_version);
    const caller = requireAuthenticatedCanvasCaller(context?.caller);
    requireScope(caller, 'canvas.source.read');
    const mode = String(args?.mode || 'create');
    if (!['create', 'refresh'].includes(mode)) {
      throw new CanvasAgentError('CANVAS_SPEC_INVALID', 'Canvas source mode is unsupported.');
    }
    let canvasId = '';
    let refreshGrant = null;
    if (mode === 'create') {
      requireScope(caller, 'canvas.create');
    } else {
      requireScope(caller, 'canvas.source.refresh');
      requireScope(caller, 'canvas.propose');
      canvasId = String(args?.canvas_id || '');
      refreshGrant = requireWholeSourceGrant(this.grants.require({
        caller,
        canvas_id: canvasId,
        operation: 'source',
        grant_id: args?.grant_id,
      }));
    }
    const started = process.hrtime.bigint();
    const projected = await this.sources.project(args?.source, caller, {
      localeHint: args?.locale_hint,
      project: args?.project || caller.project,
    });
    this.debugLog?.record?.('canvas.agent.operation.started', {
      operation_id: String(args?.operation_id || '').slice(0, 160),
      operation_kind: `source_${mode}`,
      principal_type: caller.principal_type,
      principal_id: caller.principal_id,
      source_adapter: projected.adapter.id,
      source_kind: projected.source.kind,
    }, { correlationId: context?.req?.hashiCorrelationId });

    if (mode === 'create') {
      const result = this.operationService.createFromSpec({
        contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
        operation_id: args?.operation_id,
        project: args?.project || caller.project,
        locale_hint: args?.locale_hint,
        compatibility_mode: args?.compatibility_mode === true,
        spec: projected.spec,
      }, context);
      const current = this.bindings.get(result.canvas.id);
      const createdDocument = this.canvasService.get(result.canvas.id).document;
      const preserveExistingBinding = result.operation.idempotent
        && current?.adapter?.id === projected.adapter.id;
      const sourceFingerprints = preserveExistingBinding
        ? {
          source_document_fingerprint: current.source_document_fingerprint || null,
          source_node_fingerprints: current.source_node_fingerprints || {},
          source_edge_fingerprints: current.source_edge_fingerprints || {},
        }
        : sourceProjectionFingerprints(
          createdDocument,
          current?.semantic_key_map,
          current?.relation_key_map,
        );
      this.bindings.set(result.canvas.id, {
        ...current,
        source: preserveExistingBinding ? current.source : projected.source,
        adapter: preserveExistingBinding ? current.adapter : projected.adapter,
        ...sourceFingerprints,
        sync_state: preserveExistingBinding
          ? (current?.sync_state || 'snapshot')
          : 'snapshot',
        checked_at: new Date().toISOString(),
      });
      this.canvasService.events.publish({
        type: 'canvas.agent.projection.created',
        canvas_id: result.canvas.id,
        revision: result.canvas.revision,
        principal_type: caller.principal_type,
        principal_id: caller.principal_id,
        source_adapter: projected.adapter.id,
        source_kind: projected.source.kind,
      });
      this.debugLog?.record?.('canvas.agent.projection.created', {
        operation_id: String(args?.operation_id || '').slice(0, 160),
        canvas_id: result.canvas.id,
        principal_type: caller.principal_type,
        principal_id: caller.principal_id,
        source_adapter: projected.adapter.id,
        source_kind: projected.source.kind,
        result_revision: result.canvas.revision,
        node_count: result.canvas.node_count,
        edge_count: result.canvas.edge_count,
        duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
      }, { correlationId: context?.req?.hashiCorrelationId });
      return {
        ...result,
        projection: safeProjectionResult(projected),
      };
    }

    const binding = this.bindings.get(canvasId);
    if (!binding || binding.sync_state === 'detached' || !sameSource(binding.source, projected.source)) {
      throw new CanvasAgentError(
        'CANVAS_REFERENCE_UNRESOLVED',
        'The Canvas is not linked to this source.',
        { status: 404 },
      );
    }
    const current = this.canvasService.get(canvasId).document;
    if (
      binding.source?.revision === projected.source.revision
      && binding.source?.content_hash === projected.source.content_hash
    ) {
      const requestHash = sha256Json({
        canvas_id: canvasId,
        source: projected.source,
        mode: 'refresh',
      });
      const existing = this.operationLedger.check({
        operation_id: args?.operation_id,
        kind: 'source_refresh',
        caller,
        request_hash: requestHash,
      });
      const receipt = existing || this.operationLedger.record({
        operation_id: args?.operation_id,
        kind: 'source_refresh',
        caller,
        request_hash: requestHash,
        canvas_id: canvasId,
        revision: current.revision,
        status: 'no_change',
      });
      this.bindings.set(canvasId, {
        ...binding,
        checked_at: new Date().toISOString(),
        sync_state: 'snapshot',
      });
      return {
        contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
        operation: {
          operation_id: args?.operation_id,
          status: 'no_change',
          idempotent: Boolean(existing),
        },
        canvas: {
          id: canvasId,
          revision: current.revision,
        },
        projection: safeProjectionResult(projected),
        receipt_id: receipt.receipt_id || null,
      };
    }
    const result = this.proposalService.proposeUpdate({
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      operation_id: args?.operation_id,
      canvas_id: canvasId,
      grant_id: refreshGrant.grant_id,
      expected_revision: args?.expected_revision,
      compatibility_mode: args?.compatibility_mode === true,
      summary: args?.summary || `Refresh ${projected.source.system} source snapshot`,
      spec: projected.spec,
    }, context, { sourceRefresh: true });
    this.proposalService.proposals.update(result.proposal.proposal_id, (record) => ({
      ...record,
      source_binding_update: {
        source: projected.source,
        adapter: projected.adapter,
        checked_at: new Date().toISOString(),
      },
    }));
    this.bindings.set(canvasId, {
      ...binding,
      checked_at: new Date().toISOString(),
      sync_state: 'proposal',
    });
    return {
      ...result,
      projection: safeProjectionResult(projected),
    };
  }

  async check(args, context, { localOwner = false } = {}) {
    const caller = requireAuthenticatedCanvasCaller(context?.caller);
    if (!localOwner) requireScope(caller, 'canvas.source.read');
    const canvasId = String(args?.canvas_id || '');
    if (!localOwner) {
      requireWholeSourceGrant(this.grants.require({
        caller,
        canvas_id: canvasId,
        operation: 'source',
        grant_id: args?.grant_id,
      }));
    }
    const binding = this.bindings.get(canvasId);
    if (!binding?.source || binding.sync_state === 'detached') {
      return {
        contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
        canvas_id: canvasId,
        sync_state: 'detached',
        binding: canvasBindingSummary(binding),
      };
    }
    try {
      const projected = await this.sources.project(
        {
          system: binding.source.system,
          kind: binding.source.kind,
          id: binding.source.id,
        },
        caller,
      );
      const stale = binding.source.revision !== projected.source.revision
        || binding.source.content_hash !== projected.source.content_hash;
      const next = this.bindings.set(canvasId, {
        ...binding,
        checked_at: new Date().toISOString(),
        sync_state: stale ? 'stale' : 'snapshot',
      });
      if (stale) {
        this.canvasService.events.publish({
          type: 'canvas.agent.projection.stale',
          canvas_id: canvasId,
          principal_type: caller.principal_type,
          principal_id: caller.principal_id,
          source_adapter: projected.adapter.id,
          source_kind: projected.source.kind,
        });
      }
      return {
        contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
        canvas_id: canvasId,
        sync_state: next.sync_state,
        binding: canvasBindingSummary(next),
        current_source: canvasSourceSummary(projected.source),
      };
    } catch (error) {
      this.bindings.set(canvasId, {
        ...binding,
        checked_at: new Date().toISOString(),
        sync_state: 'source_unavailable',
      });
      if (error instanceof CanvasAgentError) throw error;
      throw new CanvasAgentError(
        'CANVAS_SOURCE_UNAVAILABLE',
        'The Canvas source could not be verified.',
        { status: 503 },
      );
    }
  }

  detach(args, context, { localOwner = false } = {}) {
    requireContract(args?.contract_version);
    const caller = requireAuthenticatedCanvasCaller(context?.caller);
    if (!localOwner) requireScope(caller, 'canvas.source.refresh');
    const canvasId = String(args?.canvas_id || '');
    if (!localOwner) {
      requireWholeSourceGrant(this.grants.require({
        caller,
        canvas_id: canvasId,
        operation: 'source',
        grant_id: args?.grant_id,
      }));
    }
    const detached = this.bindings.detach(canvasId);
    if (!detached) {
      throw new CanvasAgentError(
        'CANVAS_REFERENCE_UNRESOLVED',
        'Canvas source binding was not found.',
        { status: 404 },
      );
    }
    this.canvasService.events.publish({
      type: 'canvas.agent.projection.detached',
      canvas_id: canvasId,
      principal_type: caller.principal_type,
      principal_id: caller.principal_id,
    });
    return {
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      canvas_id: canvasId,
      binding: canvasBindingSummary(detached),
    };
  }
}
