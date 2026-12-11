import crypto from 'node:crypto';

import { minatoCallerHasScope } from '../../minato_caller.js';
import { matchesNamespacedContract } from '../../../shared/namespaced_contract.js';
import {
  CANVAS_LIMITS,
  resolveDeliveryItems,
  serializeIntentBrief,
} from '../../canvas_store.js';
import {
  buildConvertPackage,
  formatConvertClipboardText,
  serializeConvertPackage,
} from '../../canvas_convert.js';
import {
  CanvasAgentError,
  requireAuthenticatedCanvasCaller,
} from './errors.js';
import {
  CANVAS_AGENT_OPERATION_CONTRACT,
  canvasGrantNodeIds,
} from './operation_service.js';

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

function operationId(value, field = 'operation_id') {
  const output = String(value || '');
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(output)) {
    throw new CanvasAgentError('CANVAS_SPEC_INVALID', `${field} is invalid.`);
  }
  return output;
}

function scopedSelection(document, grant, args) {
  const allowedIds = new Set(canvasGrantNodeIds(document, grant.scope));
  const requestedScope = args?.scope === 'whole' ? 'whole' : 'selection';
  if (requestedScope === 'whole' && grant.scope.kind !== 'whole') {
    throw new CanvasAgentError(
      'CANVAS_PERMISSION_DENIED',
      'A whole-Canvas grant is required for whole handoff.',
      { status: 403 },
    );
  }
  const requestedIds = requestedScope === 'whole'
    ? document.nodes.map((node) => node.id)
    : [...new Set((args?.node_ids || []).map(String))];
  const nodeIds = requestedIds.length ? requestedIds : [...allowedIds];
  if (nodeIds.some((nodeId) => !allowedIds.has(nodeId))) {
    throw new CanvasAgentError(
      'CANVAS_PERMISSION_DENIED',
      'Handoff selection exceeds the access grant.',
      { status: 403 },
    );
  }
  const resolved = resolveDeliveryItems(document, {
    scope: requestedScope,
    node_ids: nodeIds,
    items: nodeIds.map((nodeId) => ({ node_id: nodeId, mode: 'full' })),
  });
  return {
    scope: requestedScope,
    nodeIds: resolved.items.map((item) => item.node_id),
    items: resolved.items,
  };
}

function deliveryError(error) {
  if (error?.code === 'canvas_approval_required') {
    return new CanvasAgentError(
      'CANVAS_APPROVAL_REQUIRED',
      'Selected Canvas work depends on unresolved approval gates.',
      { details: error.details, status: 409 },
    );
  }
  if (error?.code === 'canvas_revision_conflict') {
    return new CanvasAgentError(
      'CANVAS_REVISION_CONFLICT',
      'Canvas revision changed before handoff.',
      { details: error.details, status: 409 },
    );
  }
  if (error?.code === 'canvas_idempotency_conflict') {
    return new CanvasAgentError(
      'CANVAS_IDEMPOTENCY_CONFLICT',
      'Delivery operation ID was reused with different content.',
      { status: 409 },
    );
  }
  return error;
}

export class CanvasHandoffService {
  constructor({
    canvasService,
    debugLog = null,
    deliveryTimeoutMs = 60_000,
    getAgentMap,
    grants,
    resolveDocument = (document) => document,
    sendAgentMessage,
  } = {}) {
    if (
      !canvasService
      || !grants
      || typeof getAgentMap !== 'function'
      || typeof sendAgentMessage !== 'function'
    ) {
      throw new TypeError('CanvasHandoffService dependencies are incomplete');
    }
    this.canvasService = canvasService;
    this.debugLog = debugLog;
    this.deliveryTimeoutMs = Math.max(10, Math.min(Number(deliveryTimeoutMs) || 60_000, 300_000));
    this.getAgentMap = getAgentMap;
    this.grants = grants;
    this.resolveDocument = resolveDocument;
    this.sendAgentMessage = sendAgentMessage;
  }

