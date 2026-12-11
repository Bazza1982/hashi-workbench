import {
  MINATO_MODULE_DEFINITION_LIMIT,
  MINATO_MODULE_INSTANCE_LIMIT,
  normalizeMinatoModuleDefinition,
  normalizeMinatoModuleInstance,
} from '../../shared/minato_module_contract.js';

// An optional provider that never settles must not hold the whole surface
// manifest open; its failure is recorded like any other provider failure.
const DEFAULT_OPTIONAL_PROVIDER_TIMEOUT_MS = 2000;

function providerInstancesResult(factory, context, provider, timeoutMs) {
  const pending = Promise.resolve().then(() => factory(context));
  if (!provider.optional) return pending;
  let timer = null;
  const bounded = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(registryError(
        'MINATO_MODULE_PROVIDER_TIMEOUT',
        `Module provider '${provider.id}' did not return instances in time.`,
      ));
    }, timeoutMs);
    timer.unref?.();
  });
  return Promise.race([pending, bounded]).finally(() => clearTimeout(timer));
}

function registryError(code, message) {
  const error = new Error(message);
  error.name = 'MinatoModuleRegistryError';
  error.code = code;
  error.status = 409;
  return error;
}

function providerId(value) {
  const output = String(value || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(output)) {
    throw registryError('MINATO_MODULE_PROVIDER_INVALID', 'Module provider id is invalid.');
  }
  return output;
}

export class MinatoModuleRegistry {
  constructor({ providers = [], debugLog = null, optionalProviderTimeoutMs } = {}) {
    this.debugLog = debugLog;
    this.optionalProviderTimeoutMs = Number.isFinite(optionalProviderTimeoutMs)
      && optionalProviderTimeoutMs > 0
      ? optionalProviderTimeoutMs
      : DEFAULT_OPTIONAL_PROVIDER_TIMEOUT_MS;
    this.definitions = new Map();
    this.providerRecords = new Map();
    this.instanceFactories = new Map();
    this.failures = [];
    for (const provider of providers) this.registerProvider(provider);
  }

  registerProvider(provider) {
    const id = providerId(provider?.id);
    if (this.providerRecords.has(id)) {
      throw registryError('MINATO_MODULE_PROVIDER_COLLISION', `Module provider '${id}' is registered.`);
    }
    const optional = provider?.optional === true;
    try {
      const source = typeof provider?.definitions === 'function'
        ? provider.definitions()
        : provider?.definitions;
      if (!Array.isArray(source) || source.length > MINATO_MODULE_DEFINITION_LIMIT) {
        throw registryError('MINATO_MODULE_PROVIDER_INVALID', 'Module definitions are invalid.');
      }
      if (provider?.instances !== undefined && typeof provider.instances !== 'function') {
        throw registryError('MINATO_MODULE_PROVIDER_INVALID', 'Module instance factory is invalid.');
      }
      const definitions = source.map((definition, index) => normalizeMinatoModuleDefinition(
        definition,
        `provider.${id}.definitions[${index}]`,
      ));
      if (new Set(definitions.map((definition) => definition.type)).size !== definitions.length) {
        throw registryError('MINATO_MODULE_TYPE_COLLISION', 'Module provider defines a type twice.');
      }
      // Providers share one manifest budget, so a second provider must not be
      // able to push the surface past what the contract accepts.
      if (this.definitions.size + definitions.length > MINATO_MODULE_DEFINITION_LIMIT) {
        throw registryError(
          'MINATO_MODULE_DEFINITION_LIMIT',
          `Module definitions would exceed the ${MINATO_MODULE_DEFINITION_LIMIT} entry surface limit.`,
        );
      }
      for (const definition of definitions) {
        const owner = this.definitions.get(definition.type)?.provider_id;
        if (owner) {
          throw registryError(
            'MINATO_MODULE_TYPE_COLLISION',
            `Module type '${definition.type}' is already owned by '${owner}'.`,
          );
        }
      }
      const record = Object.freeze({
        id,
        version: String(provider?.version || '1.0.0').slice(0, 100),
        optional,
        definition_count: definitions.length,
        healthy: true,
      });
      for (const definition of definitions) {
        this.definitions.set(definition.type, Object.freeze({ definition, provider_id: id }));
      }
      this.providerRecords.set(id, record);
      if (typeof provider?.instances === 'function') this.instanceFactories.set(id, provider.instances);
      this.debugLog?.record?.('minato.module_provider.registered', {
        provider_id: id,
        provider_version: record.version,
        optional,
        definition_count: definitions.length,
      });
      return () => this.unregisterProvider(id);
    } catch (error) {
      if (!optional) throw error;
      const failure = Object.freeze({
        provider_id: id,
        code: String(error?.code || 'MINATO_MODULE_PROVIDER_FAILED').slice(0, 120),
        exception_type: String(error?.constructor?.name || 'Error').slice(0, 80),
      });
      this.failures.push(failure);
      this.providerRecords.set(id, Object.freeze({
        id,
        version: String(provider?.version || '1.0.0').slice(0, 100),
        optional,
        definition_count: 0,
        healthy: false,
      }));
      this.debugLog?.record?.('minato.module_provider.unavailable', failure, {
        severity: 'warning',
      });
      return () => this.unregisterProvider(id);
    }
  }

