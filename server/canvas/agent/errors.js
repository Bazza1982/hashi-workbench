const RPC_BY_CODE = Object.freeze({
  CANVAS_AUTH_REQUIRED: 'PERMISSION_DENIED',
  CANVAS_CONFIRMATION_REQUIRED: 'PERMISSION_DENIED',
  CANVAS_APPROVAL_REQUIRED: 'PERMISSION_DENIED',
  CANVAS_GRANT_EXPIRED: 'PERMISSION_DENIED',
  CANVAS_GRANT_REQUIRED: 'PERMISSION_DENIED',
  CANVAS_PERMISSION_DENIED: 'PERMISSION_DENIED',
  CANVAS_IDEMPOTENCY_CONFLICT: 'CONFLICT',
  CANVAS_PROPOSAL_CONFLICTED: 'CONFLICT',
  CANVAS_PROPOSAL_EXPIRED: 'CONFLICT',
  CANVAS_REVISION_CONFLICT: 'CONFLICT',
  CANVAS_REFERENCE_UNRESOLVED: 'NOT_FOUND',
  CANVAS_SOURCE_UNAVAILABLE: 'UPSTREAM_ERROR',
  CANVAS_SOURCE_STALE: 'CONFLICT',
  CANVAS_DELIVERY_UNKNOWN: 'UPSTREAM_ERROR',
  CANVAS_STORAGE_RECOVERY_REQUIRED: 'CONFLICT',
  CANVAS_SPEC_INVALID: 'INVALID_PARAMS',
  CANVAS_SPEC_UNSUPPORTED: 'INVALID_PARAMS',
  CANVAS_LIMIT_EXCEEDED: 'INVALID_PARAMS',
});

export class CanvasAgentError extends Error {
  constructor(code, message, {
    details = {},
    rpcMessage = RPC_BY_CODE[code] || 'INTERNAL_ERROR',
    status = 400,
  } = {}) {
    super(message);
    this.name = 'CanvasAgentError';
    this.code = code;
    this.status = status;
    this.details = details;
    this.rpcMessage = rpcMessage;
    this.rpcData = {
      code,
      reason: message,
      ...details,
    };
  }
}

export function requireAuthenticatedCanvasCaller(caller) {
  if (
    !caller
    || caller.principal_type === 'anonymous'
    || caller.assurance === 'none'
    || !caller.principal_id
  ) {
    throw new CanvasAgentError(
      'CANVAS_AUTH_REQUIRED',
      'An authenticated Canvas caller is required.',
      { status: 401 },
    );
  }
  return caller;
}
