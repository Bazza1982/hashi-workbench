import {
  isHerBackend, isHerV3Backend, normalizeModelEffort, sameProviderIdentity,
} from '../chat-panel/modelCataloguePolicy.js';

export function runtimeConfigurationFromAgent(agent = {}, session = {}, configuredFallback = false) {
  const engine = agent.active_backend || agent.activeBackend || agent.engine || session.engine || '';
  const configured = configuredFallback
    ? (agent.allowed_backends || agent.allowedBackends || []).find(row => row.engine === engine) || {}
    : {};
  const status = agent.presentation_status || {};
  const effort = Object.hasOwn(status, 'effort') ? status.effort
    : agent.effort ?? session.effort ?? configured.effort;
  // HASHI reports the adapter engine name as the top-level `provider`, so two
  // Providers that share an adapter answer the same string. The explicit
  // configured id rides on the HERv3 allowed_backends row, which the Workbench
  // projection keeps; read it there instead of guessing from the public name.
  const rows = agent.allowed_backends || agent.allowedBackends || [];
  // The server may project the authorised row as `her-v2` or as `her-v3`; both
  // carry the configured Provider id, and only that id can tell apart two
  // Providers that share one adapter.
  const herRow = isHerV3Backend(engine)
    ? rows.find((row) => row && (isHerBackend(row.engine) || isHerV3Backend(row.engine))) || configured
    : null;
  const providerId = String(herRow?.provider_id || herRow?.providerId || '').trim();
  const configuration = {
    engine,
    provider: isHerV3Backend(engine) ? agent.provider || configured.provider || '' : '',
    model: agent.model || session.model || configured.model || '',
    effort: normalizeModelEffort(engine, effort),
  };
  if (isHerV3Backend(engine) && providerId) configuration.provider_id = providerId;
  return configuration;
}

function selectionError(code, configuration) {
  return Object.assign(new Error(code), { code, runtimeConfiguration: configuration });
}

function explicitProviderId(configuration) {
  return String(configuration?.provider_id || configuration?.providerId || '').trim();
}

function sameExplicitProviderId(left, right) {
  const a = String(left || '').trim().toLowerCase();
  const b = String(right || '').trim().toLowerCase();
  return Boolean(a) && a === b;
}

// A live explicit configured id is authoritative: two Providers that share an
// adapter must never be folded by the alias rule. Old runtimes without the field
// keep the exact-then-unambiguous-alias rule.
function providerMatches(actual, expected, providers) {
  const liveId = explicitProviderId(actual);
  const want = typeof expected === 'string' ? expected.trim() : explicitProviderId(expected);
  if (!want) return !liveId;
  // A live explicit id is authoritative: it may only be confirmed by that same
  // id. The public adapter name never stands in for it, otherwise two Providers
  // sharing one adapter would silently accept each other and `/model` would be
  // applied to the Provider the user did not pick.
  if (liveId) return sameExplicitProviderId(liveId, want) || sameExplicitProviderId(liveId, explicitProviderId(expected));
  // Older runtimes do not echo an id; keep the exact-then-unambiguous-alias rule.
  return sameProviderIdentity(actual?.provider, want, providers);
}

function assertTarget(actual, expected, providers = null) {
  for (const [key, value] of Object.entries(expected)) {
    const normalized = key === 'effort' ? normalizeModelEffort(expected.engine || actual.engine, value) : value;
    if (key === 'provider' && providerMatches(actual, normalized, providers)) continue;
    if (actual[key] !== normalized) throw selectionError('runtime_configuration_not_applied', actual);
  }
  if (isHerV3Backend(actual.engine) && (!actual.provider || !actual.model)) {
    throw selectionError('runtime_configuration_unverified', actual);
  }
}

// Only these fields describe the runtime. A catalogue choice also carries display
// text (`label`, `providerLabel`) that the runtime never echoes back, so comparing
// it reported a correct switch as runtime_configuration_not_applied.
const RUNTIME_TARGET_FIELDS = ['engine', 'provider', 'model', 'effort'];

function runtimeTarget(request) {
  const target = {};
  for (const key of RUNTIME_TARGET_FIELDS) {
    if (request && request[key] !== undefined) target[key] = request[key];
  }
  return target;
}

/** Execute one explicit UI selection; transport acknowledgement is never application proof. */
export async function applyRuntimeSelection({ target, readConfiguration, executeCommand, isCurrent }) {
  // `providers` travels with the selection but is not part of the runtime target:
  // it only tells the Provider identity rule which ids are actually configured.
  const { providers: authorizedProviders = null, ...request } = target || {};
  const selection = runtimeTarget(request);
  if (!isHerV3Backend(selection?.engine)) throw selectionError('runtime_selection_invalid');
  let actual;
  const checkCurrent = () => {
    if (!isCurrent()) throw selectionError('command_menu_connection_changed');
  };
  const read = async () => {
    checkCurrent();
    const configuration = await readConfiguration();
    checkCurrent();
    if (!configuration || typeof configuration.engine !== 'string' || !configuration.engine) {
      throw selectionError('runtime_configuration_unverified');
    }
    actual = configuration;
    return configuration;
  };
  const apply = async (command, expected) => {
    checkCurrent();
    await executeCommand(command);
    checkCurrent();
    await read();
    assertTarget(actual, expected, authorizedProviders);
  };
  try {
    await read();
    if (actual.engine !== 'her-v3') await apply('/backend her-v3', { engine: 'her-v3' });
    // Same identity rule as the catalogue: exact id first, then the documented
    // `-api` alias. A plain string compare re-sends `/provider` for the unique-alias
    // case and then fails its own read-back with runtime_configuration_not_applied.
    if (selection.provider && !providerMatches(actual, selection.provider, authorizedProviders)) {
      await apply(`/provider ${selection.provider}`, { engine: 'her-v3', provider: selection.provider });
    }
    const provider = selection.provider || actual.provider;
    if (selection.model && selection.model !== actual.model) {
      await apply(`/model ${selection.model}`, { engine: 'her-v3', provider, model: selection.model });
    }
    if (Object.hasOwn(selection, 'effort') && normalizeModelEffort('her-v3', selection.effort) !== actual.effort) {
      await apply(`/effort ${normalizeModelEffort('her-v3', selection.effort)}`,
        { engine: 'her-v3', provider, model: selection.model || actual.model, effort: selection.effort });
    }
    assertTarget(actual, selection, authorizedProviders);
    return { runtimeConfiguration: actual };
  } catch (error) {
    // A write may have succeeded before its response failed. Read once; never retry or roll back an unknown outcome.
    if (isCurrent()) {
      try { await read(); } catch { actual = undefined; }
    } else actual = undefined;
    throw Object.assign(error, { runtimeConfiguration: actual });
  }
}
