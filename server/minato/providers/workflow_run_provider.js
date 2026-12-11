function auditProjection({ args, result }) {
  return {
    argument_keys: Object.keys(args || {}).sort(),
    ...(args?.run_id ? { run_id: String(args.run_id).slice(0, 160) } : {}),
    ...(args?.approval_id ? { approval_id: String(args.approval_id).slice(0, 160) } : {}),
    ...(args?.outcome ? { outcome: String(args.outcome).slice(0, 20) } : {}),
    ...(Array.isArray(result?.runs) ? { result_count: result.runs.length } : {}),
    ...(result?.status ? { result_status: String(result.status).slice(0, 40) } : {}),
  };
}

function deny(reason) {
  const error = new Error('PERMISSION_DENIED');
  error.rpcMessage = 'PERMISSION_DENIED';
  error.rpcData = { code: 'WORKFLOW_APPROVER_IDENTITY_REQUIRED', reason };
  throw error;
}

function forwardStoreError(error) {
  if (!error?.code) throw error;
  const rpcMessage = error.status === 403
    ? 'PERMISSION_DENIED'
    : error.status === 404
      ? 'NOT_FOUND'
      : error.status === 409
        ? 'CONFLICT'
        : 'INVALID_PARAMS';
  error.rpcMessage = rpcMessage;
  error.rpcData = { code: error.code, reason: error.message };
  throw error;
}

export function createMinatoWorkflowRunProvider({ store } = {}) {
  if (!store || typeof store.list !== 'function' || typeof store.decide !== 'function') {
    throw new TypeError('Minato workflow run provider requires a workflow run store');
  }
  return Object.freeze({
    id: 'workflow_run',
    version: '1.0.0',
    health: () => true,
    tools: Object.freeze([
      {
        name: 'workflow_run_list',
        description: 'List immutable workflow run status summaries visible to this Workbench runtime.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: { limit: { type: 'integer', minimum: 1, maximum: 100 } },
        },
        outputSchema: { type: 'object' },
        permission: 'workflow.run.read',
        risk: 'read-sensitive',
        auditProjection,
        handler: (args) => store.list({ limit: args?.limit || 50 }),
      },
      {
        name: 'workflow_run_read',
        description: 'Read one workflow run, its step states, and bounded approval summaries.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['run_id'],
          properties: { run_id: { type: 'string', minLength: 1, maxLength: 160 } },
        },
        outputSchema: { type: 'object' },
        permission: 'workflow.run.read',
        risk: 'read-sensitive',
        auditProjection,
        handler: (args) => {
          try { return store.get(args.run_id); }
          catch (error) { return forwardStoreError(error); }
        },
      },
      {
        name: 'workflow_run_approval_decide',
        description: 'Record an authenticated Agent decision for an eligible immutable workflow approval slot.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['run_id', 'approval_id', 'outcome'],
          properties: {
            run_id: { type: 'string', minLength: 1, maxLength: 160 },
            approval_id: { type: 'string', minLength: 1, maxLength: 160 },
            outcome: { type: 'string', enum: ['approve', 'reject'] },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'workflow.run.approve',
        risk: 'consequential',
        auditProjection,
        handler: (args, context) => {
          const caller = context?.caller;
          if (caller?.principal_type !== 'agent' || !caller.principal_id) {
            return deny('An authenticated Agent identity is required for an Agent approval slot.');
          }
          try {
            return store.decide(args.run_id, args.approval_id, args.outcome, {
              principal_type: 'agent',
              principal_id: caller.principal_id,
            });
          } catch (error) {
            return forwardStoreError(error);
          }
        },
      },
    ]),
  });
}
