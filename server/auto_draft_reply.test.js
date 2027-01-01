import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import {
  AutoDraftReplyStore,
  buildTranscript,
  createAutoDraftReplyRouter,
  maskApiKey,
  normalizeBaseUrl,
  parseSuggestions,
} from './auto_draft_reply.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'auto-draft-reply-'));
}

function completion(content) {
  return new Response(JSON.stringify({
    choices: [{ message: { role: 'assistant', content } }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

async function withApp({ store, fetchImpl }, run) {
  const app = express();
  app.use('/api/chat/auto-draft-reply', createAutoDraftReplyRouter({ store, fetchImpl }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/chat/auto-draft-reply`;
  try {
    await run(base);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test('the api key is stored server side and only ever answered as a mask', async () => {
  const dir = tempDir();
  const store = new AutoDraftReplyStore({ stateDir: dir });
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return completion('["ok"]');
  };
  await withApp({ store, fetchImpl }, async (base) => {
    const saved = await fetch(`${base}/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        base_url: 'https://api.deepseek.com/v1/',
        model: 'deepseek-chat',
        api_key: 'sk-live-abcdefgh1234',
      }),
    }).then((res) => res.json());
    assert.equal(saved.status, 'on');
    assert.equal(saved.base_url, 'https://api.deepseek.com/v1');
    assert.equal(saved.api_key_masked, '••••1234');
    assert.equal(saved.api_key_configured, true);
    assert.equal(saved.api_key, undefined);
    assert.ok(!JSON.stringify(saved).includes('sk-live-abcdefgh1234'));

    const read = await fetch(`${base}/settings`).then((res) => res.json());
    assert.ok(!JSON.stringify(read).includes('sk-live-abcdefgh1234'));

    // The key on disk is the real one: the mask is a display, not the store.
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'auto-draft-reply.json'), 'utf8'));
    assert.equal(onDisk.api_key, 'sk-live-abcdefgh1234');

    // An empty field means "leave it alone"; the key survives an unrelated save.
    const again = await fetch(`${base}/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false, api_key: '   ' }),
    }).then((res) => res.json());
    assert.equal(again.api_key_masked, '••••1234');
    assert.equal(again.status, 'off');

    // The outbound request carries the key, and never reaches the browser.
    await fetch(`${base}/suggest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: 'agent3', messages: [{ role: 'user', text: 'hi' }] }),
    });
    // enabled is false now, so nothing was sent yet.
    assert.equal(calls.length, 0);
    await fetch(`${base}/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    const suggested = await fetch(`${base}/suggest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: 'agent3', messages: [{ role: 'user', text: 'hi' }] }),
    }).then((res) => res.json());
    assert.equal(suggested.ok, true);
    assert.deepEqual(suggested.suggestions, ['ok']);
    assert.equal(calls[0].url, 'https://api.deepseek.com/v1/chat/completions');
    assert.equal(calls[0].headers.Authorization, 'Bearer sk-live-abcdefgh1234');
    assert.equal(calls[0].body.model, 'deepseek-chat');
  });
});

test('status is unconfigured until the address and model are both set', async () => {
  const store = new AutoDraftReplyStore({ stateDir: tempDir() });
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push({ url, init }); return completion('["继续"]'); };
  await withApp({ store, fetchImpl }, async (base) => {
    assert.equal((await fetch(`${base}/settings`).then((r) => r.json())).status, 'unconfigured');
    const partial = await fetch(`${base}/settings`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, base_url: 'https://x.test/v1' }),
    }).then((r) => r.json());
    assert.equal(partial.status, 'unconfigured');
    assert.equal(partial.configured, false);
    const off = await fetch(`${base}/suggest`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: 'a', messages: [{ role: 'user', text: 'hi' }] }),
    }).then((r) => r.json());
    assert.deepEqual(off, { ok: true, enabled: false, suggestions: [] });

    // A local model needs no key: address and model alone are a working setup,
    // and the outbound request simply carries no Authorization header.
    const local = await fetch(`${base}/settings`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'hashi-compute' }),
    }).then((r) => r.json());
    assert.equal(local.status, 'on');
    assert.equal(local.api_key_configured, false);
    assert.equal(local.api_key_masked, '');
    const ok = await fetch(`${base}/suggest`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: 'a', messages: [{ role: 'user', text: 'hi' }] }),
    }).then((r) => r.json());
    assert.deepEqual(ok.suggestions, ['继续']);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].init.headers.Authorization, undefined);
  });
});

