import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHerProviderPayload,
  emptyHerProviderForm,
  herProviderErrorText,
  herProviderFormFromView,
  herProviderTestText,
  mergeDiscoveredModels,
  toggleListValue,
} from './herProviderPolicy.js';

const TEXT = {
  herProvidersFailed: 'failed',
  herProvidersError_config_conflict: 'conflict',
  herProvidersTestVerified: 'Connected. {count} models found.',
  herProvidersTestReachable: 'reachable but unverified',
};

test('a blank API key is omitted so HASHI keeps the stored one', () => {
  const form = { ...emptyHerProviderForm(), name: 'vllm-lab', base_url: 'http://10.0.0.5:8000/v1', api_key: '' };
  const built = buildHerProviderPayload(form, { mode: 'create' });
  assert.equal(built.ok, true);
  assert.equal(built.payload.name, 'vllm-lab');
  assert.equal(Object.hasOwn(built.payload, 'api_key'), false);
});

test('a typed API key is carried, and editing never re-sends the name', () => {
  const form = { ...emptyHerProviderForm(), name: 'vllm-lab', base_url: 'http://x/v1', api_key: '  sk-new  ' };
  const created = buildHerProviderPayload(form, { mode: 'create' });
  assert.equal(created.payload.api_key, 'sk-new');

  const edited = buildHerProviderPayload(form, { mode: 'edit' });
  assert.equal(Object.hasOwn(edited.payload, 'name'), false);
});

test('required fields are named back so the form can mark them', () => {
  const missing = buildHerProviderPayload({ ...emptyHerProviderForm(), name: 'Bad Name', base_url: '' });
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.errors.sort(), ['base_url', 'name']);

  const badDefault = buildHerProviderPayload({
    ...emptyHerProviderForm(),
    name: 'ok-name',
    base_url: 'http://x/v1',
    models: ['a'],
    default_model: 'b',
  });
  assert.equal(badDefault.ok, false);
  assert.deepEqual(badDefault.errors, ['default_model']);
});

test('reasoning tiers are filtered to the known set and must cover the default', () => {
  const built = buildHerProviderPayload({
    ...emptyHerProviderForm(),
    name: 'ok-name',
    base_url: 'http://x/v1',
    efforts: ['off', 'bogus', 'high'],
    default_reasoning: 'high',
    reasoning_style: 'openai_effort',
  });
  assert.equal(built.ok, true);
  assert.deepEqual(built.payload.efforts, ['off', 'high']);
  assert.equal(built.payload.default_reasoning, 'high');
  assert.equal(built.payload.reasoning_style, 'openai_effort');

  const uncovered = buildHerProviderPayload({
    ...emptyHerProviderForm(),
    name: 'ok-name',
    base_url: 'http://x/v1',
    efforts: ['off'],
    default_reasoning: 'high',
  });
  assert.equal(uncovered.ok, false);
  assert.deepEqual(uncovered.errors, ['default_reasoning']);
});

test('editing a provider starts from the stored view and never carries the key', () => {
  const form = herProviderFormFromView({
    name: 'vllm-lab',
    engine: 'openai-compatible-api',
    base_url: 'http://10.0.0.5:8000/v1',
    models: ['qwen3-32b'],
    default_model: 'qwen3-32b',
    efforts: ['off', 'high'],
    secret_configured: true,
  });
  assert.equal(form.api_key, '');
  assert.equal(form.base_url, 'http://10.0.0.5:8000/v1');
  assert.deepEqual(form.models, ['qwen3-32b']);
  assert.equal(Object.hasOwn(form, 'secret_configured'), false);
});

test('discovered models are merged, not replaced', () => {
  assert.deepEqual(mergeDiscoveredModels(['mine'], ['new-1', 'mine', 'new-2']), ['mine', 'new-1', 'new-2']);
  assert.deepEqual(toggleListValue(['off'], 'off'), []);
  assert.deepEqual(toggleListValue(['off'], 'high'), ['off', 'high']);
});

test('error and test text prefer a known code, then the upstream message', () => {
  assert.equal(herProviderErrorText({ error_code: 'config_conflict' }, TEXT), 'conflict');
  assert.equal(herProviderErrorText({ error_code: 'weird', error: 'upstream said no' }, TEXT), 'upstream said no');
  assert.equal(herProviderErrorText({}, TEXT), 'failed');
  assert.equal(herProviderTestText({ ok: true, verified: true, models: ['a', 'b'] }, TEXT), 'Connected. 2 models found.');
  assert.equal(herProviderTestText({ ok: false, reachable: true, verified: false }, TEXT), 'reachable but unverified');
});
