import assert from 'node:assert/strict';
import test from 'node:test';

import { configureReadingConnection, loadReadings, readingSnapshot } from './readingPlayback.js';

test('saved readings reject gateway and sign-in HTML without attempting JSON parsing', async () => {
  configureReadingConnection('connection-a');
  for (const status of [502, 530, 200]) {
    const response = new Response('<!doctype html><title>Sign in</title>', {
      status, headers: { 'content-type': 'text/html; charset=utf-8' },
    });
    response.json = () => assert.fail('An HTML response must not be parsed as JSON');
    await assert.rejects(loadReadings('yun', { fetchImpl: async () => response }), {
      code: 'speech_response_invalid',
    });
  }
  assert.deepEqual(readingSnapshot().entries, []);
});

test('saved readings load valid JSON and preserve structured API errors', async () => {
  configureReadingConnection('connection-b');
  const reading = { id: 'record-1', agent: 'yun', connection_id: 'connection-b' };
  const page = { ok: true, records: [reading], next: 'cursor' };
  assert.deepEqual(await loadReadings('yun', {
    fetchImpl: async () => Response.json(page),
  }), page);
  assert.deepEqual(readingSnapshot().entries, [reading]);

  await assert.rejects(loadReadings('yun', {
    fetchImpl: async () => Response.json({
      ok: false, error_code: 'speech_not_available', error_message: 'Speech unavailable',
    }, { status: 503 }),
  }), { code: 'speech_not_available', message: 'Speech unavailable' });

  await assert.rejects(loadReadings('yun', {
    fetchImpl: async () => new Response('{', { headers: { 'content-type': 'application/json' } }),
  }), { code: 'speech_response_invalid' });
});

test('refreshing page 1 prunes readings swept from the server', async () => {
  configureReadingConnection('connection-ttl');
  const stale = { id: 'record-expired', agent: 'yun', connection_id: 'connection-ttl', state: 'completed', parts: [{}] };
  const fresh = { id: 'record-fresh', agent: 'yun', connection_id: 'connection-ttl', state: 'completed', parts: [{}] };
  await loadReadings('yun', { fetchImpl: async () => Response.json({ ok: true, records: [stale, fresh] }) });
  assert.deepEqual(readingSnapshot().entries.map(r => r.id), ['record-expired', 'record-fresh']);
  await loadReadings('yun', { fetchImpl: async () => Response.json({ ok: true, records: [fresh] }) });
  assert.deepEqual(readingSnapshot().entries.map(r => r.id), ['record-fresh']);
});
