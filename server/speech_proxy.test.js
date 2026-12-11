import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { handleSpeechProxy, prepareSpeechRequest } from './speech_proxy.js';

const connection = { id: 'hashi2', remote_url: 'https://hashi2.test', enabled: true };

function responseSink() {
  return {
    statusCode: 200,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    set(key, value) { this.headers[key] = value; return this; },
    json(payload) { this.payload = payload; return this; },
  };
}

function request(body = { text: 'Read this', reason: 'say' }) {
  return {
    body,
    params: { agentId: 'arale' },
    headers: {
      'content-type': 'application/json',
      'x-hashi-speech': '1',
      'sec-fetch-site': 'same-origin',
    },
  };
}

function audioPayload(requestId) {
  const audio = Buffer.from('OggS-workbench-test');
  return {
    ok: true,
    content_b64: audio.toString('base64'),
    media_type: 'audio/ogg',
    size_bytes: audio.length,
    sha256: createHash('sha256').update(audio).digest('hex'),
    request_id: requestId,
  };
}

test('speech request derives agent and request identity at the server boundary', () => {
  const prepared = prepareSpeechRequest('arale', {
    text: ' private words ', reason: 'say', source_language: 'ja-JP',
    agent: 'other', request_id: 'forged',
  }, connection);
  assert.deepEqual(prepared.voiceBody, { agent: 'arale' });
  assert.equal(prepared.speechBody.agent, 'arale');
  assert.equal(prepared.speechBody.text, 'private words');
  assert.equal(prepared.speechBody.source_language, 'ja-JP');
  assert.match(prepared.speechBody.request_id, /^workbench-speech-/u);
  assert.notEqual(prepared.speechBody.request_id, 'forged');
});

test('speech request rejects an invalid display language independently from the action', () => {
  assert.throws(
    () => prepareSpeechRequest('arale', {
      text: 'read this', reason: 'say', source_language: '../ja',
    }, connection),
    error => error.code === 'speech_language_invalid',
  );
});

test('a provider answer in MP3 is delivered as MP3, with the frame sync verified', async () => {
  const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64, 0x20)]);
  const res = responseSink();
  await handleSpeechProxy(request(), res, {
    registry: { active: () => connection },
    gateway: { request: async (path, init) => new Response(JSON.stringify({
      ok: true, content_b64: mp3.toString('base64'), media_type: 'audio/mpeg',
      request_id: JSON.parse(init.body).request_id, size_bytes: mp3.length,
      sha256: createHash('sha256').update(mp3).digest('hex'),
    })) },
    joinAudio: async segments => { for await (const part of segments); return { audio: mp3, media_type: 'audio/mpeg', segments: 1 }; },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.media_type, 'audio/mpeg');
});

test('a payload that claims MP3 but carries other bytes is refused', async () => {
  const ogg = Buffer.from('OggS-not-mp3');
  const res = responseSink();
  await handleSpeechProxy(request(), res, {
    registry: { active: () => connection },
    gateway: { request: async (path, init) => new Response(JSON.stringify({
      ok: true, content_b64: ogg.toString('base64'), media_type: 'audio/mpeg',
      request_id: JSON.parse(init.body).request_id, size_bytes: ogg.length,
      sha256: createHash('sha256').update(ogg).digest('hex'),
    })) },
    joinAudio: async () => ({ audio: ogg, media_type: 'audio/mpeg', segments: 1 }),
  });
  assert.equal(res.statusCode, 502);
  assert.equal(res.payload.error_code, 'speech_response_invalid');
});

