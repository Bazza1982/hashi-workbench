import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HER_SINGLE_MODEL_SENTINEL,
  backendCatalogueForAgent,
  backendCommandFor,
  creationModeForBackend,
  creationBackendOptions,
  creationProviderOptions,
  creationEffortsForBackend,
  defaultCreationEffortForBackend,
  backendOptionsForAgent,
  decodeModelChoice,
  encodeModelChoice,
  providerMatchKey,
  resolveProviderKey,
  sameProviderIdentity,
  effortOptionsForModel,
  findMatchingProviderModelChoice,
  isFixedRoleConfiguredBackend,
  isHerBackend,
  isHerSingleModelSentinel,
  modelChoicesForAgent,
  modelOptionsForBackend,
  normalizeBackendCatalogue,
  normalizeCreationBackendCatalogue,
  preferredModelForBackend,
  providerModelChoicesForBackend,
} from './modelCataloguePolicy.js';

test('HASHI backend catalogue exposes account models and per-model effort', () => {
  const catalogue = normalizeBackendCatalogue({
    backends: {
      'grok-cli': {
        models: ['grok-4.5', 'grok-4.3'],
        available_models: ['grok-4.5', 'grok-4.5'],
        efforts: [],
      },
      'codex-cli': {
        models: ['gpt-5.4', 'gpt-5.3-codex'],
        default_model: 'gpt-5.4',
        efforts: ['low', 'high'],
        model_efforts: { 'gpt-5.4': ['medium', 'high'] },
      },
    },
  });

  assert.deepEqual(modelOptionsForBackend(catalogue, 'grok-cli'), ['grok-4.5']);
  assert.equal(preferredModelForBackend(catalogue, 'codex-cli', ''), 'gpt-5.4');
  assert.deepEqual(
    effortOptionsForModel(catalogue, 'codex-cli', 'gpt-5.4'),
    ['medium', 'high'],
  );
});

test('HER v3 effort options follow the selected provider and model', () => {
  const catalogue = normalizeBackendCatalogue({
    backends: {
      'her-v3': {
        models: [],
        efforts: [],
        providers: {
          'deepseek-api': {
            models: ['deepseek-flash'],
            model_efforts: { 'deepseek-flash': ['off', 'high', 'max'] },
          },
          'other-api': {
            models: ['deepseek-flash'],
            model_efforts: { 'deepseek-flash': ['off'] },
          },
        },
      },
    },
  });

  assert.deepEqual(
    effortOptionsForModel(catalogue, 'her-v3', 'deepseek-flash', {}, 'deepseek-api'),
    ['off', 'high', 'max'],
  );
  assert.deepEqual(
    effortOptionsForModel(catalogue, 'her-v3', 'deepseek-flash', {}, 'other-api'),
    ['off'],
  );
  assert.deepEqual(effortOptionsForModel(catalogue, 'her-v3', 'deepseek-flash'), []);
});

test('Agent Provider choices remain isolated when grants are absent, revoked, or unavailable', () => {
  const global = { 'her-v3': { providers: {
    shared: { available: true, models: ['global-only'], model_efforts: { 'global-only': ['high'] } },
  } } };
  const allowed = [{ engine: 'her-v3', providers: {
    shared: { available: true, models: ['agent-only'], model_efforts: { 'agent-only': [] } },
    unavailable: { available: false, models: ['denied'], model_efforts: { denied: ['high'] } },
    disabled: { available: true, status: 'disabled', models: ['disabled'] },
  } }];
  const effective = backendCatalogueForAgent(global, allowed);
  assert.deepEqual(providerModelChoicesForBackend(effective, 'her-v3').map(item => item.model), ['agent-only']);
  assert.deepEqual(effortOptionsForModel(effective, 'her-v3', 'agent-only', {}, 'shared'), []);
  assert.deepEqual(effortOptionsForModel(effective, 'her-v3', 'global-only', {}, 'shared'), []);
  assert.deepEqual(effortOptionsForModel(effective, 'her-v3', 'denied', {}, 'unavailable'), []);
  for (const revoked of [[], [{ engine: 'her-v3' }], [{ engine: 'her-v3', providers: {} }]]) {
    assert.deepEqual(providerModelChoicesForBackend(backendCatalogueForAgent(global, revoked), 'her-v3'), []);
  }
  assert.deepEqual(global['her-v3'].providers.shared.models, ['global-only']);
});

