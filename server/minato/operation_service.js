import crypto from 'node:crypto';

import { validateMinatoToolInput } from '../minato_input_schema.js';
import { requireMinatoCallerScope } from '../minato_caller.js';

const INVOCATION_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;

function serviceError(code, message, status = 400) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  error.rpcMessage = status === 403 ? 'PERMISSION_DENIED' : status === 409 ? 'CONFLICT' : 'INVALID_PARAMS';
  error.rpcData = { code };
  return error;
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}
function requestHash(operationId, input) {
  return `sha256:${crypto.createHash('sha256')
    .update(JSON.stringify(canonical({ operation_id: operationId, input })), 'utf8')
    .digest('hex')}`;
}
function approvalBinding(operationId, hash) {
  return `minato-operation:${operationId}:${hash}`;
}
function callerDetails(context = {}) {
  return {
    principal_type: context?.caller?.principal_type || null,
    principal_id: context?.caller?.principal_id || null,
  };
}

export class MinatoOperationService {
  constructor({ registry, ledger, approvalVerifier, events = null, debugLog = null } = {}) {
    if (!registry || !ledger) throw new TypeError('MinatoOperationService dependencies are incomplete');
    this.registry = registry;
    this.ledger = ledger;
    this.approvalVerifier = typeof approvalVerifier === 'function' ? approvalVerifier : () => false;
    this.events = events;
    this.debugLog = debugLog;
  }
  list(context) {
    const operations = this.registry.list(context?.caller);
    this.debugLog?.record?.('minato.operation.listed', {
      operation_count: operations.length,
      ...callerDetails(context),
    });
    return { operations };
  }
  prepare(args = {}, context = {}) {
    const started = process.hrtime.bigint();
    const operationId = String(args.operation_id || '');
    this.debugLog?.record?.('minato.operation.prepare_started', {
      operation_id: operationId,
      ...callerDetails(context),
    });
    try {
      const operation = this.registry.get(args.operation_id);
      if (!operation) throw serviceError('MINATO_OPERATION_NOT_FOUND', 'Operation was not found.', 404);
      requireMinatoCallerScope(context?.caller, operation.permission, { toolName: operation.id });
      const input = args.input || {};
      validateMinatoToolInput(input, operation.inputSchema);
      const hash = requestHash(operation.id, input);
      const result = {
        operation_id: operation.id,
        risk: operation.risk,
        requires_approval: operation.risk === 'consequential',
        approval_binding: approvalBinding(operation.id, hash),
      };
      this.debugLog?.record?.('minato.operation.prepare_completed', {
        operation_id: operation.id,
        risk: operation.risk,
        requires_approval: result.requires_approval,
        duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
        ...callerDetails(context),
      });
      return result;
    } catch (error) {
      this.debugLog?.record?.('minato.operation.prepare_rejected', {
        operation_id: operationId,
        error_code: String(error?.code || 'MINATO_OPERATION_PREPARE_FAILED').slice(0, 120),
        status: Number(error?.status || 500),
        exception_type: error?.constructor?.name || 'Error',
        duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
        ...callerDetails(context),
      }, { severity: Number(error?.status || 500) >= 500 ? 'error' : 'warning' });
      throw error;
    }
  }
  async invoke(args = {}, context = {}) {
    const requestedAt = process.hrtime.bigint();
    const invocationId = String(args.invocation_id || '');
    const operationId = String(args.operation_id || '');
    this.debugLog?.record?.('minato.operation.requested', {
      invocation_id: invocationId,
      operation_id: operationId,
      confirmed: args.confirmed === true,
      has_approval: Boolean(args.approval),
      ...callerDetails(context),
    });
    if (!INVOCATION_ID.test(invocationId)) {
      this.debugLog?.record?.('minato.operation.rejected', {
        invocation_id: invocationId,
        operation_id: operationId,
        error_code: 'MINATO_INVOCATION_ID_INVALID',
        reason: 'invalid_invocation_id',
        duration_ms: Number(process.hrtime.bigint() - requestedAt) / 1e6,
        ...callerDetails(context),
      }, { severity: 'warning' });
      throw serviceError('MINATO_INVOCATION_ID_INVALID', 'invocation_id is invalid.');
    }
    const operation = this.registry.get(args.operation_id);
    if (!operation) {
      this.debugLog?.record?.('minato.operation.rejected', {
        invocation_id: invocationId,
        operation_id: operationId,
        error_code: 'MINATO_OPERATION_NOT_FOUND',
        reason: 'operation_not_found',
        duration_ms: Number(process.hrtime.bigint() - requestedAt) / 1e6,
        ...callerDetails(context),
      }, { severity: 'warning' });
      throw serviceError('MINATO_OPERATION_NOT_FOUND', 'Operation was not found.', 404);
    }
    let executionStarted = false;
    try {
      requireMinatoCallerScope(context?.caller, operation.permission, { toolName: operation.id });
      const input = args.input || {};
      validateMinatoToolInput(input, operation.inputSchema);
      const hash = requestHash(operation.id, input);
      const previous = operation.risk === 'read' ? null : this.ledger.find(invocationId, context.caller);
      if (previous) {
        if (previous.operation_id !== operation.id || previous.request_hash !== hash) {
          this.debugLog?.record?.('minato.operation.rejected', {
            invocation_id: invocationId,
            operation_id: operation.id,
            risk: operation.risk,
            error_code: 'MINATO_IDEMPOTENCY_CONFLICT',
            reason: 'invocation_id_reused_with_different_input',
            duration_ms: Number(process.hrtime.bigint() - requestedAt) / 1e6,
            ...callerDetails(context),
          }, { severity: 'warning' });
          throw serviceError('MINATO_IDEMPOTENCY_CONFLICT', 'invocation_id was reused for different input.', 409);
        }
        this.debugLog?.record?.('minato.operation.idempotent_replay', {
          invocation_id: invocationId,
          operation_id: operation.id,
          risk: operation.risk,
          duration_ms: Number(process.hrtime.bigint() - requestedAt) / 1e6,
          ...callerDetails(context),
        });
        return { ok: true, idempotent: true, receipt: previous };
      }
      if (operation.risk === 'consequential') {
        const localHuman = context?.caller?.principal_type === 'human'
          && context?.caller?.assurance === 'authenticated_host'
          && args.confirmed === true;
        const approvalStarted = process.hrtime.bigint();
        const approved = localHuman || await Promise.resolve(this.approvalVerifier({
          operation, approval: args.approval, input, requestHash: hash,
          approvalBinding: approvalBinding(operation.id, hash), context,
        }));
        this.debugLog?.record?.('minato.operation.approval_checked', {
          invocation_id: invocationId,
          operation_id: operation.id,
          approved: Boolean(approved),
          approval_source: localHuman ? 'authenticated_local_human' : 'approval_verifier',
          duration_ms: Number(process.hrtime.bigint() - approvalStarted) / 1e6,
          ...callerDetails(context),
        }, { severity: approved ? 'info' : 'warning' });
        if (!approved) {
          throw serviceError(
            'MINATO_OPERATION_APPROVAL_REQUIRED',
            'A verified human or Agent Approval Gate is required.',
            403,
          );
        }
      }
      const started = process.hrtime.bigint();
      executionStarted = true;
      this.debugLog?.record?.('minato.operation.started', {
        invocation_id: invocationId, operation_id: operation.id,
        risk: operation.risk, ...callerDetails(context),
        queue_to_start_ms: Number(started - requestedAt) / 1e6,
      });
      try {
        const result = await Promise.resolve(operation.execute(input, context));
        const receipt = operation.risk === 'read'
          ? {
            schema: 'hashi_minato_operation_receipt/v1',
            invocation_id: invocationId,
            operation_id: operation.id,
            risk: operation.risk,
            status: 'completed',
            timestamp: this.ledger.now(),
          }
          : this.ledger.record({
            invocation_id: invocationId, operation_id: operation.id,
            request_hash: hash, risk: operation.risk, caller: context.caller,
          });
        if (operation.invalidatesSurface) {
          this.events?.publish?.({
            type: 'minato.surface.invalidated', operation_id: operation.id,
            reason: 'operation_completed',
          });
          this.debugLog?.record?.('minato.operation.surface_invalidated', {
            invocation_id: invocationId,
            operation_id: operation.id,
          });
        }
        this.debugLog?.record?.('minato.operation.completed', {
          invocation_id: invocationId, operation_id: operation.id,
          risk: operation.risk,
          duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
          total_duration_ms: Number(process.hrtime.bigint() - requestedAt) / 1e6,
        });
        return { ok: true, idempotent: false, receipt, result };
      } catch (error) {
        this.debugLog?.record?.('minato.operation.failed', {
          invocation_id: invocationId, operation_id: operation.id,
          risk: operation.risk, error_code: String(error?.code || 'MINATO_OPERATION_FAILED').slice(0, 120),
          exception_type: error?.constructor?.name || 'Error',
          duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
          total_duration_ms: Number(process.hrtime.bigint() - requestedAt) / 1e6,
        }, { severity: 'warning' });
        throw error;
      }
    } catch (error) {
      if (!executionStarted && error?.code !== 'MINATO_IDEMPOTENCY_CONFLICT') {
        this.debugLog?.record?.('minato.operation.rejected', {
          invocation_id: invocationId,
          operation_id: operation.id,
          risk: operation.risk,
          error_code: String(error?.code || 'MINATO_OPERATION_REJECTED').slice(0, 120),
          status: Number(error?.status || 500),
          exception_type: error?.constructor?.name || 'Error',
          duration_ms: Number(process.hrtime.bigint() - requestedAt) / 1e6,
          ...callerDetails(context),
        }, { severity: Number(error?.status || 500) >= 500 ? 'error' : 'warning' });
      }
      throw error;
    }
  }
}