test('say returns verified Ogg audio using preferences without applying the automatic reply switch', async () => {
  const calls = [];
  const res = responseSink();
  await handleSpeechProxy(request(), res, {
    registry: { active: () => connection },
    gateway: { request: async (path, init, connectionId) => {
      calls.push({ path, body: JSON.parse(init.body), connectionId });
      return new Response(JSON.stringify(audioPayload(JSON.parse(init.body).request_id)));
    } },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.ok, true);
  assert.equal(res.payload.media_type, 'audio/ogg');
  assert.deepEqual(calls.map(call => call.path), ['/api/tui/voice', '/api/tui/speech']);
  assert.equal(calls[0].connectionId, 'hashi2');
  assert.equal(res.headers['Cache-Control'], 'no-store');
});

test('automatic reply follows the Agent voice switch before synthesizing', async () => {
  for (const enabled of [false, true]) {
    const calls = [];
    const res = responseSink();
    await handleSpeechProxy(request({ text: 'Answer', reason: 'voice_reply' }), res, {
      registry: { active: () => connection },
      gateway: { request: async (path, init) => {
        calls.push(path);
        if (path === '/api/tui/voice') return new Response(JSON.stringify({
          ok: true, voice_reply_enabled: enabled, reply_content: 'audio_and_text',
        }));
        const body = JSON.parse(init.body);
        return new Response(JSON.stringify(audioPayload(body.request_id)));
      } },
    });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(calls, enabled ? ['/api/tui/voice', '/api/tui/speech'] : ['/api/tui/voice']);
    assert.equal(Boolean(res.payload.skipped), !enabled);
  }
});

test('cross-site input, malformed audio, and changed connections fail closed', async () => {
  const crossSite = request();
  crossSite.headers['sec-fetch-site'] = 'cross-site';
  let calls = 0;
  const forbidden = responseSink();
  await handleSpeechProxy(crossSite, forbidden, {
    registry: { active: () => connection },
    gateway: { request: async () => { calls += 1; } },
  });
  assert.equal(forbidden.statusCode, 403);
  assert.equal(calls, 0);

  const malformed = responseSink();
  await handleSpeechProxy(request(), malformed, {
    registry: { active: () => connection },
    gateway: { request: async (_path, init) => new Response(JSON.stringify({
      ...audioPayload(JSON.parse(init.body).request_id), content_b64: Buffer.from('not ogg').toString('base64'),
    })) },
  });
  assert.equal(malformed.statusCode, 502);

  let current = connection;
  const changed = responseSink();
  await handleSpeechProxy(request(), changed, {
    registry: { active: () => current },
    gateway: { request: async (_path, init) => {
      current = { ...connection, id: 'hashi3' };
      return new Response(JSON.stringify(audioPayload(JSON.parse(init.body).request_id)));
    } },
  });
  assert.equal(changed.statusCode, 409);
});

test('message read aloud is a manual speech reason and preserves fallback evidence', async () => {
  const res = responseSink();
  const calls = [];
  await handleSpeechProxy(request({ text: 'Read this message', reason: 'message_read_aloud' }), res, {
    registry: { active: () => connection },
    gateway: { request: async (path, init) => {
      calls.push(path);
      const body = JSON.parse(init.body);
      return new Response(JSON.stringify({
        ...audioPayload(body.request_id),
        provider: 'windows',
        fallback_from: 'edge',
        fallback_reason_code: 'tts_protocol_rejected',
        fallback_reason: 'Edge TTS rejected the speech request (HTTP 403).',
        voice_name: 'Microsoft Haruka Desktop',
        language: 'ja',
        language_confidence: 0.99,
        language_scores: { en: 0, zh: 0.01, ja: 0.99 },
        adapted_from_voice: 'zh-CN-XiaoxiaoNeural',
        adaptation_reason: 'selected_voice_language_unsupported',
        notice: 'Edge TTS was unavailable, so HASHI used Windows TTS.',
      }));
    } },
  });

  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls, ['/api/tui/voice', '/api/tui/speech']);
  assert.equal(res.payload.provider, 'windows');
  assert.equal(res.payload.fallback_from, 'edge');
  assert.equal(res.payload.fallback_reason_code, 'tts_protocol_rejected');
  assert.match(res.payload.fallback_reason, /HTTP 403/u);
  assert.equal(res.payload.voice_name, 'Microsoft Haruka Desktop');
  assert.equal(res.payload.language, 'ja');
  assert.equal(res.payload.adapted_from_voice, 'zh-CN-XiaoxiaoNeural');
  assert.match(res.payload.notice, /Windows TTS/u);
});