test('agent model choices include HASHI opt-ins before selection and stay Agent-scoped', () => {
  const catalogue = normalizeBackendCatalogue({
    backends: {
      'codex-cli': {
        models: ['gpt-5.6-sol', 'gpt-5.6-luna'],
        default_model: 'gpt-5.6-sol',
      },
      'her': {
        models: ['hashi_gateway:grok-4.3'],
        allow_custom_models: true,
      },
    },
  });
  const allowed = [
    {
      engine: 'codex-cli', model: 'gpt-5.6-luna',
      models: ['gpt-5.6-luna', 'agent-codex-model', ' agent-codex-model '],
      default_model: 'agent-codex-default',
    },
    { engine: 'her', model: 'deepseek:deepseek-v4-flash' },
  ];

  assert.deepEqual(backendOptionsForAgent(allowed, 'codex-cli'), ['codex-cli', 'her']);
  assert.deepEqual(modelChoicesForAgent(
    catalogue,
    allowed,
    'codex-cli',
    'gpt-5.6-luna',
  ), [
    { engine: 'codex-cli', model: 'gpt-5.6-sol' },
    { engine: 'codex-cli', model: 'gpt-5.6-luna' },
    { engine: 'codex-cli', model: 'agent-codex-model' },
    { engine: 'codex-cli', model: 'agent-codex-default' },
    { engine: 'her', model: 'hashi_gateway:grok-4.3' },
    { engine: 'her', model: 'deepseek:deepseek-v4-flash' },
  ]);
  assert.equal(
    preferredModelForBackend(catalogue, 'her', 'deepseek:deepseek-v4-flash'),
    'deepseek:deepseek-v4-flash',
  );
  assert.deepEqual(modelChoicesForAgent(
    catalogue,
    [{ engine: 'codex-cli', model: 'gpt-5.6-luna' }],
    'codex-cli',
    'gpt-5.6-luna',
  ), [
    { engine: 'codex-cli', model: 'gpt-5.6-sol' },
    { engine: 'codex-cli', model: 'gpt-5.6-luna' },
  ]);
});

test('model choice identity preserves the backend for two-way selection', () => {
  const encoded = encodeModelChoice('her', 'deepseek:deepseek-v4-flash');
  assert.deepEqual(decodeModelChoice(encoded), {
    engine: 'her',
    model: 'deepseek:deepseek-v4-flash',
  });
  assert.equal(decodeModelChoice('not-json'), null);
});

test('model policy keeps the configured model when HASHI catalogue is temporarily unavailable', () => {
  assert.deepEqual(modelOptionsForBackend({}, 'future-cli', {}, 'future-model'), ['future-model']);
  assert.equal(
    preferredModelForBackend({}, 'future-cli', 'future-model', {}),
    'future-model',
  );
  assert.deepEqual(normalizeBackendCatalogue(null), {});
});

test('an explicitly empty account model list fails closed', () => {
  const catalogue = normalizeBackendCatalogue({
    backends: {
      'grok-cli': {
        models: ['grok-4.5'],
        available_models: [],
        default_model: 'grok-4.5',
      },
    },
  });
  assert.deepEqual(modelOptionsForBackend(catalogue, 'grok-cli', {}, 'grok-4.5'), []);
  assert.equal(preferredModelForBackend(catalogue, 'grok-cli', 'grok-4.5'), '');
  const effective = backendCatalogueForAgent(catalogue, [{
    engine: 'grok-cli', model: 'grok-4.5', models: ['agent-model'],
  }]);
  assert.deepEqual(modelOptionsForBackend(effective, 'grok-cli'), []);
  assert.deepEqual(modelChoicesForAgent(effective, [{ engine: 'grok-cli', model: 'agent-model' }]), []);
});

