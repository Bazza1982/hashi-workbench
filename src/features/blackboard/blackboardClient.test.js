import test from 'node:test';
import assert from 'node:assert/strict';

import { createBlackboardClient } from './blackboardClient.js';

function recorder(payload = { ok: true }) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ legacy_single_file: 'x'.repeat(0), ...payload }),
    };
  };
  return { calls, fetchImpl };
}

test('a list names the instance it sweeps, and stays unnamed when none is given', async () => {
  const { calls, fetchImpl } = recorder({ ok: true, blackboards: [] });
  const client = createBlackboardClient({ fetchImpl });

  await client.list({ instance: 'inst-a' });
  assert.match(calls[0].url, /\/api\/v1\/blackboards\?instance=inst-a$/, 'the sweep pins its instance');

  await client.list();
  assert.match(calls[1].url, /\/api\/v1\/blackboards$/, 'a plain list is unchanged');
});

test('speech names the instance it belongs to, in the query and in the body', async () => {
  const { calls, fetchImpl } = recorder({ ok: true, audio_url: 'http://127.0.0.1:3001/audio/1.wav', duration_ms: 900, voice: 'v' });
  const client = createBlackboardClient({ fetchImpl });
  const result = await client.synthesize('bb_1', { text: 'hello', language: 'en', instance: 'inst-b' });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/api\/v1\/blackboards\/bb_1\/tts\?instance=inst-b$/);
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.instance, 'inst-b');
  assert.equal(body.text, 'hello');
  // The player reads `url`; anything else is an audio field the client never sends.
  assert.equal(result.url, 'http://127.0.0.1:3001/audio/1.wav');
  assert.equal(result.ok, true);
});