test('a per agent override wins over the global switch', async () => {
  const store = new AutoDraftReplyStore({ stateDir: tempDir() });
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push(JSON.parse(init.body)); return completion('["继续"]'); };
  await withApp({ store, fetchImpl }, async (base) => {
    await fetch(`${base}/settings`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true, base_url: 'http://127.0.0.1:9999/v1', model: 'm', api_key: 'sk-test-12345678',
        agents: { quiet: 'off', loud: 'on' },
      }),
    });
    const ask = (agentId) => fetch(`${base}/suggest`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: agentId, messages: [{ role: 'user', text: 'hi' }] }),
    }).then((r) => r.json());
    assert.equal((await ask('quiet')).enabled, false);
    assert.equal((await ask('other')).enabled, true);
    await fetch(`${base}/settings`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal((await ask('loud')).enabled, true);
    assert.equal((await ask('other')).enabled, false);
    assert.equal(sent.length, 2);
    // "inherit" clears an override instead of storing it.
    const cleared = await fetch(`${base}/settings`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agents: { loud: 'inherit' } }),
    }).then((r) => r.json());
    assert.deepEqual(cleared.agents, { quiet: 'off' });
  });
});

test('suggestions are short, unique, capped at three and never invented', async () => {
  const store = new AutoDraftReplyStore({ stateDir: tempDir() });
  await store.update({
    enabled: true, base_url: 'https://x.test/v1', model: 'm', api_key: 'sk-test-12345678',
  });
  const replies = [
    '["继续下一步", "- 批准开工", "1. 继续下一步", "好"]',
    '继续下一步\n批准开工\n查看日志',
    'not json at all',
    '',
  ];
  for (const reply of replies) {
    const out = parseSuggestions(reply);
    assert.ok(out.length <= 3);
    assert.equal(new Set(out).size, out.length);
    for (const item of out) assert.ok(item.length <= 60);
  }
  assert.deepEqual(parseSuggestions(replies[0]), ['继续下一步', '批准开工', '好']);
  assert.deepEqual(parseSuggestions(replies[1]), ['继续下一步', '批准开工', '查看日志']);
  assert.deepEqual(parseSuggestions(replies[2]), ['not json at all']);
  assert.deepEqual(parseSuggestions(replies[3]), []);
  const long = parseSuggestions(`["${'x'.repeat(200)}"]`);
  assert.equal(long[0].length, 60);
});

test('an upstream failure degrades without leaking an error box to the chat', async () => {
  const store = new AutoDraftReplyStore({ stateDir: tempDir() });
  await store.update({
    enabled: true, base_url: 'https://x.test/v1', model: 'm', api_key: 'sk-test-12345678',
  });
  const failures = [
    async () => new Response('nope', { status: 500 }),
    async () => { throw Object.assign(new Error('boom'), { name: 'TypeError' }); },
    async () => ({ ok: true, json: async () => { throw new Error('not json'); } }),
  ];
  for (const fetchImpl of failures) {
    await withApp({ store, fetchImpl }, async (base) => {
      const response = await fetch(`${base}/suggest`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agent_id: 'a', messages: [{ role: 'user', text: 'hi' }] }),
      });
      assert.equal(response.status, 502);
      const body = await response.json();
      assert.equal(body.ok, false);
      assert.match(body.error_code, /^auto_draft_/);
      assert.equal(body.suggestions, undefined);
    });
  }
});

