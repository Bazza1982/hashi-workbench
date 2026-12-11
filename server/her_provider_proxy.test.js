import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeHerProviderBody,
  sanitizeHerProviderTestBody,
  publicHerProviderListPayload,
  publicHerProviderMutationPayload,
  publicHerProviderTestPayload,
  createHerProviderViaBridge,
  updateHerProviderViaBridge,
  testHerProviderViaBridge,
} from './her_provider_proxy.js';

function jsonResponse(payload, status = 200) {
  return { status, json: async () => payload };
}

test('create bodies are narrowed to the known fields and keep the key as a string', () => {
  const body = sanitizeHerProviderBody({
    name: 'vllm-lab',
    engine: 'openai-compatible-api',
    base_url: 'http://10.0.0.5:8000/v1',
    api_key: 'sk-lab-secret',
    models: ['qwen3-32b'],
    efforts: ['off', 'high'],
    reasoning_style: 'openai_effort',
  }, { requireName: true, requireEngine: true });
  assert.deepEqual(body, {
    name: 'vllm-lab',
    engine: 'openai-compatible-api',
    base_url: 'http://10.0.0.5:8000/v1',
    api_key: 'sk-lab-secret',
    models: ['qwen3-32b'],
    efforts: ['off', 'high'],
    reasoning_style: 'openai_effort',
  });
});

test('unknown fields, bad names and missing required fields are refused', () => {
  assert.equal(sanitizeHerProviderBody({ name: 'ok-name', secret: 'x' }), null);
  assert.equal(sanitizeHerProviderBody({ name: 'Bad Name', engine: 'x' }), null);
  assert.equal(sanitizeHerProviderBody({ engine: 'openai-compatible-api' }, { requireName: true }), null);
  assert.equal(sanitizeHerProviderBody({ name: 'ok-name' }, { requireEngine: true }), null);
  assert.equal(sanitizeHerProviderBody('nope'), null);
});

test('an edit that leaves the key blank carries no api_key field at all', () => {
  const body = sanitizeHerProviderBody({ base_url: 'http://127.0.0.1:11434', api_key: '   ' });
  assert.equal(Object.hasOwn(body, 'api_key'), false);
});

test('list responses drop any credential field upstream might add', () => {
  const payload = publicHerProviderListPayload({
    ok: true,
    providers: [{
      name: 'vllm-lab',
      engine: 'openai-compatible-api',
      base_url: 'http://10.0.0.5:8000/v1',
      models: ['qwen3-32b'],
      secret: 'her-provider-vllm-lab_api_key',
      api_key: 'sk-leaked',
      secret_configured: true,
    }],
    engines: ['openai-compatible-api'],
    reasoning_styles: ['openai_effort'],
    statuses: ['stable'],
  }, 200);
  assert.equal(payload.ok, true);
  assert.equal(payload.providers.length, 1);
  assert.equal(payload.providers[0].secret_configured, true);
  assert.equal(Object.hasOwn(payload.providers[0], 'api_key'), false);
  assert.equal(Object.hasOwn(payload.providers[0], 'secret'), false);
  assert.equal(JSON.stringify(payload).includes('sk-leaked'), false);
});

test('mutation and error responses never carry a key and stay readable', () => {
  const saved = publicHerProviderMutationPayload({
    ok: true,
    created: true,
    provider: { name: 'vllm-lab', engine: 'openai-compatible-api', api_key: 'sk-leaked' },
    requires_worker_restart: true,
  }, 201);
  assert.equal(saved.ok, true);
  assert.equal(saved.provider.secret_configured, false);
  assert.equal(JSON.stringify(saved).includes('sk-leaked'), false);

  const failed = publicHerProviderMutationPayload({ ok: false, error_code: 'config_conflict' }, 409);
  assert.equal(failed.ok, false);
  assert.equal(failed.error_code, 'config_conflict');
  assert.match(failed.error, /Reload/u);
});

test('test responses keep reachability apart from verification and redact keys', () => {
  const partial = publicHerProviderTestPayload({
    ok: false, reachable: true, verified: false,
    error_code: 'provider_not_verified', error: 'no model list', models: [], latency_ms: 12,
  }, 200);
  assert.equal(partial.ok, false);
  assert.equal(partial.reachable, true);
  assert.equal(partial.verified, false);
  assert.equal(partial.error_code, 'provider_not_verified');

  const leaky = publicHerProviderTestPayload({
    ok: false, reachable: false, error: 'auth failed for sk-abcdef123456',
  }, 200);
  assert.equal(leaky.error.includes('sk-abcdef123456'), false);
});

test('bridge calls relay the right method and never put the key in the URL', async () => {
  const calls = [];
  const bridgeRequest = async (path, options) => {
    calls.push({ path, options });
    return jsonResponse({ ok: true, created: true, provider: { name: 'vllm-lab' } }, 201);
  };
  await createHerProviderViaBridge({
    bridgeRequest,
    body: { name: 'vllm-lab', engine: 'openai-compatible-api', api_key: 'sk-lab-secret' },
  });
  assert.equal(calls[0].path, '/api/admin/her-providers');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].path.includes('sk-lab-secret'), false);

  await updateHerProviderViaBridge({ bridgeRequest, name: 'vllm-lab', body: { status: 'disabled' } });
  assert.equal(calls[1].path, '/api/admin/her-providers/vllm-lab');
  assert.equal(calls[1].options.method, 'PATCH');

  await testHerProviderViaBridge({
    bridgeRequest,
    body: { engine: 'openai-compatible-api', base_url: 'http://10.0.0.5:8000/v1', api_key: 'sk-lab-secret' },
  });
  assert.equal(calls[2].path, '/api/admin/her-providers/test');
  assert.equal(calls[2].path.includes('sk-lab-secret'), false);
  assert.equal(JSON.parse(calls[2].options.body).api_key, 'sk-lab-secret');
});

test('the test request needs an engine and a base URL', () => {
  assert.equal(sanitizeHerProviderTestBody({ base_url: 'http://127.0.0.1:11434' }), null);
  assert.equal(sanitizeHerProviderTestBody({ engine: 'ollama-api' }), null);
  assert.deepEqual(
    sanitizeHerProviderTestBody({ engine: 'ollama-api', base_url: 'http://127.0.0.1:11434', name: 'local' }),
    { engine: 'ollama-api', base_url: 'http://127.0.0.1:11434', name: 'local' },
  );
});

test('clearing a stored key is a separate, explicit body', () => {
  assert.deepEqual(sanitizeHerProviderBody({ clear_secret: true }), { clear_secret: true });
  // A blank key still means "keep the stored key"; it is never a clear.
  assert.deepEqual(sanitizeHerProviderBody({ api_key: '' }), {});
  // Ambiguous shapes are refused instead of being guessed at.
  assert.equal(sanitizeHerProviderBody({ clear_secret: true, api_key: 'sk-new' }), null);
  assert.equal(sanitizeHerProviderBody({ clear_secret: 'yes' }), null);
  assert.equal(sanitizeHerProviderBody({ clear_secret: false }), null);
});