test('her-v2 internal sentinel is recognized and excluded from model choices', () => {
  assert.equal(isHerSingleModelSentinel('role-configured'), true);
  assert.equal(isHerSingleModelSentinel('gpt-5.4'), false);
  assert.equal(isHerBackend('her-v2'), true);
  assert.equal(isHerBackend('her-v2  '), true);
  assert.equal(isHerBackend('codex-cli'), false);
  assert.equal(isFixedRoleConfiguredBackend('her-v2'), true);
  assert.equal(isFixedRoleConfiguredBackend('codex-cli'), false);
  assert.equal(isFixedRoleConfiguredBackend('codex-cli', 'role-configured'), true);

  const catalogue = normalizeBackendCatalogue({
    backends: {
      'her-v2': {
        models: ['role-configured'],
        default_model: 'role-configured',
      },
      'codex-cli': {
        models: ['gpt-5.4'],
        default_model: 'gpt-5.4',
      },
    },
  });

  assert.deepEqual(
    modelChoicesForAgent(
      catalogue,
      [{ engine: 'her-v2', model: 'role-configured' }],
      'her-v2',
      'role-configured',
    ),
    [],
  );
  assert.deepEqual(
    modelChoicesForAgent(
      catalogue,
      [
        { engine: 'her-v2', model: 'role-configured' },
        { engine: 'codex-cli', model: 'gpt-5.4' },
      ],
      'her-v2',
      'role-configured',
    ),
    [{ engine: 'codex-cli', model: 'gpt-5.4' }],
  );
  assert.equal(
    preferredModelForBackend(catalogue, 'her-v2', 'role-configured'),
    'role-configured',
  );
  assert.equal(
    preferredModelForBackend(catalogue, 'her-v2', ''),
    'role-configured',
  );
  assert.equal(
    preferredModelForBackend({}, 'her-v2', ''),
    'role-configured',
  );
});

test('backend command omits the her-v2 sentinel but keeps ordinary engine/model pairs', () => {
  assert.equal(backendCommandFor('her-v2', 'role-configured'), '/backend her-v2');
  assert.equal(backendCommandFor('codex-cli', 'gpt-5.4'), '/backend codex-cli gpt-5.4');
  assert.equal(backendCommandFor('', 'gpt-5.4'), '');
});

test('creation metadata preserves FC effort identifiers from the catalogue', () => {
  const catalogue = normalizeBackendCatalogue({
    backends: {
      'her-v2': {
        models: ['role-configured'],
        default_model: 'role-configured',
        efforts: ['zero', 'low', 'medium'],
        default_effort: 'medium',
        creation: {
          mode: 'effort',
        },
      },
      'codex-cli': { models: ['gpt-5.6-sol'], default_model: 'gpt-5.6-sol', efforts: ['medium'] },
    },
  });
  assert.equal(creationModeForBackend(catalogue, 'her-v2'), 'effort');
  assert.equal(creationModeForBackend(catalogue, 'codex-cli'), 'model');
  assert.equal(creationModeForBackend(catalogue, 'unknown'), 'model');
  assert.deepEqual(creationEffortsForBackend(catalogue, 'her-v2'), ['zero', 'low', 'medium']);
  assert.equal(defaultCreationEffortForBackend(catalogue, 'her-v2'), 'medium');
  assert.deepEqual(creationEffortsForBackend(catalogue, 'codex-cli'), []);
  assert.equal(defaultCreationEffortForBackend(catalogue, 'codex-cli'), '');
});

test('creation helpers stay safe on schema v1 catalogues without creation metadata', () => {
  const catalogue = normalizeBackendCatalogue({
    backends: {
      'her-v2': { models: ['role-configured'], default_model: 'role-configured' },
      'codex-cli': { models: ['gpt-5.6-sol'] },
    },
  });
  assert.equal(creationModeForBackend(catalogue, 'her-v2'), 'none');
  assert.equal(creationModeForBackend(catalogue, 'codex-cli'), 'model');
  assert.deepEqual(creationEffortsForBackend(catalogue, 'her-v2'), []);
  assert.equal(defaultCreationEffortForBackend(catalogue, 'her-v2'), '');
  assert.deepEqual(creationBackendOptions(catalogue), []);
});

