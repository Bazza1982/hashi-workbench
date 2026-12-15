function uniqueStrings(values) {
  return [...new Set((values || [])
    .filter((value) => typeof value === 'string')
    .map((value) => value.trim())
    .filter(Boolean))];
}

export const HER_SINGLE_MODEL_SENTINEL = 'role-configured';

export function isHerV3Backend(engine) {
  return String(engine || '').trim().toLowerCase() === 'her-v3';
}

export function normalizeModelEffort(engine, effort) {
  const value = String(effort || '').trim();
  return isHerV3Backend(engine) && ['none', 'zero'].includes(value) ? 'off' : value;
}

export function isHerSingleModelSentinel(model) {
  return String(model || '').trim() === HER_SINGLE_MODEL_SENTINEL;
}

export function isHerBackend(engine) {
  const normalized = String(engine || '').trim().toLowerCase();
  return normalized === 'her-v2';
}

export function isFixedRoleConfiguredBackend(engine, model = '', catalogue = {}) {
  const normalizedEngine = String(engine || '').trim().toLowerCase();
  if (normalizedEngine === 'her-v2') return true;
  if (isHerSingleModelSentinel(model)) return true;
  const row = catalogue?.[engine] || catalogue?.[normalizedEngine];
  if (row?.default_model && isHerSingleModelSentinel(row.default_model)) return true;
  if (Array.isArray(row?.models) && row.models.some((m) => isHerSingleModelSentinel(m))) return true;
  return false;
}

function configuredModelsForBackend(allowedBackends, engine) {
  return uniqueStrings((allowedBackends || [])
    .filter((backend) => backend?.engine === engine)
    .map((backend) => backend.model));
}

export function backendCatalogueForAgent(catalogue, allowedBackends) {
  const effective = { ...(catalogue || {}) };
  // Instance-wide creation choices are not an existing Agent's grants.
  effective['her-v3'] = { ...catalogue?.['her-v3'], models: [], providers: {} };
  const seen = new Set();
  for (const configured of allowedBackends || []) {
    const engine = configured?.engine;
    if (!engine || seen.has(engine)) continue;
    seen.add(engine);
    if (engine === 'her-v3') {
      const providers = configured.providers;
      effective[engine] = {
        ...effective[engine],
        providers: providers && typeof providers === 'object' && !Array.isArray(providers) ? providers : {},
      };
      continue;
    }
    if (isFixedRoleConfiguredBackend(engine, '', catalogue)) continue;
    const row = catalogue?.[engine] || {};
    const modelEfforts = { ...(row.model_efforts || {}) };
    for (const [model, efforts] of Object.entries(configured.model_efforts || {})) {
      if (Array.isArray(efforts) || typeof efforts === 'string') {
        modelEfforts[model] = uniqueStrings(Array.isArray(efforts) ? efforts : [efforts]);
      }
    }
    effective[engine] = {
      ...row,
      engine,
      available_models: Array.isArray(configured.available_models)
        ? uniqueStrings(configured.available_models)
        : row.available_models,
      // HASHI's public Agent metadata carries instance opt-ins separately
      // from the shared baseline, including models not selected yet.
      models: uniqueStrings([
        ...(Array.isArray(row.models) ? row.models : []),
        ...(Array.isArray(configured.models) ? configured.models : []),
        configured.model,
        configured.default_model,
      ]),
      model_efforts: modelEfforts,
    };
  }
  return effective;
}

function normalizeCatalogueRows(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw)
      .filter(([engine, row]) => engine && row && typeof row === 'object' && !Array.isArray(row))
      .map(([engine, row]) => [engine, {
        ...row,
        engine,
        models: uniqueStrings(row.models),
        available_models: Array.isArray(row.available_models)
          ? uniqueStrings(row.available_models)
          : undefined,
        efforts: uniqueStrings(row.efforts),
        model_efforts: row.model_efforts && typeof row.model_efforts === 'object'
          ? row.model_efforts
          : {},
      }]),
  );
}

export function normalizeBackendCatalogue(payload) {
  const raw = payload?.backends && typeof payload.backends === 'object'
    ? payload.backends
    : payload;
  return normalizeCatalogueRows(raw);
}

export function normalizeCreationBackendCatalogue(payload) {
  const creation = payload?.creation;
  const hasExplicitCreationCatalogue = creation
    && typeof creation === 'object'
    && !Array.isArray(creation)
    && Object.hasOwn(creation, 'backends');
  if (!hasExplicitCreationCatalogue) return normalizeBackendCatalogue(payload);

  const catalogue = normalizeCatalogueRows(creation.backends);
  if (!Array.isArray(creation.allowed_backends)) return catalogue;
  return Object.fromEntries(uniqueStrings(creation.allowed_backends)
    .filter(engine => Object.hasOwn(catalogue, engine))
    .map(engine => [engine, catalogue[engine]]));
}

