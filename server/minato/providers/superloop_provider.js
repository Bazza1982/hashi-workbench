function auditProjection({ args, result }) {
  return {
    argument_keys: Object.keys(args || {}).sort(),
    ...(args?.id ? { superloop_id: String(args.id).slice(0, 160) } : {}),
    ...(args?.kind ? { source_kind: String(args.kind).slice(0, 40) } : {}),
    ...(Array.isArray(result?.superloops) ? { result_count: result.superloops.length } : {}),
    ...(Array.isArray(result?.tasks) ? { task_count: result.tasks.length } : {}),
  };
}

export function createMinatoSuperloopProvider({ catalog } = {}) {
  if (!catalog || typeof catalog.list !== 'function' || typeof catalog.read !== 'function') {
    throw new TypeError('Minato Superloop provider requires a catalog');
  }
  return Object.freeze({
    id: 'superloop',
    version: '1.0.0',
    health: () => true,
    tools: Object.freeze([
      {
        name: 'superloop_list',
        description: 'List registered Superloop loops, recordings, and templates.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            kind: { type: 'string', enum: ['loop', 'recording', 'template'] },
            limit: { type: 'integer', minimum: 1, maximum: 500 },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'superloop.read',
        risk: 'read-sensitive',
        auditProjection,
        handler: (args) => ({ superloops: catalog.list(args) }),
      },
      {
        name: 'superloop_read',
        description: 'Read a bounded semantic Superloop snapshot without exposing files.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['id'],
          properties: {
            id: { type: 'string', minLength: 1, maxLength: 160 },
            kind: { type: 'string', enum: ['loop', 'recording', 'template'] },
          },
        },
        outputSchema: { type: 'object' },
        permission: 'superloop.read',
        risk: 'read-sensitive',
        auditProjection,
        handler: (args) => catalog.read(args),
      },
    ]),
  });
}