test('agent creation uses the selected instance creation catalogue without changing runtime choices', () => {
  const payload = {
    backends: {
      'ollama-api': {
        models: ['runtime-model'],
        creation: { mode: 'model' },
      },
      'her-v3': {
        creation: { mode: 'provider_model' },
        providers: {},
      },
    },
    creation: {
      allowed_backends: ['codex-cli', 'her-v3', 'unavailable'],
      backends: {
        'codex-cli': {
          available: true,
          models: ['gpt-6-astra'],
          creation: { mode: 'model' },
        },
        'her-v3': {
          available: true,
          creation: { mode: 'provider_model' },
          providers: {
            'ollama-api': {
              available: true,
              models: ['remote-model'],
              model_efforts: { 'remote-model': ['off', 'high'] },
            },
          },
        },
        unavailable: {
          available: false,
          models: ['disabled-model'],
          creation: { mode: 'model' },
        },
        ignored: {
          available: true,
          models: ['not-allowed'],
          creation: { mode: 'model' },
        },
      },
    },
  };

  const runtimeCatalogue = normalizeBackendCatalogue(payload);
  const creationCatalogue = normalizeCreationBackendCatalogue(payload);

  assert.deepEqual(Object.keys(runtimeCatalogue), ['ollama-api', 'her-v3']);
  assert.deepEqual(creationBackendOptions(creationCatalogue), ['codex-cli', 'her-v3']);
  assert.deepEqual(
    creationProviderOptions(creationCatalogue, 'her-v3').map(row => ({ id: row.id, models: row.models })),
    [{ id: 'ollama-api', models: ['remote-model'] }],
  );
});

test('agent creation is exposed only by explicit backend capability metadata', () => {
  const catalogue = normalizeBackendCatalogue({
    backends: {
      'her-v2': {
        efforts: ['zero', 'low', 'medium'],
        creation: {
          mode: 'effort',
        },
      },
      'codex-cli': { creation: { mode: 'model' } },
      legacy: { models: ['old-model'] },
      disabled: { creation: { mode: 'none' } },
      malformed: { creation: { mode: 'effort' }, efforts: [] },
    },
  });
  assert.deepEqual(creationBackendOptions(catalogue), ['her-v2', 'codex-cli']);
});

test('HERV3 creation projects only available provider/model choices and their exact effort', () => {
  const catalogue = normalizeBackendCatalogue({ backends: {
    'her-v3': { creation: { mode: 'provider_model' }, providers: {
      'provider-a': { available: true, models: ['shared-model'], model_efforts: { 'shared-model': ['off', 'high'] } },
      'provider-b': { available: true, models: ['shared-model'], model_efforts: { 'shared-model': ['low'] } },
      disabled: { available: false, models: ['unusable'] },
    } },
  } });
  assert.deepEqual(creationBackendOptions(catalogue), ['her-v3']);
  assert.deepEqual(creationProviderOptions(catalogue, 'her-v3').map(row => row.id), ['provider-a', 'provider-b']);
  assert.deepEqual(effortOptionsForModel(catalogue, 'her-v3', 'shared-model', {}, 'provider-a'), ['off', 'high']);
  assert.deepEqual(effortOptionsForModel(catalogue, 'her-v3', 'shared-model', {}, 'provider-b'), ['low']);
  assert.deepEqual(effortOptionsForModel(catalogue, 'her-v3', 'shared-model'), []);
});

test('creation helpers tolerate malformed creation metadata', () => {
  const catalogue = normalizeBackendCatalogue({
    backends: {
      'her-v2': {
        models: ['role-configured'],
        efforts: [null, 'low', 'low', ''],
        default_effort: 'missing',
        creation: { mode: 'effort' },
      },
    },
  });
  assert.deepEqual(creationEffortsForBackend(catalogue, 'her-v2'), ['low']);
  assert.equal(defaultCreationEffortForBackend(catalogue, 'her-v2'), 'low');
});