test('speech proxy preserves bounded useful upstream failure details', async () => {
  const res = responseSink();
  await handleSpeechProxy(request({ text: 'Read this message', reason: 'message_read_aloud' }), res, {
    registry: { active: () => connection },
    gateway: { request: async (route) => route === '/api/tui/voice'
      ? Response.json({ok:true,performance:false}) : new Response(JSON.stringify({
      ok: false,
      code: 'tts_all_providers_failed',
      error: 'Edge TTS rejected the speech request (HTTP 403). Windows TTS fallback failed: no installed voice for language: ja.',
      provider_failures: [
        {
          provider: 'edge',
          code: 'tts_protocol_rejected',
          reason: 'Edge TTS rejected the speech request (HTTP 403).',
        },
        {
          provider: 'windows',
          code: 'tts_voice_unavailable',
          reason: 'Windows TTS has no installed voice for language: ja.',
        },
      ],
    }), { status: 503 }) },
  });

  assert.equal(res.statusCode, 503);
  assert.equal(res.payload.error_code, 'tts_all_providers_failed');
  assert.match(res.payload.error_message, /HTTP 403/u);
  assert.match(res.payload.error_message, /language: ja/u);
  assert.deepEqual(
    res.payload.provider_failures.map((failure) => failure.code),
    ['tts_protocol_rejected', 'tts_voice_unavailable'],
  );
});

test('speech proxy preserves a typed failure even when HASHI returns HTTP 200', async () => {
  const res = responseSink();
  await handleSpeechProxy(request({ text: 'Read this message', reason: 'message_read_aloud' }), res, {
    registry: { active: () => connection },
    gateway: { request: async (route) => route === '/api/tui/voice'
      ? Response.json({ok:true,performance:false}) : new Response(JSON.stringify({
      ok: false,
      code: 'tts_protocol_rejected',
      error: 'Edge TTS rejected the speech request (HTTP 403).',
    })) },
  });

  assert.equal(res.statusCode, 502);
  assert.equal(res.payload.error_code, 'tts_protocol_rejected');
  assert.match(res.payload.error_message, /HTTP 403/u);
});


test('a short reply is joined too, so the MP3 preference covers every length', async () => {
  const ogg = Buffer.from('OggS-short-reply');
  const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(48, 0x20)]);
  const joined = [];
  const res = responseSink();
  await handleSpeechProxy(request({ text: 'Hi', reason: 'voice_reply' }), res, {
    registry: { active: () => connection },
    gateway: { request: async (path, init) => new Response(JSON.stringify(
      path === '/api/tui/voice'
        ? { ok: true, voice_reply_enabled: true, reply_content: 'audio_and_text' }
        : { ok: true, content_b64: ogg.toString('base64'), media_type: 'audio/ogg',
          request_id: JSON.parse(init.body).request_id, size_bytes: ogg.length,
          sha256: createHash('sha256').update(ogg).digest('hex') })) },
    joinAudio: async segments => {
      for await (const part of segments) joined.push(part.length);
      return { audio: mp3, media_type: 'audio/mpeg', segments: 1 };
    },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.media_type, 'audio/mpeg');
  // The 2-character reply reached the joiner, which is where MP3 is chosen.
  assert.deepEqual(joined, [ogg.length]);
});

test('a one-segment reply still arrives when the joiner is unavailable', async () => {
  const ogg = Buffer.from('OggS-short-reply');
  const res = responseSink();
  await handleSpeechProxy(request({ text: 'Hi', reason: 'voice_reply' }), res, {
    registry: { active: () => connection },
    gateway: { request: async (path, init) => new Response(JSON.stringify(
      path === '/api/tui/voice'
        ? { ok: true, voice_reply_enabled: true, reply_content: 'audio_and_text' }
        : { ok: true, content_b64: ogg.toString('base64'), media_type: 'audio/ogg',
          request_id: JSON.parse(init.body).request_id, size_bytes: ogg.length,
          sha256: createHash('sha256').update(ogg).digest('hex') })) },
    joinAudio: async segments => {
      for await (const part of segments);
      throw Object.assign(new Error('speech_audio_join_failed'), { code: 'speech_audio_join_failed' });
    },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.media_type, 'audio/ogg');
  assert.equal(Buffer.from(res.payload.content_b64, 'base64').toString(), 'OggS-short-reply');
});
