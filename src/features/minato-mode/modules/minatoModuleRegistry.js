import {
  MINATO_MODULE_CONTRACT_VERSION,
  minatoModuleVersionSatisfies,
} from '../../../../shared/minato_module_contract.js';

function registryError(code, message) {
  const error = new Error(message);
  error.name = 'MinatoRendererRegistryError';
  error.code = code;
  return error;
}

function normalizeRegistration(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw registryError('MINATO_RENDERER_INVALID', `${field} is invalid.`);
  }
  const rendererKind = String(value.renderer_kind || value.type || '').trim();
  if (!/^[a-z][a-z0-9_-]{0,39}(?:\.[a-z][a-z0-9_-]{0,39}){1,3}$/.test(rendererKind)) {
    throw registryError('MINATO_RENDERER_INVALID', `${field}.renderer_kind is invalid.`);
  }
  if (typeof value.renderer !== 'function') {
    throw registryError('MINATO_RENDERER_INVALID', `${field}.renderer is invalid.`);
  }
  const contractRange = String(value.contract_range || '^1.0.0').trim();
  return Object.freeze({
    renderer_kind: rendererKind,
    version: String(value.version || '1.0.0').trim(),
    contract_range: contractRange,
    renderer: value.renderer,
    trust: value.trust === 'trusted' ? 'trusted' : 'built_in',
  });
}

export class MinatoRendererRegistry {
  constructor({ packs = [], onEvent = null } = {}) {
    this.renderers = new Map();
    this.packs = new Map();
    this.failures = [];
    this.onEvent = typeof onEvent === 'function' ? onEvent : null;
    for (const pack of packs) this.registerPack(pack);
  }

  registerPack(pack) {
    const packId = String(pack?.id || '').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(packId)) {
      throw registryError('MINATO_RENDERER_PACK_INVALID', 'Renderer pack id is invalid.');
    }
    if (this.packs.has(packId)) {
      throw registryError('MINATO_RENDERER_PACK_COLLISION', `Renderer pack '${packId}' is registered.`);
    }
    const optional = pack?.optional === true;
    try {
      const source = typeof pack?.renderers === 'function' ? pack.renderers() : pack?.renderers;
      if (!Array.isArray(source) || source.length > 100) {
        throw registryError('MINATO_RENDERER_PACK_INVALID', 'Renderer registrations are invalid.');
      }
      const records = source.map((record, index) => normalizeRegistration(
        record,
        `pack.${packId}.renderers[${index}]`,
      ));
      for (const record of records) {
        if (this.renderers.has(record.renderer_kind)) {
          throw registryError(
            'MINATO_RENDERER_COLLISION',
            `Renderer '${record.renderer_kind}' is already registered.`,
          );
        }
      }
      for (const record of records) {
        this.renderers.set(record.renderer_kind, Object.freeze({ ...record, pack_id: packId }));
      }
      this.packs.set(packId, Object.freeze({
        id: packId,
        version: String(pack?.version || '1.0.0').slice(0, 100),
        optional,
        renderer_count: records.length,
        healthy: true,
      }));
      this.onEvent?.('minato.renderer_pack.registered', {
        pack_id: packId,
        renderer_count: records.length,
        optional,
      });
      return () => this.unregisterPack(packId);
    } catch (error) {
      if (!optional) throw error;
      const failure = Object.freeze({
        pack_id: packId,
        code: String(error?.code || 'MINATO_RENDERER_PACK_FAILED').slice(0, 120),
        exception_type: String(error?.constructor?.name || 'Error').slice(0, 80),
      });
      this.failures.push(failure);
      this.packs.set(packId, Object.freeze({
        id: packId,
        version: String(pack?.version || '1.0.0').slice(0, 100),
        optional,
        renderer_count: 0,
        healthy: false,
      }));
      this.onEvent?.('minato.renderer_pack.unavailable', failure);
      return () => this.unregisterPack(packId);
    }
  }

  unregisterPack(packId) {
    if (!this.packs.has(packId)) return false;
    for (const [kind, record] of this.renderers) {
      if (record.pack_id === packId) this.renderers.delete(kind);
    }
    this.packs.delete(packId);
    this.onEvent?.('minato.renderer_pack.unregistered', { pack_id: packId });
    return true;
  }

  resolve(module, definitions) {
    const definitionMap = definitions instanceof Map
      ? definitions
      : new Map((definitions || []).map((definition) => [definition.type, definition]));
    const definition = definitionMap.get(module?.type);
    if (!definition || definition.version !== module?.module_version) {
      return Object.freeze({ renderer: null, definition: definition || null, reason: 'definition_missing' });
    }
    const candidates = [...new Set([
      definition.renderer_kind,
      definition.fallback_type,
      'hashi.collection',
    ].filter(Boolean))];
    for (const rendererKind of candidates) {
      const registration = this.renderers.get(rendererKind);
      if (!registration) continue;
      if (!minatoModuleVersionSatisfies(
        MINATO_MODULE_CONTRACT_VERSION,
        registration.contract_range,
      )) continue;
      return Object.freeze({
        renderer: registration.renderer,
        definition,
        renderer_kind: rendererKind,
        fallback: rendererKind !== definition.renderer_kind,
        reason: rendererKind === definition.renderer_kind ? 'exact' : 'fallback',
      });
    }
    return Object.freeze({ renderer: null, definition, reason: 'renderer_missing' });
  }

  listPacks() {
    return Object.freeze([...this.packs.values()].sort((left, right) => left.id.localeCompare(right.id)));
  }

  listFailures() {
    return Object.freeze([...this.failures]);
  }
}

export function createMinatoRendererRegistry(options) {
  return new MinatoRendererRegistry(options);
}