  context(args, context, permission) {
    requireContract(args?.contract_version);
    const caller = requireAuthenticatedCanvasCaller(context?.caller);
    requireScope(caller, permission);
    const canvasId = String(args?.canvas_id || '');
    const grant = this.grants.require({
      caller,
      canvas_id: canvasId,
      operation: 'handoff',
      grant_id: args?.grant_id,
    });
    const rawDocument = this.canvasService.get(canvasId).document;
    const document = this.resolveDocument(rawDocument);
    return {
      caller,
      canvasId,
      document,
      grant,
      selection: scopedSelection(document, grant, args),
    };
  }

  prepare(args, context) {
    const prepared = this.context(args, context, 'canvas.handoff.prepare');
    const brief = serializeIntentBrief(
      prepared.document,
      prepared.selection.items,
      {
        scope: prepared.selection.scope,
        maximumCharacters: CANVAS_LIMITS.intentBriefCharacters,
        localeHint: args?.locale_hint,
      },
    );
    return {
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      canvas: {
        id: prepared.canvasId,
        revision: prepared.document.revision,
      },
      scope: prepared.selection.scope,
      node_ids: prepared.selection.nodeIds,
      brief,
      executes_workflow: false,
    };
  }

  convert(args, context) {
    const prepared = this.context(args, context, 'canvas.handoff.prepare');
    const built = buildConvertPackage(prepared.document, {
      target: args?.target || 'generic',
      scope: prepared.selection.scope,
      items: prepared.selection.items,
      node_ids: prepared.selection.nodeIds,
      localeHint: args?.locale_hint,
      operatorNote: args?.operator_note || '',
      includePortable: args?.include_portable !== false,
    });
    const packageText = serializeConvertPackage(built.package);
    return {
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      canvas: {
        id: prepared.canvasId,
        revision: prepared.document.revision,
      },
      target: built.target,
      scope: built.scope,
      package: built.package,
      package_text: packageText,
      clipboard_text: formatConvertClipboardText(built.package),
      node_count: built.node_count,
      brief_characters: built.brief_characters,
      executes_workflow: false,
    };
  }

