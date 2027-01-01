import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import debugLogging from '../debug_log.cjs';
import {
  AutoDraftReplyStore,
  buildTranscript,
  createAutoDraftReplyRouter,
  maskApiKey,
  normalizeBaseUrl,
  parseSuggestions,
} from './auto_draft_reply.js';

const { createWorkbenchDebugLogger } = debugLogging;

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'auto-draft-reply-'));
}

function completion(content) {
  return new Response(JSON.stringify({
    choices: [{ message: { role: 'assistant', content } }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

async function withApp({ store, fetchImpl, log }, run) {
  const app = express();
  app.use('/api/chat/auto-draft-reply', createAutoDraftReplyRouter({ store, fetchImpl, log }));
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

test('a saved key belongs to the address it was saved for and never follows a new one', async () => {
  const dir = tempDir();
  const store = new AutoDraftReplyStore({ stateDir: dir });
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, headers: init.headers }); return completion('["ok"]'); };
  const patch = (base, body) => fetch(`${base}/settings`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).then((r) => r.json());
  const test = (base, body) => fetch(`${base}/test`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).then((r) => r.json());

  await withApp({ store, fetchImpl }, async (base) => {
    await patch(base, {
      enabled: true, base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat',
      api_key: 'sk-deepseek-abcdefgh1234',
    });

    // Same address, empty key field: the saved key is still the right one.
    assert.deepEqual(await test(base, { base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' }), { ok: true });
    assert.equal(calls.at(-1).headers.Authorization, 'Bearer sk-deepseek-abcdefgh1234');

    // The panel now points at the local preset, key field still empty: testing
    // it must not hand the deepseek key to 127.0.0.1.
    assert.deepEqual(await test(base, { base_url: 'http://127.0.0.1:8080/v1', model: 'hashi-compute' }), { ok: true });
    assert.equal(calls.at(-1).url, 'http://127.0.0.1:8080/v1/chat/completions');
    assert.equal(calls.at(-1).headers.Authorization, undefined, 'the old key is not sent to the new address');

    // Saving that new address forgets the key: the mask goes, the disk agrees.
    const moved = await patch(base, { base_url: 'http://127.0.0.1:8080/v1', model: 'hashi-compute' });
    assert.equal(moved.base_url, 'http://127.0.0.1:8080/v1');
    assert.equal(moved.api_key_configured, false);
    assert.equal(moved.api_key_masked, '');
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'auto-draft-reply.json'), 'utf8'));
    assert.equal(onDisk.api_key, '');
    assert.equal(onDisk.api_key_base_url, '');

    // Neither the probe nor a suggestion can reach for it afterwards.
    await test(base, { base_url: 'http://127.0.0.1:8080/v1', model: 'hashi-compute' });
    assert.equal(calls.at(-1).headers.Authorization, undefined);
    const suggested = await fetch(`${base}/suggest`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: 'agent3', messages: [{ role: 'user', text: 'hi' }] }),
    }).then((r) => r.json());
    assert.deepEqual(suggested.suggestions, ['ok']);
    assert.equal(calls.at(-1).headers.Authorization, undefined);
    assert.ok(calls.every((call) => call.url.startsWith('http://127.0.0.1:8080/')
      || call.headers.Authorization === 'Bearer sk-deepseek-abcdefgh1234'),
    'the deepseek key only ever went to deepseek');

    // A key typed together with a new address is the new address\'s key.
    const rotated = await patch(base, {
      base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat', api_key: 'sk-second-key-9876',
    });
    assert.equal(rotated.api_key_masked, '••••9876');
    await test(base, { base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat' });
    assert.equal(calls.at(-1).headers.Authorization, 'Bearer sk-second-key-9876');

    // A key whose stored address no longer matches is not used even if the file
    // is edited behind the server\'s back.
    store.config = { ...store.config, base_url: 'https://other.test/v1' };
    await test(base, { base_url: 'https://other.test/v1', model: 'deepseek-chat' });
    assert.equal(calls.at(-1).headers.Authorization, undefined);
  });
});

test('the workbench debug logger object is accepted wherever diagnostics are reported', async () => {
  const dir = tempDir();
  const logger = createWorkbenchDebugLogger('workbench-auto-draft-test', {
    filePath: path.join(dir, 'debug.jsonl'),
  });
  // What server/index.js injects, and — the shape that used to crash every
  // diagnostics call — the logger object itself.
  const log = (event, details) => logger.record(event, details);
  for (const injected of [log, logger]) {
    // A damaged settings file must not take the constructor down.
    const corruptDir = tempDir();
    fs.writeFileSync(path.join(corruptDir, 'auto-draft-reply.json'), '\u0000\u0000\u0000', 'utf8');
    const corrupt = new AutoDraftReplyStore({ stateDir: corruptDir, log: injected });
    assert.equal(corrupt.settings().status, 'unconfigured');
  }

  // A model failure is still a 502 answer, not a rejected handler.
  for (const injected of [log, logger]) {
    const store = new AutoDraftReplyStore({ stateDir: tempDir(), log: injected });
    await store.update({
      enabled: true, base_url: 'https://x.test/v1', model: 'm', api_key: 'sk-test-12345678',
    });
    await withApp({ store, log: injected, fetchImpl: async () => new Response('nope', { status: 500 }) }, async (base) => {
      const response = await fetch(`${base}/suggest`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agent_id: 'a', messages: [{ role: 'user', text: 'hi' }] }),
      });
      assert.equal(response.status, 502);
      assert.deepEqual(await response.json(), { ok: false, error_code: 'auto_draft_upstream_error' });
    });
  }

  // A refused save answers the documented error body instead of crashing the
  // handler while it tries to report the failure.
  const control = { fail: true };
  const io = {
    ...fs,
    fsyncSync: (...args) => {
      if (control.fail) throw Object.assign(new Error('EIO: fsync failed'), { code: 'EIO' });
      return fs.fsyncSync(...args);
    },
  };
  for (const injected of [log, logger]) {
    control.fail = true;
    const fragile = new AutoDraftReplyStore({ stateDir: tempDir(), io, log: injected });
    await withApp({ store: fragile, log: injected, fetchImpl: async () => completion('["ok"]') }, async (base) => {
      const response = await fetch(`${base}/settings`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true, base_url: 'http://127.0.0.1:8080/v1', model: 'm' }),
      });
      assert.equal(response.status, 500);
      assert.deepEqual(await response.json(), { ok: false, error_code: 'auto_draft_settings_save_failed' });
      control.fail = false;
      const saved = await fetch(`${base}/settings`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true, base_url: 'http://127.0.0.1:8080/v1', model: 'm' }),
      }).then((r) => r.json());
      assert.equal(saved.status, 'on');
    });
  }
});

