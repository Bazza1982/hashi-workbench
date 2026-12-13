import assert from 'node:assert/strict';
import test from 'node:test';
import { applyRuntimeSelection } from './runtimeSelectionPolicy.js';

/**
 * Minimal stand-in for the runtime: it records commands, mutates the reported
 * configuration, and - like the real `/provider` handler - keeps reporting the
 * configured Provider id even when the command named its documented `-api` alias.
 */
function runtime(initial) {
  const state = { ...initial };
  const commands = [];
  return {
    commands,
    state,
    readConfiguration: async () => ({ ...state }),
    executeCommand: async (command) => {
      commands.push(command);
      const [verb, ...rest] = command.split(' ');
      const value = rest.join(' ');
      if (verb === '/backend') state.engine = value;
      if (verb === '/provider' && value !== 'openai-compatible') state.provider = value;
      if (verb === '/model') state.model = value;
      if (verb === '/effort') state.effort = value;
    },
  };
}

const ALIAS_RUNTIME = {
  engine: 'her-v3', provider: 'openai-compatible-api', model: 'gpt-4o', effort: 'low',
};

test('a uniquely resolvable alias does not re-send the Provider it already serves', async () => {
  const fake = runtime(ALIAS_RUNTIME);
  await applyRuntimeSelection({
    target: { engine: 'her-v3', provider: 'openai-compatible', model: 'gpt-4o', effort: 'low' },
    readConfiguration: fake.readConfiguration,
    executeCommand: fake.executeCommand,
    isCurrent: () => true,
  });
  assert.deepEqual(fake.commands, []);
});

test('a model switch confirms against the alias form the runtime reports', async () => {
  const fake = runtime(ALIAS_RUNTIME);
  await applyRuntimeSelection({
    target: { engine: 'her-v3', provider: 'openai-compatible', model: 'gpt-4o-mini', effort: 'low' },
    readConfiguration: fake.readConfiguration,
    executeCommand: fake.executeCommand,
    isCurrent: () => true,
  });
  assert.deepEqual(fake.commands, ['/model gpt-4o-mini']);
  assert.equal(fake.state.provider, 'openai-compatible-api');
});

test('a mixed-case selection still matches the catalogue spelling', async () => {
  const fake = runtime(ALIAS_RUNTIME);
  await applyRuntimeSelection({
    target: { engine: 'her-v3', provider: 'OpenAI-Compatible-API', model: 'gpt-4o', effort: 'low' },
    readConfiguration: fake.readConfiguration,
    executeCommand: fake.executeCommand,
    isCurrent: () => true,
  });
  assert.deepEqual(fake.commands, []);
});

test('two separately configured Providers are never collapsed into one', async () => {
  const fake = runtime({ ...ALIAS_RUNTIME, provider: 'acme-api' });
  await applyRuntimeSelection({
    target: { engine: 'her-v3', provider: 'acme', model: 'gpt-4o', effort: 'low' },
    readConfiguration: fake.readConfiguration,
    executeCommand: fake.executeCommand,
    isCurrent: () => true,
  });
  assert.deepEqual(fake.commands, ['/provider acme']);
  assert.equal(fake.state.provider, 'acme');
});

test('an effort switch keeps the Provider the runtime actually serves', async () => {
  const fake = runtime(ALIAS_RUNTIME);
  await applyRuntimeSelection({
    target: { engine: 'her-v3', provider: 'openai-compatible', model: 'gpt-4o', effort: 'high' },
    readConfiguration: fake.readConfiguration,
    executeCommand: fake.executeCommand,
    isCurrent: () => true,
  });
  assert.deepEqual(fake.commands, ['/effort high']);
  assert.equal(fake.state.effort, 'high');
});