  unregisterProvider(value) {
    const id = providerId(value);
    if (!this.providerRecords.has(id)) return false;
    for (const [type, record] of this.definitions) {
      if (record.provider_id === id) this.definitions.delete(type);
    }
    this.providerRecords.delete(id);
    this.instanceFactories.delete(id);
    this.debugLog?.record?.('minato.module_provider.unregistered', { provider_id: id });
    return true;
  }

  descriptor(type) {
    return this.definitions.get(String(type || '').trim())?.definition || null;
  }

  resolve(type, version = '') {
    const definition = this.descriptor(type);
    if (!definition || (version && definition.version !== version)) return null;
    return definition;
  }

  listDefinitions() {
    return Object.freeze([...this.definitions.values()]
      .map((record) => record.definition)
      .sort((left, right) => left.type.localeCompare(right.type)));
  }

  listProviders() {
    return Object.freeze([...this.providerRecords.values()]
      .sort((left, right) => left.id.localeCompare(right.id)));
  }

  listFailures() {
    return Object.freeze([...this.failures]);
  }

  createInstance(value) {
    const instance = normalizeMinatoModuleInstance(value);
    if (!this.resolve(instance.type, instance.module_version)) {
      throw registryError(
        'MINATO_MODULE_DEFINITION_NOT_FOUND',
        `Module definition '${instance.type}@${instance.module_version}' is unavailable.`,
      );
    }
    return instance;
  }

  async createInstances(context = {}) {
    const instances = [];
    const instanceIds = new Set();
    for (const provider of this.listProviders()) {
      const factory = this.instanceFactories.get(provider.id);
      if (!factory || provider.healthy !== true) continue;
      try {
        const source = await providerInstancesResult(
          factory, context, provider, this.optionalProviderTimeoutMs,
        );
        if (!Array.isArray(source) || source.length > MINATO_MODULE_INSTANCE_LIMIT) {
          throw registryError('MINATO_MODULE_INSTANCES_INVALID', 'Module instances are invalid.');
        }
        if (instances.length + source.length > MINATO_MODULE_INSTANCE_LIMIT) {
          throw registryError(
            'MINATO_MODULE_INSTANCE_LIMIT',
            `Module instances would exceed the ${MINATO_MODULE_INSTANCE_LIMIT} entry surface limit.`,
          );
        }
        for (const value of source) {
          const instance = this.createInstance(value);
          const owner = this.definitions.get(instance.type)?.provider_id;
          if (owner !== provider.id) {
            throw registryError(
              'MINATO_MODULE_TYPE_OWNERSHIP_INVALID',
              `Provider '${provider.id}' does not own '${instance.type}'.`,
            );
          }
          if (instanceIds.has(instance.id)) {
            throw registryError('MINATO_MODULE_INSTANCE_COLLISION', 'Module instance id collision.');
          }
          instanceIds.add(instance.id);
          instances.push(instance);
        }
      } catch (error) {
        if (!provider.optional) throw error;
        const failure = Object.freeze({
          provider_id: provider.id,
          code: String(error?.code || 'MINATO_MODULE_PROVIDER_FAILED').slice(0, 120),
          exception_type: String(error?.constructor?.name || 'Error').slice(0, 80),
        });
        if (!this.failures.some((record) => (
          record.provider_id === failure.provider_id && record.code === failure.code
        ))) this.failures.push(failure);
        this.debugLog?.record?.('minato.module_provider.instances_unavailable', failure, {
          severity: 'warning',
        });
      }
    }
    return Object.freeze(instances.sort((left, right) => (
      left.priority - right.priority || left.id.localeCompare(right.id)
    )));
  }
}