export function modelOptionsForBackend(catalogue, engine, fallback = {}, currentModel = '') {
  const row = catalogue?.[engine] || fallback?.[engine] || {};
  const accountModels = row.available_models;
  const models = Array.isArray(accountModels)
    ? accountModels
    : row.models;
  const normalized = uniqueStrings(models);
  if (normalized.length > 0) return normalized;
  if (Array.isArray(accountModels)) return [];
  return uniqueStrings([currentModel]);
}

export function effortOptionsForModel(catalogue, engine, model, fallback = {}, provider = '') {
  const row = catalogue?.[engine] || fallback?.[engine] || {};
  if (engine === 'her-v3' && row.providers && typeof row.providers === 'object') {
    const providers = row.providers;
    const resolvedProviderId = provider
      ? (Object.hasOwn(providers, provider)
        ? provider
        : resolveProviderKey(Object.keys(providers), provider))
      : null;
    const directProvider = resolvedProviderId ? providers[resolvedProviderId] : null;
    const matching = provider
      ? [directProvider].filter(Boolean)
      : Object.values(providers).filter((item) => (
          item?.models?.includes(model) || Object.hasOwn(item?.model_efforts || {}, model)
        ));
    if (matching.length !== 1) return [];
    const selected = matching[0];
    if (selected.available === false || selected.status === 'disabled' || !selected.models?.includes(model)) return [];
    const providerEfforts = selected.model_efforts?.[model];
    return uniqueStrings((Array.isArray(providerEfforts) ? providerEfforts : selected.efforts || [])
      .map(effort => normalizeModelEffort(engine, effort)));
  }
  const modelEfforts = row.model_efforts?.[model];
  return uniqueStrings(Array.isArray(modelEfforts) ? modelEfforts : row.efforts);
}

export function preferredModelForBackend(catalogue, engine, configuredModel, fallback = {}) {
  if (isFixedRoleConfiguredBackend(engine, configuredModel, catalogue || fallback)) {
    return HER_SINGLE_MODEL_SENTINEL;
  }
  const options = modelOptionsForBackend(catalogue, engine, fallback, configuredModel);
  if (configuredModel && options.includes(configuredModel)) return configuredModel;
  const row = catalogue?.[engine] || fallback?.[engine] || {};
  if (configuredModel && row.allow_custom_models === true) return configuredModel;
  if (row.default_model && options.includes(row.default_model)) return row.default_model;
  if (options[0]) return options[0];
  return Array.isArray(row.available_models) ? '' : configuredModel || '';
}

export function backendOptionsForAgent(allowedBackends, currentEngine = '') {
  return uniqueStrings([
    ...(allowedBackends || []).map((backend) => backend?.engine),
    currentEngine,
  ]);
}

export function modelChoicesForAgent(
  catalogue,
  allowedBackends,
  currentEngine = '',
  currentModel = '',
) {
  const effectiveCatalogue = backendCatalogueForAgent(catalogue, allowedBackends);
  const engines = backendOptionsForAgent(allowedBackends, currentEngine);
  return engines.flatMap((engine) => {
    if (isHerV3Backend(engine)) return [];
    if (isFixedRoleConfiguredBackend(engine, '', catalogue)) {
      return [];
    }
    const row = effectiveCatalogue[engine] || {};
    const configuredModels = configuredModelsForBackend(allowedBackends, engine);
    let models = modelOptionsForBackend(effectiveCatalogue, engine, {}, configuredModels[0] || '');

    if (row.allow_custom_models === true && !Array.isArray(row.available_models)) {
      models = uniqueStrings([...models, ...configuredModels]);
    } else if (!Object.hasOwn(catalogue || {}, engine) && !Array.isArray(row.available_models)) {
      models = uniqueStrings([...models, ...configuredModels]);
    }

    if (engine === currentEngine && currentModel
      && (!Array.isArray(row.available_models) || row.available_models.includes(currentModel))) {
      models = uniqueStrings([...models, currentModel]);
    }

    return models
      .filter((model) => !isHerSingleModelSentinel(model))
      .map((model) => ({ engine, model }));
  });
}

export function encodeModelChoice(engine, model, provider = '') {
  if (provider) return JSON.stringify([String(engine || ''), String(provider), String(model || '')]);
  return JSON.stringify([String(engine || ''), String(model || '')]);
}

export function decodeModelChoice(value) {
  try {
    const decoded = JSON.parse(String(value || ''));
    if (Array.isArray(decoded) && decoded.length === 3) {
      const [engine, provider, model] = decoded.map(item => String(item || '').trim());
      return isHerV3Backend(engine) && provider && model ? { engine, provider, model } : null;
    }
    if (!Array.isArray(decoded) || decoded.length !== 2) return null;
    const [engine, model] = decoded.map((item) => String(item || '').trim());
    return engine && model ? { engine, model } : null;
  } catch (_error) {
    return null;
  }
}

