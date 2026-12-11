import { minatoCallerCanUseTool } from './minato_caller.js';

function providerId(provider) {
  const id = String(provider?.id || '').trim();
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(id)) {
    throw new Error('Minato capability provider id is invalid');
  }
  return id;
}

function materialize(value, context) {
  return typeof value === 'function' ? value(context) : value;
}

function normalizeTools(provider, context) {
  const tools = materialize(provider.tools || [], context);
  if (!Array.isArray(tools)) {
    throw new Error(`Minato provider '${provider.id}' tools must be an array`);
  }
  return tools;
}

export function createMinatoCapabilityRegistry({
  providers = [],
  onProviderError = () => {},
} = {}) {
  const installed = [];
  const unavailable = [];
  const ids = new Set();

  for (const rawProvider of providers) {
    let id = String(rawProvider?.id || '').trim() || 'unknown';
    try {
      id = providerId(rawProvider);
      if (ids.has(id)) {
        throw new Error(`Duplicate Minato capability provider '${id}'`);
      }
      ids.add(id);
      const provider = {
        version: String(rawProvider.version || '1.0.0'),
        ...rawProvider,
        id,
      };
      if (typeof provider.initialize === 'function') provider.initialize();
      installed.push(provider);
    } catch (error) {
      if (rawProvider?.required === true || /Duplicate Minato/.test(String(error?.message))) {
        throw error;
      }
      unavailable.push({
        id: /^[a-z][a-z0-9_-]{0,63}$/.test(id) ? id : 'invalid-provider',
        version: String(rawProvider?.version || 'unknown'),
        healthy: false,
        error_code: 'MINATO_PROVIDER_INITIALIZATION_FAILED',
      });
      try {
        onProviderError(error, { id });
      } catch {}
    }
  }

  function allTools(context) {
    const result = [];
    const names = new Set();
    for (const provider of installed) {
      for (const tool of normalizeTools(provider, context)) {
        const name = String(tool?.name || '').trim();
        if (!name) throw new Error(`Minato provider '${provider.id}' has an unnamed tool`);
        if (names.has(name)) throw new Error(`Duplicate Minato tool '${name}'`);
        names.add(name);
        result.push({
          ...tool,
          provider_id: provider.id,
          provider_version: provider.version,
        });
      }
    }
    return result;
  }

  function visibleTools(context) {
    return allTools(context).filter((tool) => minatoCallerCanUseTool(context?.caller, tool));
  }

  async function listResources(context) {
    const resources = [];
    const uriOwners = new Map();
    for (const provider of installed) {
      const listed = await Promise.resolve(provider.resources?.list?.(context) || []);
      if (!Array.isArray(listed)) {
        throw new Error(`Minato provider '${provider.id}' resources.list must return an array`);
      }
      for (const resource of listed) {
        const uri = String(resource?.uri || '').trim();
        if (!uri) continue;
        const owner = uriOwners.get(uri);
        if (owner === provider.id) continue;
        if (owner) throw new Error(`Duplicate Minato resource '${uri}'`);
        uriOwners.set(uri, provider.id);
        resources.push({
          ...resource,
          provider_id: provider.id,
        });
      }
    }
    return resources;
  }

  async function readResource(uri, context) {
    const fallbacks = [];
    for (const provider of installed) {
      if (!provider.resources?.read) continue;
      if (provider.resources.fallback === true) {
        fallbacks.push(provider);
        continue;
      }
      const canRead = provider.resources.canRead
        ? await Promise.resolve(provider.resources.canRead(uri, context))
        : false;
      if (!canRead) continue;
      return provider.resources.read(uri, context);
    }
    for (const provider of fallbacks) {
      return provider.resources.read(uri, context);
    }
    const error = new Error('NOT_FOUND');
    error.rpcMessage = 'NOT_FOUND';
    error.rpcData = {
      field: 'uri',
      reason: `Unknown resource '${uri}'`,
    };
    throw error;
  }

  function allPrompts(context) {
    const prompts = [];
    const names = new Set();
    for (const provider of installed) {
      const listed = materialize(provider.prompts?.list || [], context);
      if (!Array.isArray(listed)) {
        throw new Error(`Minato provider '${provider.id}' prompts.list must return an array`);
      }
      for (const prompt of listed) {
        const name = String(prompt?.name || '').trim();
        if (!name) continue;
        if (names.has(name)) throw new Error(`Duplicate Minato prompt '${name}'`);
        names.add(name);
        prompts.push({ ...prompt, provider_id: provider.id });
      }
    }
    return prompts;
  }

  function promptProvider(name, context) {
    return installed.find((provider) => provider.prompts?.canRead?.(name, context));
  }

  return Object.freeze({
    providers: () => [
      ...installed.map((provider) => ({
        id: provider.id,
        version: provider.version,
        healthy: typeof provider.health === 'function' ? provider.health() : true,
      })),
      ...unavailable,
    ],
    allTools,
    visibleTools,
    getTool(name, context) {
      return allTools(context).find((tool) => tool.name === name) || null;
    },
    listResources,
    readResource,
    allPrompts,
    readPrompt(name, context) {
      const provider = promptProvider(name, context);
      return provider?.prompts?.read?.(name, context) ?? null;
    },
    renderPrompt(name, args, context) {
      const provider = promptProvider(name, context);
      const prompt = allPrompts(context).find(item => item.name === name
        && item.provider_id === provider?.id);
      const values = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
      const missing = (prompt?.arguments || []).filter(argument => argument.required
        && (typeof values[argument.name] !== 'string' || !values[argument.name].trim()))
        .map(argument => argument.name);
      if (missing.length) {
        const error = new Error('INVALID_PARAMS');
        error.rpcMessage = 'INVALID_PARAMS';
        error.rpcData = { field: 'arguments', missing };
        throw error;
      }
      return provider?.prompts?.render?.(name, args, context) ?? null;
    },
  });
}
