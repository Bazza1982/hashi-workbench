import {
  isHerBackend, isHerV3Backend, normalizeModelEffort, sameProviderIdentity,
} from '../chat-panel/modelCataloguePolicy.js';

export function runtimeConfigurationFromAgent(agent = {}, session = {}, configuredFallback = false) {
  const engine = agent.active_backend || agent.activeBackend || agent.engine || session.engine || '';
  const rows = agent.allowedBackends || agent.allowed_backends || [];
  const herV3 = isHerV3Backend(engine);
  const herRow = herV3
    ? rows.find(row => isHerV3Backend(row?.engine)) || rows.find(row => isHerBackend(row?.engine))
    : null;
  const configured = configuredFallback
    ? (herV3 ? herRow : rows.find(row => row?.engine === engine)) || {}
    : {};
  const status = agent.presentation_status || {};
  const effort = Object.hasOwn(status, 'effort') ? status.effort
    : agent.effort ?? session.effort ?? configured.effort;
  // HASHI reports the adapter engine name as the top-level `provider`, so two
  // Providers that share an adapter answer the same string. The explicit
  // configured id rides on the HERv3 allowed_backends row, which the Workbench
  // projection keeps; read it there instead of guessing from the public name.
  const providerId = explicitProviderId(herRow);
  const configuration = {
    engine,
    provider: herV3 ? agent.provider || configured.provider || '' : '',
    model: agent.model || session.model || configured.model || '',
    effort: normalizeModelEffort(engine, effort),
  };
  if (providerId) configuration.provider_id = providerId;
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
  const explicit = explicitProviderId(actual);
  if (explicit) return sameExplicitProviderId(explicit, expected);
  return sameProviderIdentity(actual?.provider, expected, providers);
}

function assertTarget(actual, expected, providers = null) {
  for (const [key, value] of Object.entries(expected)) {
    const normalized = key === 'effort' ? normalizeModelEffort(expected.engine || actual.engine, value) : value;
    const matches = key === 'provider' ? providerMatches(actual, normalized, providers) : actual[key] === normalized;
    if (!matches) throw selectionError('runtime_configuration_not_applied', actual);
  }
  if (isHerV3Backend(actual.engine) && (!(explicitProviderId(actual) || actual.provider) || !actual.model)) {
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
    // A configured id is authoritative. Older readbacks can still resolve a
    // public adapter name through the catalogue's unambiguous alias rule.
    if (selection.provider && !providerMatches(actual, selection.provider, authorizedProviders)) {
      await apply(`/provider ${selection.provider}`, { engine: 'her-v3', provider: selection.provider });
    }
    const provider = selection.provider || explicitProviderId(actual) || actual.provider;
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