test('Agent model choices inherit the catalogue unless HASHI supplies an explicit restriction', () => {
  const catalogue = { 'codex-cli': { models: ['existing', 'new-model'] } };
  const backend = { engine: 'codex-cli', model: 'existing', models: ['instance-preview'] };
  assert.deepEqual(modelChoicesForAgent(catalogue, [backend], 'codex-cli', 'existing'), [
    { engine: 'codex-cli', model: 'existing' },
    { engine: 'codex-cli', model: 'new-model' },
    { engine: 'codex-cli', model: 'instance-preview' },
  ]);
  assert.deepEqual(modelChoicesForAgent(catalogue,
    [{ ...backend, available_models: ['new-model'] }], 'codex-cli', 'existing'), [
    { engine: 'codex-cli', model: 'new-model' },
  ]);
  assert.deepEqual(modelChoicesForAgent(catalogue,
    [{ ...backend, available_models: [] }], 'codex-cli', 'existing'), []);
});

test('HERV3 model dropdown deduplicates case-variant providers and matches selected value case-insensitively', () => {
  const lowerFirst = normalizeBackendCatalogue({
    backends: {
      'her-v3': {
        creation: { mode: 'provider_model' },
        providers: {
          'openai-compatible': {
            available: true,
            models: ['hashi-deepseek-flash'],
            model_efforts: { 'hashi-deepseek-flash': ['off', 'medium'] },
          },
          'OpenAI-compatible': {
            available: true,
            label: 'OpenAI-compatible',
            models: ['hashi-deepseek-flash'],
            model_efforts: { 'hashi-deepseek-flash': ['off', 'medium'] },
          },
        },
      },
    },
  });

  const choices = providerModelChoicesForBackend(lowerFirst, 'her-v3');
  assert.equal(choices.length, 1);
  assert.deepEqual(choices[0], {
    engine: 'her-v3',
    provider: 'OpenAI-compatible',
    model: 'hashi-deepseek-flash',
    label: 'OpenAI-compatible · hashi-deepseek-flash',
  });

  const upperFirst = normalizeBackendCatalogue({
    backends: {
      'her-v3': {
        creation: { mode: 'provider_model' },
        providers: {
          'OpenAI-compatible': {
            available: true,
            label: 'OpenAI-compatible',
            models: ['hashi-deepseek-flash'],
          },
          'openai-compatible': {
            available: true,
            models: ['hashi-deepseek-flash'],
          },
        },
      },
    },
  });
  const upperFirstChoices = providerModelChoicesForBackend(upperFirst, 'her-v3');
  assert.equal(upperFirstChoices.length, 1);
  assert.equal(upperFirstChoices[0].label, 'OpenAI-compatible · hashi-deepseek-flash');

  // Selected value with lowercase provider id still matches the single canonical choice.
  const matched = findMatchingProviderModelChoice(choices, 'openai-compatible', 'hashi-deepseek-flash');
  assert.equal(matched?.provider, 'OpenAI-compatible');
  assert.equal(matched?.model, 'hashi-deepseek-flash');

  // Effort lookup also tolerates case differences in the provider key.
  assert.deepEqual(
    effortOptionsForModel(lowerFirst, 'her-v3', 'hashi-deepseek-flash', {}, 'OPENAI-COMPATIBLE'),
    ['off', 'medium'],
  );
});


test('the adapter suffix is the same Provider when matching the current model', () => {
  const choices = [
    { provider: 'OpenAI-compatible', model: 'm-1', providerLabel: 'OpenAI-compatible' },
  ];
  // The runtime reports the public name while the catalogue keys the adapter name.
  assert.equal(providerMatchKey('openai-compatible-api'), 'openai-compatible');
  assert.equal(providerMatchKey('OpenAI-Compatible-API'), 'openai-compatible');
  assert.equal(findMatchingProviderModelChoice(choices, 'openai-compatible-api', 'm-1')?.model, 'm-1');
  assert.equal(findMatchingProviderModelChoice(choices, 'openai-compatible', 'm-1')?.model, 'm-1');
});

test('the adapter suffix is the same Provider when reading effort options', () => {
  const catalogue = {
    'her-v3': {
      providers: {
        'openai-compatible-api': {
          available: true,
          models: ['m-1'],
          model_efforts: { 'm-1': ['off', 'medium'] },
        },
      },
    },
  };
  assert.deepEqual(effortOptionsForModel(catalogue, 'her-v3', 'm-1', {}, 'openai-compatible'), ['off', 'medium']);
  assert.deepEqual(effortOptionsForModel(catalogue, 'her-v3', 'm-1', {}, 'OpenAI-Compatible-API'), ['off', 'medium']);
});

