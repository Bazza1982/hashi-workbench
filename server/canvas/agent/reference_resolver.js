import {
  CanvasAgentError,
} from './errors.js';

export class CanvasReferenceResolverRegistry {
  constructor({ resolvers = [] } = {}) {
    this.resolvers = new Map();
    for (const resolver of resolvers) this.register(resolver);
  }

  register(resolver) {
    const type = String(resolver?.type || '');
    if (!/^[a-z][a-z0-9_-]{0,39}$/.test(type) || typeof resolver.resolve !== 'function') {
      throw new TypeError('Canvas reference resolver is invalid');
    }
    if (this.resolvers.has(type)) {
      throw new TypeError(`Duplicate Canvas reference resolver '${type}'`);
    }
    this.resolvers.set(type, resolver);
    return () => this.resolvers.delete(type);
  }

  resolve(reference, context, { compatibilityMode = false } = {}) {
    if (!reference) return null;
    const resolver = this.resolvers.get(reference.type);
    let result = null;
    try {
      result = resolver?.resolve(reference, context) || null;
    } catch {
      result = null;
    }
    if (result) {
      return {
        resolved: true,
        type: reference.type,
        id: reference.id,
        ...result,
      };
    }
    if (compatibilityMode) {
      return {
        resolved: false,
        type: reference.type,
        id: reference.id,
        warning: {
          code: 'CANVAS_REFERENCE_UNRESOLVED',
          message_key: 'canvas.agent.warning.reference_unresolved',
        },
      };
    }
    throw new CanvasAgentError(
      'CANVAS_REFERENCE_UNRESOLVED',
      `The ${reference.type} reference '${reference.id}' could not be resolved.`,
      {
        details: {
          reference_type: reference.type,
          reference_id: reference.id,
        },
        status: 404,
      },
    );
  }
}
export function createWorkbenchReferenceResolvers({
  getAgentMap,
  artefactStore,
} = {}) {
  return new CanvasReferenceResolverRegistry({
    resolvers: [
      {
        type: 'agent',
        resolve(reference) {
          const agent = typeof getAgentMap === 'function'
            ? getAgentMap().get(reference.id)
            : null;
          if (!agent) return null;
          return {
            display_name: String(agent.displayName || agent.name || agent.id).slice(0, 200),
            online: Boolean(agent.online && agent.isActive !== false),
          };
        },
      },
      {
        type: 'artefact',
        resolve(reference) {
          if (!artefactStore?.read) return null;
          const record = artefactStore.read(reference.id);
          return {
            artefact_type: record.type,
            provider_id: record.provider_id,
            revision: record.revision,
            access: record.access,
            capabilities: record.capabilities,
          };
        },
      },
    ],
  });
}
