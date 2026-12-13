import {
  isHerV3Backend, normalizeModelEffort, sameProviderIdentity,
} from '../chat-panel/modelCataloguePolicy.js';

export function runtimeConfigurationFromAgent(agent = {}, session = {}, configuredFallback = false) {
  const engine = agent.active_backend || agent.activeBackend || agent.engine || session.engine || '';
  const configured = configuredFallback
    ? (agent.allowed_backends || agent.allowedBackends || []).find(row => row.engine === engine) || {}
    : {};
  const status = agent.presentation_status || {};
  const effort = Object.hasOwn(status, 'effort') ? status.effort
    : agent.effort ?? session.effort ?? configured.effort;
  return {
    engine,
    provider: isHerV3Backend(engine) ? agent.provider || configured.provider || '' : '',
    model: agent.model || session.model || configured.model || '',
    effort: normalizeModelEffort(engine, effort),
  };
}

function selectionError(code, configuration) {
  return Object.assign(new Error(code), { code, runtimeConfiguration: configuration });
}

function assertTarget(actual, expected) {
  for (const [key, value] of Object.entries(expected)) {
    const normalized = key === 'effort' ? normalizeModelEffort(expected.engine || actual.engine, value) : value;
    if (key === 'provider' && sameProviderIdentity(actual[key], normalized)) continue;
    if (actual[key] !== normalized) throw selectionError('runtime_configuration_not_applied', actual);
  }
  if (isHerV3Backend(actual.engine) && (!actual.provider || !actual.model)) {
    throw selectionError('runtime_configuration_unverified', actual);
  }
}

/** Execute one explicit UI selection; transport acknowledgement is never application proof. */
export async function applyRuntimeSelection({ target, readConfiguration, executeCommand, isCurrent }) {
  if (!isHerV3Backend(target?.engine)) throw selectionError('runtime_selection_invalid');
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
    assertTarget(actual, expected);
  };
  try {
    await read();
    if (actual.engine !== 'her-v3') await apply('/backend her-v3', { engine: 'her-v3' });
    // Same identity rule as the catalogue: exact id first, then the documented
    // `-api` alias. A plain string compare re-sends `/provider` for the unique-alias
    // case and then fails its own read-back with runtime_configuration_not_applied.
    if (target.provider && !sameProviderIdentity(actual.provider, target.provider)) {
      await apply(`/provider ${target.provider}`, { engine: 'her-v3', provider: target.provider });
    }
    const provider = target.provider || actual.provider;
    if (target.model && target.model !== actual.model) {
      await apply(`/model ${target.model}`, { engine: 'her-v3', provider, model: target.model });
    }
    if (Object.hasOwn(target, 'effort') && normalizeModelEffort('her-v3', target.effort) !== actual.effort) {
      await apply(`/effort ${normalizeModelEffort('her-v3', target.effort)}`,
        { engine: 'her-v3', provider, model: target.model || actual.model, effort: target.effort });
    }
    assertTarget(actual, target);
    return { runtimeConfiguration: actual };
  } catch (error) {
    // A write may have succeeded before its response failed. Read once; never retry or roll back an unknown outcome.
    if (isCurrent()) {
      try { await read(); } catch { actual = undefined; }
    } else actual = undefined;
    throw Object.assign(error, { runtimeConfiguration: actual });
  }
}
