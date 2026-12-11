import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { createRunQuestionRouter } from './run_question_routes.js';

async function fixture(t, { reject = false, fail = false } = {}) {
  const calls = [];
  const app = express(); app.use(express.json());
  app.use('/api', createRunQuestionRouter({
    connectionForRequest(req) {
      if (reject || req.get('X-Workbench-Connection-Id') !== 'hashi3') {
        throw Object.assign(new Error('Connection changed'), { code: 'connection_changed', status: 409 });
      }
      return { id: 'hashi3' };
    },
    bridgeForConnection(connection) {
      assert.equal(connection.id, 'hashi3');
      return async (path, options) => {
        calls.push({ path, options });
        if (fail) throw new Error('lost reply');
        return new Response(JSON.stringify({ ok: true, questions: [] }), { status: 200 });
      };
    },
  }));
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const request = (path, body) => fetch(`http://127.0.0.1:${server.address().port}/api/run-questions/${path}`, {
    method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Workbench-Connection-Id': 'hashi3' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { request, calls };
}

test('questions and answers preserve the authenticated Session and idempotency key without creating a Run', async t => {
  const { request, calls } = await fixture(t);
  assert.equal((await request('ses-a')).status, 200);
  const answer = { idempotency_key: 'answer-a', option_id: 'plain', text: '' };
  for (let i = 0; i < 2; i++) assert.equal((await request('ses-a/q-a/answer', answer)).status, 200);
  assert.deepEqual(calls.map(call => call.path), ['/api/v1/sessions/ses-a/questions',
    '/api/v1/sessions/ses-a/questions/q-a/answer', '/api/v1/sessions/ses-a/questions/q-a/answer']);
  assert.deepEqual(calls.slice(1).map(call => JSON.parse(call.options.body)), [answer, answer]);
});

test('malformed answers and stale connections never reach the owner', async t => {
  const { request, calls } = await fixture(t);
  for (const body of [{ idempotency_key: 123, text: 'x' },
    { idempotency_key: 'a', text: 'x', agent_id: 'other' }, { idempotency_key: 'a', text: '' }]) {
    assert.equal((await request('ses-a/q-a/answer', body)).status, 400);
  }
  assert.equal(calls.length, 0);
  const stale = await fixture(t, { reject: true });
  assert.equal((await stale.request('ses-a')).status, 409); assert.equal(stale.calls.length, 0);
});

test('a lost answer response reports uncertainty and does not resubmit', async t => {
  const { request, calls } = await fixture(t, { fail: true });
  const result = await request('ses-a/q-a/answer', { idempotency_key: 'a', text: 'plain' });
  assert.equal(result.status, 502);
  assert.equal((await result.json()).error_code, 'question_answer_outcome_unknown');
  assert.equal(calls.length, 1);
});