  async deliver(args, context) {
    const prepared = this.context(args, context, 'canvas.handoff.deliver');
    const requestId = operationId(args?.operation_id);
    const targetAgentId = String(args?.agent_id || '');
    const agent = this.getAgentMap().get(targetAgentId);
    if (!agent || agent.isActive === false || !agent.online) {
      throw new CanvasAgentError(
        'CANVAS_REFERENCE_UNRESOLVED',
        'The selected delivery Agent is unavailable.',
        { status: 409 },
      );
    }
    let begun;
    try {
      begun = this.canvasService.beginDelivery(prepared.canvasId, {
        request_id: requestId,
        expected_revision: args?.expected_revision,
        agent_id: targetAgentId,
        instruction: args?.instruction || '',
        scope: prepared.selection.scope,
        items: prepared.selection.items,
        node_ids: prepared.selection.nodeIds,
      });
    } catch (error) {
      throw deliveryError(error);
    }
    if (begun.existing) {
      return {
        contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
        operation: {
          operation_id: requestId,
          status: begun.delivery.status,
          idempotent: true,
        },
        canvas: {
          id: prepared.canvasId,
          revision: begun.document.revision,
        },
        delivery: begun.delivery,
      };
    }
    const brief = serializeIntentBrief(
      this.resolveDocument(begun.document),
      begun.delivery.items,
      {
        scope: begun.delivery.scope,
        maximumCharacters: CANVAS_LIMITS.intentBriefCharacters,
        localeHint: args?.locale_hint,
      },
    );
    let destinationGrant = this.grants.issue({
      principal_type: 'agent',
      principal_id: targetAgentId,
      canvas_id: prepared.canvasId,
      scope: begun.delivery.scope === 'whole'
        ? { kind: 'whole' }
        : { kind: 'selection', node_ids: begun.delivery.node_ids },
      operations: ['discover', 'read', 'propose', 'handoff', 'approval'],
      issued_by: prepared.caller.principal_id,
    });
    const envelope = [
      '[HASHI CANVAS ACCESS GRANT v1]',
      `Canvas ID: ${destinationGrant.canvas_id}`,
      `Grant ID: ${destinationGrant.grant_id}`,
      `Scope: ${destinationGrant.scope.kind}`,
      `Operations: ${destinationGrant.operations.join(', ')}`,
      `Expires: ${destinationGrant.expires_at}`,
      'Use Minato Canvas tools. Existing Canvas changes are proposals until the owner applies them.',
      '[/HASHI CANVAS ACCESS GRANT]',
    ].join('\n');
    const text = [String(args?.instruction || '').trim(), envelope, brief.text]
      .filter(Boolean)
      .join('\n\n');
    const contextHash = crypto.createHash('sha256').update(text, 'utf8').digest('hex');
    const payloadBytes = Buffer.byteLength(text, 'utf8');
    this.debugLog?.record?.('canvas.agent.delivery.started', {
      canvas_id: prepared.canvasId,
      request_id: requestId,
      principal_type: prepared.caller.principal_type,
      principal_id: prepared.caller.principal_id,
      target_principal_id: targetAgentId,
      scope: begun.delivery.scope,
      node_count: begun.delivery.node_ids.length,
      payload_bytes: payloadBytes,
    }, { correlationId: context?.req?.hashiCorrelationId });
    let upstream;
    let timeoutHandle;
    const sourceMessageId = `canvas-delivery:${prepared.canvasId}:${requestId}`;
    const originatedAt = new Date().toISOString();
    try {
      upstream = await Promise.race([
        this.sendAgentMessage(targetAgentId, text, {
          conversationId: `workbench:canvas-delivery:${prepared.canvasId}:${requestId}`,
          idempotencyKey: sourceMessageId,
          sourceMessageId,
          originatedAt,
        }),
        new Promise((_resolve, reject) => {
          timeoutHandle = globalThis.setTimeout(() => {
            reject(new CanvasAgentError(
              'CANVAS_DELIVERY_UNKNOWN',
              'Delivery status is unknown. It will not be retried automatically.',
              { status: 502 },
            ));
          }, this.deliveryTimeoutMs);
          timeoutHandle.unref?.();
        }),
      ]);
    } catch (error) {
      const delivery = this.canvasService.finishDelivery(prepared.canvasId, requestId, {
        status: 'unknown',
        context_hash: contextHash,
        payload_bytes: payloadBytes,
      });
      this.debugLog?.record?.('canvas.agent.delivery.unknown', {
        canvas_id: prepared.canvasId,
        request_id: requestId,
        principal_type: prepared.caller.principal_type,
        principal_id: prepared.caller.principal_id,
        target_principal_id: targetAgentId,
        error_code: 'CANVAS_DELIVERY_UNKNOWN',
      }, { severity: 'warning', correlationId: context?.req?.hashiCorrelationId });
      const unknown = error instanceof CanvasAgentError
        ? error
        : new CanvasAgentError(
          'CANVAS_DELIVERY_UNKNOWN',
          'Delivery status is unknown. It will not be retried automatically.',
          { status: 502 },
        );
      unknown.details = { ...(unknown.details || {}), delivery };
      throw unknown;
    } finally {
      if (timeoutHandle) globalThis.clearTimeout(timeoutHandle);
    }
    const accepted = upstream?.ok !== false && Number(upstream?.status || 200) < 400;
    const delivery = this.canvasService.finishDelivery(prepared.canvasId, requestId, {
      status: accepted ? 'accepted' : 'failed',
      upstream_status: Number(upstream?.status || (accepted ? 200 : 502)),
      context_hash: contextHash,
      payload_bytes: payloadBytes,
    });
    if (!accepted) {
      destinationGrant = this.grants.revoke(destinationGrant.grant_id, {
        revoked_by: prepared.caller.principal_id,
      });
    }
    this.debugLog?.record?.('canvas.agent.delivery.completed', {
      canvas_id: prepared.canvasId,
      request_id: requestId,
      principal_type: prepared.caller.principal_type,
      principal_id: prepared.caller.principal_id,
      target_principal_id: targetAgentId,
      status: delivery.status,
    }, {
      severity: accepted ? 'info' : 'warning',
      correlationId: context?.req?.hashiCorrelationId,
    });
    return {
      contract_version: CANVAS_AGENT_OPERATION_CONTRACT,
      operation: {
        operation_id: requestId,
        status: delivery.status,
        idempotent: false,
      },
      canvas: {
        id: prepared.canvasId,
        revision: begun.document.revision,
      },
      delivery,
      destination_grant: destinationGrant,
    };
  }
}