test('a save that cannot be flushed never arms the switch in memory', () => {
  const dir = tempDir();
  const control = { fail: true };
  const io = {
    ...fs,
    fsyncSync: (...args) => {
      if (control.fail) throw Object.assign(new Error('EIO: fsync failed'), { code: 'EIO' });
      return fs.fsyncSync(...args);
    },
  };
  const store = new AutoDraftReplyStore({ stateDir: dir, io });
  assert.throws(() => store.update({ enabled: true, base_url: 'http://127.0.0.1:8080/v1', model: 'm' }), /EIO/);
  // Disk said no, so memory says no: nothing is armed and no outbound call can
  // happen while the person believes the save failed.
  assert.equal(store.settings().enabled, false);
  assert.equal(store.settings().status, 'unconfigured');
  assert.equal(store.settings().revision, 0);
  assert.equal(store.effectiveEnabled('agent3'), false);
  assert.deepEqual(store.credentials().baseUrl, '');
  assert.ok(!fs.existsSync(path.join(dir, 'auto-draft-reply.json')), 'no half-published state file');
  assert.deepEqual(fs.readdirSync(dir), [], 'the temp file of the failed attempt is gone');

  control.fail = false;
  const saved = store.update({ enabled: true, base_url: 'http://127.0.0.1:8080/v1', model: 'm' });
  assert.equal(saved.status, 'on');
  assert.equal(saved.revision, 1);
  assert.equal(store.effectiveEnabled('agent3'), true);
  assert.equal(new AutoDraftReplyStore({ stateDir: dir }).settings().status, 'on');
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

test('a cleared address refuses a new key and never hands a key to the next address', async () => {
  const dir = tempDir();
  const store = new AutoDraftReplyStore({ stateDir: dir });
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, headers: init.headers }); return completion('["ok"]'); };
  const patch = (base, body) => fetch(`${base}/settings`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const probe = (base, body) => fetch(`${base}/test`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const settings = (base) => fetch(`${base}/settings`).then((r) => r.json());
  const onDisk = () => fs.readFileSync(path.join(dir, 'auto-draft-reply.json'), 'utf8');
  const suggest = (base) => fetch(`${base}/suggest`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agent_id: 'agent3', messages: [{ role: 'user', text: 'hi' }] }),
  }).then((r) => r.json());

  await withApp({ store, fetchImpl }, async (base) => {
    // Address A with its own key.
    await patch(base, {
      enabled: true, base_url: 'https://a.test/v1', model: 'deepseek-chat', api_key: 'sk-address-a-1234',
    });

    // The panel sends the address field as it stands. Cleared plus a freshly
    // typed key: the probe is refused and nothing goes out — least of all the
    // new key to the address that was saved before.
    const blankProbe = await probe(base, { base_url: '', model: 'deepseek-chat', api_key: 'sk-new-leak-9999' });
    assert.equal(blankProbe.status, 400);
    assert.equal((await blankProbe.json()).error_code, 'auto_draft_base_url_invalid');
    assert.equal(calls.length, 0, 'a blank address sends nothing');

    // Leaving the field out is the only way to reuse the saved configuration.
    assert.deepEqual(await probe(base, { model: 'deepseek-chat' }).then((r) => r.json()), { ok: true });
    assert.equal(calls.at(-1).url, 'https://a.test/v1/chat/completions');
    assert.equal(calls.at(-1).headers.Authorization, 'Bearer sk-address-a-1234');

    // Saving the new key together with the cleared address is refused, and
    // leaves what is stored — and what is on disk — exactly as it was.
    const blankSave = await patch(base, {
      enabled: true, base_url: '', model: 'deepseek-chat', api_key: 'sk-new-leak-9999',
    });
    assert.equal(blankSave.status, 400);
    assert.equal((await blankSave.json()).error_code, 'auto_draft_base_url_required');
    assert.equal((await settings(base)).api_key_masked, '••••1234');
    assert.ok(!onDisk().includes('sk-new-leak-9999'), 'the refused key never reaches the disk');
    assert.equal(JSON.parse(onDisk()).base_url, 'https://a.test/v1');

    // Clearing the address on its own saves, and takes the key with it.
    const cleared = await patch(base, { enabled: true, base_url: '', model: 'deepseek-chat' });
    assert.equal(cleared.status, 200);
    const clearedBody = await cleared.json();
    assert.equal(clearedBody.base_url, '');
    assert.equal(clearedBody.api_key_configured, false);
    assert.equal(clearedBody.api_key_masked, '');
    assert.equal(JSON.parse(onDisk()).api_key, '');
    assert.equal(JSON.parse(onDisk()).api_key_base_url, '');

    // Reopened panel, only a different address B typed, key field left empty:
    // the suggestion request for B carries no key at all.
    const moved = await patch(base, {
      enabled: true, base_url: 'https://b.test/v1', model: 'deepseek-chat', api_key: '',
    });
    assert.equal(moved.status, 200);
    assert.equal((await moved.json()).api_key_configured, false);
    assert.deepEqual((await suggest(base)).suggestions, ['ok']);
    assert.equal(calls.at(-1).url, 'https://b.test/v1/chat/completions');
    assert.equal(calls.at(-1).headers.Authorization, undefined, 'the cleared address left no key behind');
    assert.ok(calls.every((call) => !call.url.startsWith('https://b.test/') || call.headers.Authorization === undefined));
  });

  // The store refuses a key without an address even when called directly.
  assert.throws(() => store.update({ base_url: '', api_key: 'sk-naked-0000' }), /base url/);
  assert.equal(JSON.parse(onDisk()).api_key, '');
  assert.ok(!onDisk().includes('sk-naked-0000'));
});

