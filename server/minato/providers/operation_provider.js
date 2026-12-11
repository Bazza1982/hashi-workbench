function auditProjection({ args, result }) {
  return {
    argument_keys: Object.keys(args || {}).sort(),
    ...(args?.operation_id ? { operation_id: String(args.operation_id).slice(0, 160) } : {}),
    ...(args?.invocation_id ? { invocation_id: String(args.invocation_id).slice(0, 160) } : {}),
    has_approval: Boolean(args?.approval),
    confirmed: args?.confirmed === true,
    ...(Array.isArray(result?.operations) ? { result_count: result.operations.length } : {}),
  };
}

export function createMinatoOperationProvider({ service } = {}) {
  if (!service) throw new TypeError('Minato operation provider requires a service');
  return Object.freeze({
    id: 'operations', version: '1.0.0', health: () => true,
    tools: Object.freeze([
      {
        name: 'minato_operation_list',
        description: 'List typed Minato operations visible to the authenticated caller.',
        inputSchema: { type: 'object', additionalProperties: false, properties: {} },
        outputSchema: { type: 'object' }, permission: 'minato.surface.read', risk: 'read',
        auditProjection, handler: (_args, context) => service.list(context),
      },
      {
        name: 'minato_operation_prepare',
        description: 'Validate typed input and return the exact content-free binding required by an Approval Gate.',
        inputSchema: {
          type: 'object', additionalProperties: false, required: ['operation_id', 'input'],
          properties: {
            operation_id: { type: 'string', minLength: 1, maxLength: 160 },
            input: { type: 'object' },
          },
        },
        outputSchema: { type: 'object' }, permission: 'minato.operation.invoke',
        risk: 'read-sensitive', auditProjection,
        handler: (args, context) => service.prepare(args, context),
      },
      {
        name: 'minato_operation_invoke',
        description: 'Invoke one typed operation with risk, scope, idempotency, audit, and approval enforcement.',
        inputSchema: {
          type: 'object', additionalProperties: false,
          required: ['invocation_id', 'operation_id', 'input'],
          properties: {
            invocation_id: { type: 'string', minLength: 1, maxLength: 160 },
            operation_id: { type: 'string', minLength: 1, maxLength: 160 },
            input: { type: 'object' },
            confirmed: { type: 'boolean' },
            approval: {
              type: 'object', additionalProperties: false,
              required: [
                'system', 'canvas_id', 'node_id', 'request_id',
                'request_revision', 'proposal_hash',
              ],
              properties: {
                system: { const: 'canvas' },
                canvas_id: { type: 'string', minLength: 1, maxLength: 160 },
                node_id: { type: 'string', minLength: 1, maxLength: 160 },
                request_id: { type: 'string', minLength: 1, maxLength: 160 },
                request_revision: { type: 'integer', minimum: 1 },
                proposal_hash: { type: 'string', pattern: '^(?:sha256:)?[a-fA-F0-9]{64}$' },
              },
            },
          },
        },
        outputSchema: { type: 'object' }, permission: 'minato.operation.invoke',
        risk: 'consequential', auditProjection,
        handler: (args, context) => service.invoke(args, context),
      },
    ]),
  });
}