export function backendCommandFor(engine, model) {
  const normalizedEngine = String(engine || '').trim();
  if (!normalizedEngine) return '';
  if (isHerV3Backend(normalizedEngine)) return '/backend her-v3';
  const normalizedModel = String(model || '').trim();
  if (normalizedModel && !isHerSingleModelSentinel(normalizedModel)) {
    return `/backend ${normalizedEngine} ${normalizedModel}`;
  }
  return `/backend ${normalizedEngine}`;
}

export function creationModeForBackend(catalogue, engine) {
  const row = catalogue?.[engine] || {};
  const creation = row.creation;
  if (creation && typeof creation === 'object' && !Array.isArray(creation)) {
    return String(creation.mode || 'model').trim();
  }
  // A backend without creation metadata falls back to the ordinary
  // model/effort choice; HER never pretends to be a normal model picker.
  return isHerBackend(engine) ? 'none' : 'model';
}

export function creationBackendOptions(catalogue) {
  return Object.entries(catalogue || {})
    .filter(([engine, row]) => {
      if (row?.available === false || row?.status === 'disabled') return false;
      const creation = row?.creation;
      if (!creation || typeof creation !== 'object' || Array.isArray(creation)) return false;
      const mode = String(creation.mode || '').trim();
      if (mode === 'model') return true;
      if (mode === 'provider_model') return creationProviderOptions(catalogue, engine).length > 0;
      if (mode !== 'effort') return false;
      return effortOptionsForModel(catalogue, engine, '').length > 0;
    })
    .map(([engine]) => engine);
}

export function creationProviderOptions(catalogue, engine) {
  const providers = catalogue?.[engine]?.providers;
  if (!providers || typeof providers !== 'object' || Array.isArray(providers)) return [];
  return Object.entries(providers)
    .filter(([, row]) => row?.available === true && row.status !== 'disabled')
    .map(([id, row]) => ({ ...row, id, models: uniqueStrings(row.models) }))
    .filter((row) => row.models.length > 0);
}

function hasUpperCase(text) {
  return /[A-Z]/.test(String(text || ''));
}

function isPreferredProviderModelChoice(candidate, existing) {
  if (!existing) return true;
  if (candidate.hasExplicitLabel !== existing.hasExplicitLabel) {
    return candidate.hasExplicitLabel;
  }
  const candidateCased = hasUpperCase(candidate.providerLabel);
  const existingCased = hasUpperCase(existing.providerLabel);
  if (candidateCased !== existingCased) return candidateCased;
  return false;
}

// The runtime reports the public engine name (`openai-compatible`) while the
// catalogue keys the same Provider with its adapter suffix
// (`openai-compatible-api`), so a plain string compare renders the current model
// twice. Only these documented aliases are folded; any other Provider keeps its
// own identity, so `acme` and `acme-api` never merge.
const PROVIDER_ALIASES = new Map([
  ['openai-compatible-api', 'openai-compatible'],
  ['deepseek-api', 'deepseek'],
  ['ollama-api', 'ollama'],
  ['hli-api', 'hli'],
  ['openrouter-api', 'openrouter'],
]);

export function providerMatchKey(value) {
  const normalized = String(value || '').trim().toLowerCase();
  return PROVIDER_ALIASES.get(normalized) || normalized;
}

// Resolve a runtime Provider name against the Provider ids configured right here.
// An exact id always wins; the adapter alias is used only when it singles out
// exactly one configured Provider, so two Providers that share an adapter keep
// their own identity and an effort change never lands on the wrong one.
export function resolveProviderKey(candidateIds, provider) {
  const wanted = String(provider || '').trim();
  if (!wanted) return null;
  // Compare case-folded but hand back the caller's own spelling: the catalogue
  // (`providers`) and the configured backend rows are keyed by the exact id, so a
  // lower-cased answer would miss `OpenAI-Compatible-API` and read empty efforts.
  const candidates = (candidateIds || [])
    .map((id) => String(id || '').trim())
    .filter(Boolean);
  const exact = candidates.filter((id) => id.toLowerCase() === wanted.toLowerCase());
  if (exact.length > 0) return exact[0];
  const folded = providerMatchKey(wanted);
  const matches = [...new Set(candidates.filter((id) => providerMatchKey(id) === folded))];
  return matches.length === 1 ? matches[0] : null;
}

/**
 * Do two Provider identifiers name the same Provider? Same rule as
 * `resolveProviderKey`: exact identity first, then the documented `-api` alias -
 * and the alias only counts when it resolves back to the value we already hold,
 * so two separately configured Providers are never treated as one.
 */