test('two Providers that differ only by the adapter suffix keep their own identity', () => {
  const catalogue = {
    'her-v3': {
      providers: {
        'openai-compatible': { label: 'OpenAI-compatible', available: true, models: ['m-1'] },
        'openai-compatible-api': { label: 'OpenAI Compatible API', available: true, models: ['m-1'] },
      },
    },
  };
  const rows = providerModelChoicesForBackend(catalogue, 'her-v3');
  assert.deepEqual(rows.map(row => row.provider).sort(), ['openai-compatible', 'openai-compatible-api']);
});

test('the adapter alias resolves a runtime name only when one Provider matches', () => {
  const catalogue = {
    'her-v3': {
      providers: {
        'openai-compatible-api': { label: 'OpenAI Compatible API', available: true, models: ['m-1'] },
      },
    },
  };
  const rows = providerModelChoicesForBackend(catalogue, 'her-v3');
  assert.equal(rows.length, 1);
  const choice = findMatchingProviderModelChoice(rows, 'openai-compatible', 'm-1');
  assert.equal(choice?.provider, 'openai-compatible-api');
});

test('the matched row and its effort list belong to the same configured Provider', () => {
  const catalogue = {
    'her-v3': {
      providers: {
        'openai-compatible': { label: 'A', available: true, models: ['m-1'], model_efforts: { 'm-1': ['low'] } },
        'openai-compatible-api': { label: 'B', available: true, models: ['m-1'], model_efforts: { 'm-1': ['high'] } },
      },
    },
  };
  const rows = providerModelChoicesForBackend(catalogue, 'her-v3');
  for (const [runtimeName, expected] of [['openai-compatible', 'low'], ['openai-compatible-api', 'high']]) {
    const choice = findMatchingProviderModelChoice(rows, runtimeName, 'm-1');
    assert.equal(choice?.provider, runtimeName);
    assert.deepEqual(effortOptionsForModel(catalogue, 'her-v3', 'm-1', {}, runtimeName), [expected]);
  }
});

test('a custom Provider never merges with its own -api neighbour', () => {
  const catalogue = {
    'her-v3': {
      providers: {
        acme: { label: 'Acme', available: true, models: ['m-1'] },
        'acme-api': { label: 'Acme API', available: true, models: ['m-1'] },
      },
    },
  };
  assert.equal(providerMatchKey('acme-api'), 'acme-api');
  assert.equal(providerMatchKey('compute-b'), 'compute-b');
  assert.equal(providerModelChoicesForBackend(catalogue, 'her-v3').length, 2);
  const choices = [{ provider: 'Acme API', model: 'm-1', providerLabel: 'Acme API' }];
  assert.equal(findMatchingProviderModelChoice(choices, 'acme', 'm-1'), null);
  assert.deepEqual(effortOptionsForModel(
    { 'her-v3': { providers: { 'acme-api': { available: true, models: ['m-1'], model_efforts: { 'm-1': ['off'] } } } } },
    'her-v3', 'm-1', {}, 'acme',
  ), []);
});

test('a mixed-case catalogue key resolves back to the caller spelling', () => {
  // The guest catalogue can key a Provider as `OpenAI-Compatible-API` while the
  // runtime selection says `openai-compatible`. Comparing case-folded is right, but
  // the answer must stay in the catalogue's own spelling or `providers[answer]`
  // misses and the effort list comes back empty.
  assert.equal(resolveProviderKey(['OpenAI-Compatible-API'], 'openai-compatible'), 'OpenAI-Compatible-API');
  assert.equal(resolveProviderKey(['OpenAI-Compatible-API'], 'openai-compatible-api'), 'OpenAI-Compatible-API');

  const catalogue = {
    'her-v3': {
      providers: {
        'OpenAI-Compatible-API': {
          models: ['gpt-4o'],
          model_efforts: { 'gpt-4o': ['low', 'high'] },
        },
      },
    },
  };
  assert.deepEqual(
    effortOptionsForModel(catalogue, 'her-v3', 'gpt-4o', {}, 'openai-compatible'),
    ['low', 'high'],
  );
  assert.deepEqual(
    effortOptionsForModel(catalogue, 'her-v3', 'gpt-4o', {}, 'openai-compatible-api'),
    ['low', 'high'],
  );
});

