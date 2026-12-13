import test from 'node:test';
import assert from 'node:assert/strict';

import {
  dedupeModelChoices,
  findModelChoice,
  providerChoiceKey,
  providerModelChoicesForBackend,
  sameProviderChoice,
} from './modelCataloguePolicy.js';

// The runtime names a Provider by its public engine (`openai-compatible`) while
// the catalogue names the same Provider with the adapter suffix it uses as
// identity (`openai-compatible-api`). Both spellings must resolve to one row.
test('the adapter suffix does not create a second Provider identity', () => {
  assert.equal(providerChoiceKey('openai-compatible'), providerChoiceKey('openai-compatible-api'));
  assert.equal(providerChoiceKey(' OpenAI-Compatible-API '), 'openai-compatible');
  assert.equal(providerChoiceKey(''), '');
  assert.equal(sameProviderChoice('openai-compatible', 'openai-compatible-api'), true);
  assert.equal(sameProviderChoice('ollama', 'openai-compatible-api'), false);
  assert.equal(sameProviderChoice('', ''), false, 'an unnamed Provider never matches');
});

test('the selected model is found through the normalised Provider key', () => {
  const choices = [
    { engine: 'her-v3', provider: 'openai-compatible-api', model: 'gpt-5', label: 'OpenAI-compatible · gpt-5' },
    { engine: 'her-v3', provider: 'ollama', model: 'llama', label: 'Ollama · llama' },
  ];
  assert.equal(findModelChoice(choices, 'gpt-5', 'openai-compatible')?.provider, 'openai-compatible-api');
  assert.equal(findModelChoice(choices, 'llama', 'ollama-api')?.provider, 'ollama');
  assert.equal(findModelChoice(choices, 'gpt-5', 'ollama'), null, 'another Provider is not the answer');
  assert.equal(findModelChoice(choices, '', 'openai-compatible'), null);
  assert.equal(findModelChoice(null, 'gpt-5', 'openai-compatible'), null);
});

test('a Provider listed under both spellings keeps a single row', () => {
  const catalogue = {
    'her-v3': {
      providers: {
        'openai-compatible': { available: true, label: 'OpenAI-compatible', models: ['gpt-5', 'gpt-5-mini'] },
        'openai-compatible-api': { available: true, label: 'OpenAI-compatible', models: ['gpt-5'] },
        ollama: { available: true, label: 'Ollama', models: ['llama'] },
      },
    },
  };
  const choices = providerModelChoicesForBackend(catalogue, 'her-v3');
  assert.equal(choices.length, 4, 'the catalogue itself carries the duplicate');
  const kept = dedupeModelChoices(choices);
  assert.deepEqual(kept.map((choice) => `${choice.provider}:${choice.model}`), [
    'openai-compatible:gpt-5',
    'openai-compatible:gpt-5-mini',
    'ollama:llama',
  ]);
});

test('the normalised match also clears a duplicate that differs only by suffix', () => {
  const choices = [
    { engine: 'her-v3', provider: 'openai-compatible-api', model: 'gpt-5' },
    { engine: 'her-v3', provider: 'ollama', model: 'llama' },
  ];
  assert.notEqual(findModelChoice(choices, 'gpt-5', 'openai-compatible'), null,
    'the runtime spelling still finds the catalogue row, so no placeholder is drawn');
});