export function sameProviderIdentity(actual, expected, authorized = null) {
  const left = String(actual || '').trim();
  const right = String(expected || '').trim();
  if (!left || !right) return false;
  if (left.toLowerCase() === right.toLowerCase()) return true;
  // The documented alias only proves identity when the configured set makes it
  // unambiguous. With both `openai-compatible` and `openai-compatible-api`
  // configured they are two Providers, so selecting either must re-send
  // `/provider` instead of folding into the other.
  if (Array.isArray(authorized)) {
    const pool = [...new Set(authorized.map((id) => String(id || '').trim()).filter(Boolean))];
    if (!pool.length) return false;
    const wanted = providerMatchKey(right);
    const aliases = pool.filter((id) => providerMatchKey(id) === wanted);
    // Two configured ids that fold together are two Providers: folding them
    // would send the change to the wrong one and then claim confirmation.
    if (aliases.length !== 1) return false;
    return providerMatchKey(left) === wanted;
  }
  return resolveProviderKey([left], right) === left;
}

export function findMatchingProviderModelChoice(choices, provider, model, { exact = false, providerIds } = {}) {
  const targetModel = String(model || '').trim().toLowerCase();
  const exactProvider = String(provider || '').trim().toLowerCase();
  if (!exactProvider || !targetModel) return null;
  const list = choices || [];
  const sameModel = (choice) => String(choice?.model || '').trim().toLowerCase() === targetModel;
  const direct = list.find((choice) => (
    String(choice?.provider || '').trim().toLowerCase() === exactProvider && sameModel(choice)
  ));
  if (direct || exact) return direct || null;
  const resolved = resolveProviderKey(providerIds ?? list.map((choice) => choice?.provider), provider);
  if (resolved) {
    const resolvedKey = resolved.toLowerCase();
    return list.find((choice) => (
      String(choice?.provider || '').trim().toLowerCase() === resolvedKey && sameModel(choice)
    )) || null;
  }
  const targetEngineKey = providerMatchKey(provider);
  const engineProviders = new Set(
    list
      .filter((choice) => choice?.providerEngine && providerMatchKey(choice.providerEngine) === targetEngineKey)
      .map((choice) => String(choice?.provider || '').trim().toLowerCase())
      .filter(Boolean),
  );
  if (engineProviders.size !== 1) return null;
  const engineMatches = list.filter((choice) => (
    choice?.providerEngine
    && providerMatchKey(choice.providerEngine) === targetEngineKey
    && sameModel(choice)
  ));
  return engineMatches.length === 1 ? engineMatches[0] : null;
}

export function providerModelChoicesForBackend(catalogue, engine, hubManaged = false) {
  const deduped = new Map();
  for (const provider of creationProviderOptions(catalogue, engine)) {
    const rawLabel = typeof provider.label === 'string' ? provider.label.trim() : '';
    const providerLabel = rawLabel || provider.id;
    const hasExplicitLabel = Boolean(rawLabel && rawLabel !== provider.id);
    const providerEngine = typeof provider.engine === 'string' ? provider.engine.trim() : '';
    for (const model of provider.models) {
      const key = `${String(provider.id || '').trim().toLowerCase()}\u0000${String(model || '').trim().toLowerCase()}`;
      const candidate = {
        choice: {
          engine,
          provider: provider.id,
          model,
          label: `${providerLabel} · ${model}`,
          ...(providerEngine ? { providerEngine } : {}),
        },
        providerLabel,
        hasExplicitLabel,
      };
      const existing = deduped.get(key);
      if (isPreferredProviderModelChoice(candidate, existing)) {
        deduped.set(key, candidate);
      }
    }
  }
  const choices = [...deduped.values()].map(entry => entry.choice);
  if (!hubManaged) return choices;
  // Never use the display title as a wire id. Keep distinct configured
  // providers selectable even when their labels and models are identical.
  const titles = choices.map(({ model }) =>
    model === 'hashi-deepseek-flash' ? 'DeepSeek Flash' : model);
  const collisions = new Set(titles.filter((title, i) => titles.indexOf(title) !== i));
  return choices.map((choice, i) => ({
    ...choice, label: collisions.has(titles[i]) ? titles[i] + ' · ' + choice.provider : titles[i],
  }));
}

export function creationEffortsForBackend(catalogue, engine) {
  if (creationModeForBackend(catalogue, engine) !== 'effort') return [];
  return effortOptionsForModel(catalogue, engine, '');
}

export function defaultCreationEffortForBackend(catalogue, engine) {
  const efforts = creationEffortsForBackend(catalogue, engine);
  const configured = String(catalogue?.[engine]?.default_effort || '').trim();
  if (efforts.includes(configured)) return configured;
  return efforts[0] || '';
}