test('an emptied key binding is not the legacy record it looks like', () => {
  const seed = (record) => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'auto-draft-reply.json'), JSON.stringify(record), 'utf8');
    return { dir, store: new AutoDraftReplyStore({ stateDir: dir }) };
  };

  // Written before `api_key_base_url` existed (the field is absent): the key
  // belongs to the valid address beside it, exactly as before.
  const legacy = seed({ enabled: true, base_url: 'https://a.test/v1', api_key: 'sk-legacy-1234', model: 'm' });
  assert.equal(legacy.store.settings().api_key_configured, true);
  assert.equal(legacy.store.credentials().apiKey, 'sk-legacy-1234');
  // …and still does not follow the address anywhere else.
  const movedAway = legacy.store.update({ base_url: 'https://c.test/v1' });
  assert.equal(movedAway.api_key_configured, false);
  assert.equal(legacy.store.credentials().apiKey, '');

  // The field is present and empty: that is "no key", not a legacy record, so
  // the stray key is dropped instead of being adopted by the address next to it.
  const emptied = seed({
    enabled: true, base_url: 'https://b.test/v1', api_key: 'sk-stray-5678', api_key_base_url: '', model: 'm',
  });
  assert.equal(emptied.store.settings().api_key_configured, false);
  assert.equal(emptied.store.credentials().apiKey, '');
  const moved = emptied.store.update({ base_url: 'https://d.test/v1' });
  assert.equal(moved.api_key_configured, false);

  // A legacy key with no address at all is never a usable credential.
  const noAddress = seed({ enabled: true, base_url: '', api_key: 'sk-stray-9012', model: 'm' });
  assert.equal(noAddress.store.settings().api_key_configured, false);
  assert.equal(noAddress.store.credentials().apiKey, '');
});
