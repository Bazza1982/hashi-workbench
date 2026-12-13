import assert from 'node:assert/strict';
import test from 'node:test';
import { createChatProjectionReader } from './chat_projection_proxy.js';

const PREFIX = '__hashi_chat_projection_v1__:';

function decodeCommand(body) {
  const raw = JSON.parse(body).command;
  assert.ok(raw.startsWith(PREFIX), 'the operation travels in the documented command envelope');
  return JSON.parse(Buffer.from(raw.slice(PREFIX.length), 'base64url').toString('utf8'));
}

function reader(calls, answers) {
  const connection = { id: 'connection-a', enabled: true, remote_url: 'http://worker.invalid' };
  const registry = {
    env: {},
    active: () => connection,
    get: (id) => (id === connection.id ? connection : null),
    sharedToken: () => 'secret',
  };
  const gateway = {
    fromInstance: 'inst-a',
    request: async (url, options = {}) => {
      const answer = answers[calls.length] || {};
      calls.push({ url, body: options.body });
      return {
        ok: answer.ok ?? true,
        status: answer.status ?? 200,
        json: async () => answer.body ?? { ok: true, chat_projection_version: 2, projection: { messages: [] } },
      };
    },
  };
  return createChatProjectionReader({ registry, gateway, fetchImpl: async () => { throw new Error('no fetch expected'); } });
}

test('a worker projection asked to page backwards carries the skip count', async () => {
  const calls = [];
  await reader(calls, [{}])({ agent: { id: 'a1' }, limit: 60, before: 60 });
  assert.match(calls[0].url, /[?&]before=60(&|$)/u);
});

test('a first page keeps the worker query it always had', async () => {
  const calls = [];
  await reader(calls, [{}])({ agent: { id: 'a1' }, limit: 60 });
  assert.doesNotMatch(calls[0].url, /before=/u);
});

test('an old worker that rejects the direct read still gets the skip count', async () => {
  const calls = [];
  const answers = [
    { ok: false, status: 501, body: { ok: false, chat_projection_version: 1, error_code: 'chat_projection_route_absent' } },
    { ok: true, body: { ok: true, chat_projection_version: 1, projection: { messages: [] } } },
  ];
  await reader(calls, answers)({ agent: { id: 'a1' }, limit: 60, before: 60 });
  const operation = decodeCommand(calls[1].body);
  assert.equal(operation.op, 'recent');
  assert.equal(operation.before, 60);
});

test('the version 1 fallback leaves a first page without a skip count', async () => {
  const calls = [];
  const answers = [
    { ok: false, status: 501, body: { ok: false, chat_projection_version: 1, error_code: 'chat_projection_route_absent' } },
    { ok: true, body: { ok: true, chat_projection_version: 1, projection: { messages: [] } } },
  ];
  await reader(calls, answers)({ agent: { id: 'a1' }, limit: 60 });
  assert.equal('before' in decodeCommand(calls[1].body), false);
});

test('a negative skip is refused rather than forwarded', async () => {
  const calls = [];
  await assert.rejects(
    () => reader(calls, [{}])({ agent: { id: 'a1' }, limit: 60, before: -5 }),
    (error) => String(error.code || error.message).includes('chat_projection_cursor_invalid'),
  );
  assert.equal(calls.length, 0);
});