test('the model endpoint is validated and the transcript is bounded', async () => {
  const store = new AutoDraftReplyStore({ stateDir: tempDir() });
  await withApp({ store, fetchImpl: async () => completion('[]') }, async (base) => {
    for (const baseUrl of ['ftp://x.test', 'https://user:pw@x.test/v1', 'not a url', 'https://x.test/v1?token=1']) {
      const response = await fetch(`${base}/settings`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base_url: baseUrl }),
      });
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error_code, 'auto_draft_base_url_invalid');
    }
    const testResponse = await fetch(`${base}/test`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base_url: 'ftp://x.test/v1', model: 'm' }),
    });
    assert.equal(testResponse.status, 400);
    assert.equal((await testResponse.json()).error_code, 'auto_draft_base_url_invalid');
    const noModel = await fetch(`${base}/test`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base_url: 'https://x.test/v1' }),
    });
    assert.equal(noModel.status, 400);
    assert.equal((await noModel.json()).error_code, 'auto_draft_model_missing');
  });
  assert.equal(normalizeBaseUrl('https://api.deepseek.com/v1/'), 'https://api.deepseek.com/v1');
  assert.equal(normalizeBaseUrl(''), '');
  assert.equal(maskApiKey('short'), '••••');

  const transcript = buildTranscript([
    { role: 'user', text: 'a'.repeat(900) },
    { role: 'assistant', text: 'b'.repeat(900) },
    { role: 'assistant', text: 'transient', activityTransient: true },
    { role: 'system', text: 'ignored' },
    { role: 'user', content: 'last' },
  ]);
  assert.ok(transcript.length <= 1500);
  assert.ok(transcript.endsWith('User: last'));
  assert.ok(!transcript.includes('transient'));
  assert.ok(!transcript.includes('ignored'));
  // Whole turns are preferred: the newest survives, the oldest is what falls off.
  assert.ok(transcript.includes('Assistant: ' + 'b'.repeat(100)));
});

test('test connection answers a single yes or no and reports an unreachable endpoint', async () => {
  const store = new AutoDraftReplyStore({ stateDir: tempDir() });
  const seen = [];
  await withApp({ store, fetchImpl: async (url, init) => { seen.push({ url, init }); return completion('pong'); } }, async (base) => {
    const ok = await fetch(`${base}/test`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat', api_key: 'sk-test-12345678' }),
    }).then((r) => r.json());
    assert.deepEqual(ok, { ok: true });
    assert.equal(seen[0].url, 'https://api.deepseek.com/v1/chat/completions');
  });
  await withApp({ store, fetchImpl: async () => { throw Object.assign(new Error('down'), { name: 'TypeError' }); } }, async (base) => {
    const failed = await fetch(`${base}/test`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' }),
    }).then((r) => r.json());
    assert.deepEqual(failed, { ok: false, error_code: 'auto_draft_unreachable' });
  });
});

test('a corrupt settings file falls back to defaults instead of stopping the server', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'auto-draft-reply.json'), '\u0000\u0000\u0000', 'utf8');
  const events = [];
  const store = new AutoDraftReplyStore({ stateDir: dir, log: (code) => events.push(code) });
  assert.equal(store.settings().status, 'unconfigured');
  assert.deepEqual(events, ['auto_draft_reply_settings_corrupt']);
  assert.ok(fs.readdirSync(dir).some((name) => name.includes('.corrupt-')));
});

test('settings survive a restart and keep the saved override', () => {
  const dir = tempDir();
  const first = new AutoDraftReplyStore({ stateDir: dir });
  first.update({
    enabled: true, base_url: 'http://127.0.0.1:8080/v1', model: 'local-small',
    api_key: 'sk-test-12345678', agents: { agent3: 'off' },
  });
  const second = new AutoDraftReplyStore({ stateDir: dir });
  assert.equal(second.settings().status, 'on');
  assert.equal(second.settings().model, 'local-small');
  assert.deepEqual(second.settings().agents, { agent3: 'off' });
  assert.equal(second.effectiveEnabled('agent3'), false);
  assert.equal(second.effectiveEnabled('agent1'), true);
});