test('a disabled configured Provider does not borrow an available alias choice', () => {
  const choices = [{ provider: 'openai-compatible', model: 'm-1' }];
  const providerIds = ['openai-compatible', 'openai-compatible-api'];
  assert.equal(findMatchingProviderModelChoice(choices, 'openai-compatible-api', 'm-1', { providerIds }), null);
  assert.equal(findMatchingProviderModelChoice(choices, 'openai-compatible-api', 'm-1', { exact: true }), null);
  assert.equal(findMatchingProviderModelChoice(choices, 'OPENAI-COMPATIBLE', 'm-1', { exact: true }), choices[0]);
});

test('two identifiers name one Provider only through the documented alias', () => {
  assert.equal(sameProviderIdentity('openai-compatible', 'openai-compatible-api'), true);
  assert.equal(sameProviderIdentity('OpenAI-Compatible-API', 'openai-compatible'), true);
  assert.equal(sameProviderIdentity('acme', 'acme-api'), false);
  assert.equal(sameProviderIdentity('openai-compatible', 'openrouter-api'), false);
  assert.equal(sameProviderIdentity('', 'openai-compatible'), false);
});

test('a uniquely named HERV3 Provider matches when runtime reports its adapter engine', () => {
  const catalogue = normalizeBackendCatalogue({
    backends: {
      'her-v3': {
        creation: { mode: 'provider_model' },
        providers: {
          'hub-gateway': {
            available: true,
            engine: 'openai-compatible',
            label: 'OpenAI-compatible',
            models: ['hashi-deepseek-flash'],
            model_efforts: { 'hashi-deepseek-flash': ['off', 'medium'] },
          },
        },
      },
    },
  });

  const choices = providerModelChoicesForBackend(catalogue, 'her-v3');
  assert.equal(choices.length, 1);
  assert.equal(choices[0].provider, 'hub-gateway');
  assert.equal(choices[0].providerEngine, 'openai-compatible');
  assert.equal(choices[0].label, 'OpenAI-compatible · hashi-deepseek-flash');

  const matched = findMatchingProviderModelChoice(choices, 'openai-compatible', 'hashi-deepseek-flash', {
    providerIds: ['hub-gateway'],
  });
  assert.equal(matched?.provider, 'hub-gateway');
  assert.equal(matched?.model, 'hashi-deepseek-flash');
  assert.deepEqual(
    effortOptionsForModel(catalogue, 'her-v3', matched.model, {}, matched.provider),
    ['off', 'medium'],
  );

  // Explicit provider_id mismatches (exact: true) still fail closed.
  assert.equal(
    findMatchingProviderModelChoice(choices, 'openai-compatible', 'hashi-deepseek-flash', {
      exact: true,
      providerIds: ['hub-gateway'],
    }),
    null,
  );
});

test('two named HERV3 Providers sharing an adapter engine never ambiguously match by engine name', () => {
  const catalogue = normalizeBackendCatalogue({
    backends: {
      'her-v3': {
        creation: { mode: 'provider_model' },
        providers: {
          'hub-gateway-a': {
            available: true,
            engine: 'openai-compatible',
            label: 'Gateway A',
            models: ['hashi-deepseek-flash'],
          },
          'hub-gateway-b': {
            available: true,
            engine: 'openai-compatible',
            label: 'Gateway B',
            models: ['hashi-deepseek-flash'],
          },
        },
      },
    },
  });

  const choices = providerModelChoicesForBackend(catalogue, 'her-v3');
  assert.equal(choices.length, 2);
  assert.equal(
    findMatchingProviderModelChoice(choices, 'openai-compatible', 'hashi-deepseek-flash', {
      providerIds: ['hub-gateway-a', 'hub-gateway-b'],
    }),
    null,
  );
  // Exact match on either named Provider id still succeeds.
  assert.equal(
    findMatchingProviderModelChoice(choices, 'hub-gateway-b', 'hashi-deepseek-flash', {
      providerIds: ['hub-gateway-a', 'hub-gateway-b'],
    })?.provider,
    'hub-gateway-b',
  );
});
