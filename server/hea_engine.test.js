import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { HeaStore } from './hea_store.js';
import { HeaEngine, composeSignals } from './hea_engine.js';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(fn, ms = 6000, step = 20) {
  const end = Date.now() + ms;
  for (;;) {
    if (await fn()) return true;
    if (Date.now() > end) return Boolean(await fn());
    await delay(step);
  }
}

/**
 * In-memory HASHI facade honouring the feed `after` cursor. Admissions are
 * kept in an idempotency map so reconciliation behaves like the real
 * owner-scoped Session API.
 */
function fakeGateway({ instanceId = 'HASHI1', sessions = {}, failModes = {}, baselineCursor = 100 } = {}) {
  const admissions = new Map();
  const state = {
    posts: [], probes: 0, feedCalls: 0, primaryCalls: 0, admissions,
    feedQueue: [], baselineCursor, failModes,
    primarySession: {
      session_id: 'session-b', agent_id: 'agent-b', context_generation: 3,
      ...(sessions.default || {}),
    },
    sessions,
  };
  const ok = (body, status = 200) => new Response(JSON.stringify(body), { status });
  const gateway = {
    state,
    async probe(_connectionId) {
      state.probes += 1;
      if (failModes.probe === 'offline') {
        return { id: 'connection1', online: false, authenticated: false, instance: null, error_code: 'hashi_connection_unreachable' };
      }
      if (failModes.probe === 'wrong-instance') {
        return { id: 'connection1', online: true, authenticated: true, instance: { instance_id: 'OTHER' } };
      }
      return { id: 'connection1', online: true, authenticated: true, instance: { instance_id: instanceId } };
    },
    async request(apiPath, init = {}, _connectionId) {
      if (apiPath.includes('/api/v1/automation/events')) {
        state.feedCalls += 1;
        const after = Number(new URLSearchParams(apiPath.split('?')[1] || '').get('after') || -1);
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, after < 0 ? 150 : 300);
          timer.unref?.();
          if (init.signal) {
            init.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
          }
        });
        const index = state.feedQueue.findIndex((event) => event.cursor > after);
        if (index >= 0) {
          const [event] = state.feedQueue.splice(index, 1);
          return ok({
            ok: true, schema: 'hashi.automation-events/v1', instance_id: instanceId,
            events: [event], next_cursor: event.cursor, latest_cursor: Math.max(event.cursor, state.baselineCursor),
            reset_required: false, has_more: false,
          });
        }
        const next = after < 0 ? state.baselineCursor : after;
        return ok({
          schema: 'hashi.automation-events/v1', instance_id: instanceId,
          events: [], next_cursor: next, latest_cursor: Math.max(next, state.baselineCursor),
          reset_required: false, has_more: false,
        });
      }
      if (apiPath.includes('/primary-session')) {
        state.primaryCalls += 1;
        const target = decodeURIComponent(apiPath.match(/agents\/([^/]+)\/primary-session/)?.[1] || '');
        if (failModes.primary === 'offline') return new Response('{}', { status: 503 });
        const session = sessions[target] === 'missing'
          ? null
          : (sessions[target] || state.primarySession);
        if (!session) return ok({ ok: false, code: 'session_not_found', error: 'not found' }, 404);
        return ok({ ok: true, session: { ...session } });
      }
      if (apiPath.includes('/runs/by-idempotency')) {
        const key = decodeURIComponent(apiPath.match(/idempotency_key=([^&]+)/)?.[1] || '');
        const run = admissions.get(key) || null;
        return ok({ ok: true, session_id: 'session-b', idempotency_key: key, run });
      }
      if (apiPath.endsWith('/runs') && init.method === 'POST') {
        const body = JSON.parse(init.body);
        const admit = () => {
          let run = admissions.get(body.idempotency_key);
          if (!run) {
            run = {
              run_id: `run-${admissions.size + 1}`, session_id: 'session-b',
              state: 'queued', idempotency_key: body.idempotency_key,
            };
            admissions.set(body.idempotency_key, run);
          }
          return run;
        };
        if (failModes.post === 'timeout') {
          // POST never reached HASHI (e.g. connect timeout).
          throw Object.assign(new Error('socket hang up'), { name: 'TypeError' });
        }
        if (failModes.post === 'hold') {
          // HASHI admits, then the response is delayed (POST in flight).
          const run = admit();
          state.posts.push({ key: body.idempotency_key, body });
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, 700);
            timer.unref?.();
            if (init.signal) {
              init.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
            }
          });
          return ok({ ok: true, session_id: 'session-b', run_id: run.run_id, message_id: 'msg-1', request_id: 'req-1', state: 'queued' }, 202);
        }
        if (failModes.post === 'ambiguous-after-admission') {
          // The gateway forwarded the POST and HASHI admitted it, but the
          // gateway answers 504: outcome is uncertain until reconciled.
          const run = admit();
          state.posts.push({ key: body.idempotency_key, body });
          return ok({ ok: false, code: 'gateway_timeout', error: 'upstream' }, 504);
        }
        if (failModes.post === '502') {
          return ok({ ok: false, code: 'bad_gateway', error: 'gateway' }, 502);
        }
        if (failModes.post === '504') {
          return ok({ ok: false, code: 'gateway_timeout', error: 'gateway' }, 504);
        }
        if (failModes.post === 'lost-response') {
          // HASHI admitted the Run, then the response was lost.
          const run = admit();
          state.posts.push({ key: body.idempotency_key, body });
          throw Object.assign(new Error('connection lost after remote admission'), { name: 'TypeError' });
        }
        if (failModes.post === 'gateway-timeout') {
          throw Object.assign(new Error('gateway timeout'), { code: 'hashi_gateway_timeout' });
        }
        if (failModes.post === '503') {
          return ok({ ok: false, code: 'server_busy', error: 'busy' }, 503);
        }
        if (failModes.post === 'confirm') {
          state.posts.push({ key: body.idempotency_key, body });
          return ok({
            ok: true, accepted: false, state: 'awaiting_confirmation',
            confirmation_required: true, confirmation: { id: 'conf-1' },
          }, 202);
        }
        const run = admit();
        state.posts.push({ key: body.idempotency_key, body });
        return ok({
          ok: true, session_id: 'session-b', run_id: run.run_id,
          message_id: 'msg-1', request_id: 'req-1', state: 'queued',
        }, 202);
      }
      return ok({ ok: false, code: 'unexpected', error: apiPath }, 404);
    },
  };
  return gateway;
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hea-engine-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, store: new HeaStore({ root }) };
}

function ruleSpec(overrides = {}) {
  return {
    canvas_id: 'main', source_agent_id: 'agent-a', target_agent_id: 'agent-b',
    event_type: 'agent.run.completed', prompt: 'Review agent-a work.',
    ...overrides,
  };
}

function sourceEvent(overrides = {}) {
  return {
    cursor: 10, type: 'agent.run.completed', agent_id: 'agent-a',
    event_id: 'source-event-1', run_id: 'run-1', session_id: 'session-1',
    occurred_at: '2026-11-20T00:00:00.000Z', automation_origin: false,
    ...overrides,
  };
}

function triggerNow(store, jobId) {
  store.recordJob(jobId, { next_attempt_at: new Date().toISOString() });
}

test('one failing rule never blocks other matching rules or the cursor', async (t) => {
  const { store } = fixture(t);
  const gateway = fakeGateway({
    sessions: {
      'agent-a': { session_id: 'session-a', agent_id: 'agent-a', context_generation: 2 },
      'agent-b': 'missing',
      'agent-c': { session_id: 'session-c', agent_id: 'agent-c', context_generation: 4 },
    },
  });
  const engine = new HeaEngine({ store, gateway, registry: {} });
  const ruleA = store.add(ruleSpec({ target_agent_id: 'agent-a' }), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  const ruleB = store.add(ruleSpec({ target_agent_id: 'agent-b' }), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  const ruleC = store.add(ruleSpec({ target_agent_id: 'agent-c' }), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });

  const jobs = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: sourceEvent(), cursor: 10, rules: [ruleA, ruleB, ruleC],
  });
  assert.equal(jobs.length, 3);
  assert.equal(store.cursor('connection1', 'HASHI1'), 10);

  await engine.start();
  const states = () => Object.fromEntries(jobs.map((jobId) => [store.job(jobId).rule_id, store.job(jobId).state]));
  await until(() => {
    const current = states();
    return current[ruleA.rule_id] === 'accepted'
      && current[ruleC.rule_id] === 'accepted'
      && current[ruleB.rule_id] !== 'pending';
  });
  const final = states();
  assert.equal(final[ruleA.rule_id], 'accepted');
  assert.equal(final[ruleC.rule_id], 'accepted');
  assert.equal(final[ruleB.rule_id], 'rejected'); // target Agent no longer exists
  assert.equal(gateway.state.posts.length, 2);
  // Cursor already advanced durably; later events keep flowing.
  store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: { ...sourceEvent(), event_id: 'source-event-2', cursor: 11 }, cursor: 11,
    rules: [ruleA, ruleC],
  });
  await until(() => gateway.state.posts.length === 4);
  await engine.stop();
});

test('same-Agent rules work and an automated Run never retriggers by default', async (t) => {
  const { store } = fixture(t);
  const gateway = fakeGateway({
    sessions: { 'agent-a': { session_id: 'session-a', agent_id: 'agent-a', context_generation: 2 } },
  });
  const engine = new HeaEngine({ store, gateway, registry: {} });
  const rule = store.add(ruleSpec({ target_agent_id: 'agent-a' }), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  const [jobId] = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: sourceEvent(), cursor: 10, rules: [rule],
  });
  await engine.start();
  await until(() => store.job(jobId).state === 'accepted');
  assert.equal(store.job(jobId).run_id, 'run-1');
  assert.equal(gateway.state.posts.length, 1);

  // An automation-origin event for the same Agent must not create a Job.
  gateway.state.feedQueue.push({ ...sourceEvent(), event_id: 'auto-1', cursor: 101, automation_origin: true });
  await until(() => store.cursor('connection1', 'HASHI1') === 101);
  await delay(250);
  assert.equal(Object.keys(store.data.jobs).length, 1);
  await engine.stop();
});

test('pause cancels pre-admission Jobs and resume has no catch-up', async (t) => {
  const { store } = fixture(t);
  const gateway = fakeGateway({ failModes: { primary: 'offline' } });
  const engine = new HeaEngine({ store, gateway, registry: {} });
  const rule = store.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  const [jobId] = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: sourceEvent(), cursor: 10, rules: [rule],
  });
  await engine.start();
  await until(() => store.job(jobId).state === 'retry_pending');
  store.setEnabled(rule.rule_id, false, { cancelPending: true });
  assert.equal(store.job(jobId).state, 'cancelled');
  // Re-enabling triggers only NEW events: the paused-era Job stays cancelled
  // and no backlog is replayed.
  store.setEnabled(rule.rule_id, true);
  await delay(300);
  assert.equal(gateway.state.posts.length, 0);
  assert.equal(store.cursor('connection1', 'HASHI1'), 10);
  await engine.stop();
});

test('uncertain POST outcomes reconcile against HASHI idempotency evidence', async (t) => {
  const { store } = fixture(t);
  const gateway = fakeGateway({ failModes: { post: 'lost-response' } });
  const engine = new HeaEngine({ store, gateway, registry: {} });
  const rule = store.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  const [jobId] = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: sourceEvent(), cursor: 10, rules: [rule],
  });
  await engine.start();
  await until(() => store.job(jobId).state === 'needs_reconciliation');
  // HASHI admitted the Run before the response was lost; the probe must
  // recover the original Run without any blind resend.
  triggerNow(store, jobId);
  await until(() => store.job(jobId).state === 'accepted');
  assert.equal(store.job(jobId).run_id, 'run-1');
  assert.equal(gateway.state.posts.length, 1);
  await engine.stop();
});

test('proven-absent admission safely resubmits the identical idempotency key', async (t) => {
  const { store } = fixture(t);
  const gateway = fakeGateway({ failModes: { post: 'timeout' } });
  const engine = new HeaEngine({ store, gateway, registry: {} });
  const rule = store.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  const [jobId] = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: sourceEvent(), cursor: 10, rules: [rule],
  });
  await engine.start();
  await until(() => store.job(jobId).state === 'needs_reconciliation');
  // No admission exists -> the safe resubmit path must use the SAME key.
  gateway.state.failModes.post = null;
  triggerNow(store, jobId);
  await until(() => store.job(jobId).state === 'accepted');
  assert.equal(store.job(jobId).run_id, 'run-1');
  const keys = gateway.state.posts.map((entry) => entry.key);
  assert.equal(new Set(keys).size, 1);
  await engine.stop();
});

test('target session change and instance change never redirect an old Job', async (t) => {
  const { store } = fixture(t);
  const gateway = fakeGateway({ failModes: { post: 'timeout' } });
  const engine = new HeaEngine({ store, gateway, registry: {} });
  const rule = store.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  const [jobId] = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: sourceEvent(), cursor: 10, rules: [rule],
  });
  await engine.start();
  await until(() => store.job(jobId).state === 'needs_reconciliation');
  gateway.state.primarySession = { session_id: 'session-b2', agent_id: 'agent-b', context_generation: 9 };
  gateway.state.failModes.post = null;
  triggerNow(store, jobId);
  await until(() => store.job(jobId).state === 'rejected');
  assert.equal(store.job(jobId).error_code, 'hea_target_session_changed');
  assert.equal(gateway.state.posts.length, 0); // the original POST never arrived
  await engine.stop();

  // A fresh Job against a changed instance identity is rejected up front.
  const { store: store2 } = fixture(t);
  const gateway2 = fakeGateway({ instanceId: 'OTHER' });
  const engine2 = new HeaEngine({ store: store2, gateway: gateway2, registry: {} });
  const rule2 = store2.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  const [job2] = store2.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: { ...sourceEvent(), event_id: 'e2', cursor: 11 }, cursor: 11, rules: [rule2],
  });
  await engine2.start();
  await until(() => store2.job(job2).state === 'rejected');
  assert.equal(store2.job(job2).error_code, 'hea_target_instance_changed');
  await engine2.stop();
});

test('shutdown stops the engine and loops never resurrect', async (t) => {
  const { store } = fixture(t);
  const gateway = fakeGateway();
  const engine = new HeaEngine({ store, gateway, registry: {} });
  store.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  await engine.start();
  assert.equal(engine.lifecycle, 'running');
  assert.ok(engine.running.has('connection1'));
  await engine.stop();
  assert.equal(engine.lifecycle, 'stopped');
  assert.equal(engine.running.size, 0);
  assert.equal(engine.dispatchers.size, 0);
  const calls = gateway.state.feedCalls;
  engine.refresh();
  await delay(250);
  assert.equal(gateway.state.feedCalls, calls); // no consumer resurrection
  assert.equal(engine.running.size, 0);
});

test('zero enabled rules means zero feed requests', async (t) => {
  const { store } = fixture(t);
  const gateway = fakeGateway();
  const engine = new HeaEngine({ store, gateway, registry: {} });
  await engine.start();
  await delay(250);
  assert.equal(gateway.state.feedCalls, 0);
  assert.equal(gateway.state.probes, 0);
  await engine.stop();
});

test('gateway timeout then 503 never blinds the retry; recovery uses the same key', async (t) => {
  const { store } = fixture(t);
  const gateway = fakeGateway({ failModes: { post: 'gateway-timeout' } });
  const engine = new HeaEngine({ store, gateway, registry: {} });
  const rule = store.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  const [jobId] = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: sourceEvent(), cursor: 10, rules: [rule],
  });
  await engine.start();
  await until(() => store.job(jobId).state === 'needs_reconciliation');
  // Reconcile probe proves absence, then HASHI answers 503 on resubmit.
  // 503 is ambiguous: the Job must re-enter reconciliation, NOT a blind
  // retry_pending resubmission.
  gateway.state.failModes.post = '503';
  triggerNow(store, jobId);
  // The resubmit after probe-absent gets a 503: wait for the round trip to
  // land back in reconciliation with the ambiguous-gateway code.
  assert.ok(await until(() => store.job(jobId).state === 'needs_reconciliation'
    && store.job(jobId).error_code === 'hea_admission_gateway_ambiguous'));
  assert.equal(gateway.state.admissions.size, 0); // 503 attempt never admitted
  // HASHI recovers; the next reconciliation proves absence and resubmits the
  // identical key exactly once.
  gateway.state.failModes.post = null;
  triggerNow(store, jobId);
  await until(() => store.job(jobId).state === 'accepted');
  assert.equal(store.job(jobId).run_id, 'run-1');
  assert.equal(new Set(gateway.state.posts.map((entry) => entry.key)).size, 1);
  await engine.stop();
});

test('502/504 responses are ambiguous: reconciled, never blindly retried', async (t) => {
  const { store } = fixture(t);
  const gateway = fakeGateway({ failModes: { post: '502' } });
  const engine = new HeaEngine({ store, gateway, registry: {} });
  const rule = store.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  const [jobId] = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: sourceEvent(), cursor: 10, rules: [rule],
  });
  await engine.start();
  await until(() => store.job(jobId).state === 'needs_reconciliation');
  assert.equal(store.job(jobId).error_code, 'hea_admission_gateway_ambiguous');
  assert.equal(gateway.state.admissions.size, 0); // 502 never admitted
  // 504 on the reconciliation resubmit is ambiguous again: reconcile, no spin.
  gateway.state.failModes.post = '504';
  triggerNow(store, jobId);
  // 504 again: round trip lands back in reconciliation, still nothing blind.
  assert.ok(await until(() => store.job(jobId).state === 'needs_reconciliation'
    && store.job(jobId).error_code === 'hea_admission_gateway_ambiguous'));
  // HASHI recovers fully; identical key, exactly one admitted Run.
  gateway.state.failModes.post = null;
  triggerNow(store, jobId);
  await until(() => store.job(jobId).state === 'accepted');
  assert.equal(store.job(jobId).run_id, 'run-1');
  assert.equal(new Set(gateway.state.posts.map((entry) => entry.key)).size, 1);
  assert.equal(gateway.state.admissions.size, 1);
  await engine.stop();
});

test('504 after admission is reconciled to the original Run without resubmission', async (t) => {
  const { store } = fixture(t);
  const gateway = fakeGateway({ failModes: { post: 'ambiguous-after-admission' } });
  const engine = new HeaEngine({ store, gateway, registry: {} });
  const rule = store.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  const [jobId] = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: sourceEvent(), cursor: 10, rules: [rule],
  });
  await engine.start();
  await until(() => store.job(jobId).state === 'needs_reconciliation');
  assert.equal(gateway.state.posts.length, 1);
  assert.equal(gateway.state.admissions.size, 1);
  triggerNow(store, jobId);
  await until(() => store.job(jobId).state === 'accepted');
  assert.equal(store.job(jobId).run_id, 'run-1');
  assert.equal(gateway.state.posts.length, 1); // probe found the Run: no resubmit
  await engine.stop();
});

test('pause during in-flight POST keeps admission evidence; accepted wins', async (t) => {
  const { store } = fixture(t);
  const gateway = fakeGateway({ failModes: { post: 'hold' } });
  const engine = new HeaEngine({ store, gateway, registry: {} });
  const rule = store.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  const [jobId] = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: sourceEvent(), cursor: 10, rules: [rule],
  });
  await engine.start();
  // Wait until the POST is actually in flight (state admitting).
  await until(() => store.job(jobId).state === 'admitting');
  // Pause the rule mid-flight: admission evidence must survive.
  store.setEnabled(rule.rule_id, false, { cancelPending: true });
  const parked = store.job(jobId);
  assert.equal(parked.state, 'needs_reconciliation');
  assert.equal(parked.no_resubmit, true);
  assert.ok(parked.request_body, 'request identity must be preserved');
  assert.equal(parked.idempotency_key, 'hea:' + jobId);
  assert.equal(parked.target_session_id, 'session-b');
  // HASHI answers accepted: the accepted outcome must never be masked.
  await until(() => store.job(jobId).state === 'accepted');
  assert.equal(store.job(jobId).run_id, 'run-1');
  assert.equal(gateway.state.admissions.size, 1);
  await engine.stop();
});

test('delete during in-flight POST: reconcile to accepted, never cancelled', async (t) => {
  const { store } = fixture(t);
  const gateway = fakeGateway({ failModes: { post: 'hold' } });
  const engine = new HeaEngine({ store, gateway, registry: {} });
  const rule = store.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  const [jobId] = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: sourceEvent(), cursor: 10, rules: [rule],
  });
  await engine.start();
  await until(() => store.job(jobId).state === 'admitting');
  store.remove(rule.rule_id);
  const parked = store.job(jobId);
  assert.equal(parked.state, 'needs_reconciliation');
  assert.equal(parked.no_resubmit, true);
  assert.ok(parked.request_body);
  await until(() => store.job(jobId).state === 'accepted');
  assert.equal(store.job(jobId).run_id, 'run-1');
  // The deleted rule's historical Job stays visible.
  assert.ok(store.recentJobs('main').some((job) => job.job_id === jobId));
  await engine.stop();
});

test('delete while POST lost: proven absent ends cancelled, no resubmission', async (t) => {
  const { store } = fixture(t);
  const gateway = fakeGateway({ failModes: { post: 'timeout' } });
  const engine = new HeaEngine({ store, gateway, registry: {} });
  const rule = store.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  const [jobId] = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: sourceEvent(), cursor: 10, rules: [rule],
  });
  await engine.start();
  await until(() => store.job(jobId).state === 'needs_reconciliation');
  store.remove(rule.rule_id);
  assert.equal(store.job(jobId).state, 'needs_reconciliation');
  gateway.state.failModes.post = null;
  triggerNow(store, jobId);
  await until(() => store.job(jobId).state === 'cancelled');
  assert.equal(store.job(jobId).error_code, 'hea_rule_deleted_before_admission');
  assert.equal(gateway.state.posts.length, 0); // never resubmitted after deletion
  assert.equal(gateway.state.admissions.size, 0);
  await engine.stop();
});

test('pause while POST lost: proven absent ends cancelled with paused code', async (t) => {
  const { store } = fixture(t);
  const gateway = fakeGateway({ failModes: { post: 'timeout' } });
  const engine = new HeaEngine({ store, gateway, registry: {} });
  const rule = store.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  const [jobId] = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: sourceEvent(), cursor: 10, rules: [rule],
  });
  await engine.start();
  await until(() => store.job(jobId).state === 'needs_reconciliation');
  store.setEnabled(rule.rule_id, false, { cancelPending: true });
  triggerNow(store, jobId);
  await until(() => store.job(jobId).state === 'cancelled');
  assert.equal(store.job(jobId).error_code, 'hea_rule_paused_before_admission');
  assert.equal(gateway.state.posts.length, 0);
  await engine.stop();
});

test('confirmation-required admissions stay visible and are never auto-confirmed', async (t) => {
  const { store } = fixture(t);
  const gateway = fakeGateway({ failModes: { post: 'confirm' } });
  const engine = new HeaEngine({ store, gateway, registry: {} });
  const rule = store.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  const [jobId] = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: sourceEvent(), cursor: 10, rules: [rule],
  });
  await engine.start();
  await until(() => store.job(jobId).state === 'needs_reconciliation');
  assert.equal(store.job(jobId).error_code, 'hea_admission_confirmation_required');
  await delay(150);
  assert.equal(gateway.state.posts.length, 1); // no second POST, no auto-confirm
  await engine.stop();
});

test('interrupted admission recovers on restart by reconciling the original Run', async (t) => {
  const { store } = fixture(t);
  const gateway = fakeGateway();
  const engine = new HeaEngine({ store, gateway, registry: {} });
  const rule = store.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  const [jobId] = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: sourceEvent(), cursor: 10, rules: [rule],
  });
  await engine.start();
  await until(() => store.job(jobId).state === 'accepted');
  const firstRun = store.job(jobId).run_id;
  assert.equal(gateway.state.posts.length, 1);
  await engine.stop();

  // Restart with the state left as if the process died mid-admission and the
  // response was lost after HASHI accepted the Run.
  const gateway2 = fakeGateway();
  gateway2.state.admissions.set(store.job(jobId).idempotency_key, {
    run_id: firstRun, session_id: 'session-b', state: 'completed',
    idempotency_key: store.job(jobId).idempotency_key,
  });
  store.recordJob(jobId, { state: 'admitting' });
  const reopened = new HeaStore({ root: store.root });
  const engine2 = new HeaEngine({ store: reopened, gateway: gateway2, registry: {} });
  await engine2.start();
  const final = reopened.job(jobId);
  await until(() => final && reopened.job(jobId).state === 'accepted');
  assert.equal(reopened.job(jobId).run_id, firstRun);
  assert.equal(gateway2.state.posts.length, 0); // reconciled, never re-POSTed
  await engine2.stop();
});

test('composeSignals aborts on deadline while the lifecycle signal stays alive', async () => {
  const controller = new AbortController();
  const combined = composeSignals(controller.signal, 50);
  assert.equal(combined.aborted, false);
  await delay(90);
  assert.equal(combined.aborted, true);
  assert.equal(controller.signal.aborted, false);
});

test('a rule created while a feed poll is in flight still receives the event', async (t) => {
  const { store } = fixture(t);
  const gateway = fakeGateway({
    sessions: { 'agent-b': { session_id: 'session-b', agent_id: 'agent-b', context_generation: 3 } },
  });
  const engine = new HeaEngine({ store, gateway, registry: {} });

  const rule1 = store.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  gateway.state.feedQueue.push(sourceEvent({ cursor: 101, event_id: 'evt-101', run_id: 'run-101' }));
  await engine.start();
  await until(() => {
    const job = Object.values(store.data.jobs).find((entry) => entry.rule_id === rule1.rule_id);
    return job?.state === 'accepted';
  });

  // The engine is now polling after=101; the fake gateway holds the request
  // for 300ms before answering. Create a second rule inside that window and
  // deliver a matching event: a stale rule snapshot would silently advance
  // the cursor past it (no Job, no error).
  await until(() => gateway.state.feedCalls === 2);
  const rule2 = store.add(ruleSpec({ event_type: 'agent.run.failed', prompt: 'failure review.' }),
    { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 101 });
  gateway.state.feedQueue.push(sourceEvent({
    cursor: 102, event_id: 'evt-102', run_id: 'run-102', type: 'agent.run.failed',
  }));

  await until(() => {
    const job = Object.values(store.data.jobs).find((entry) => entry.rule_id === rule2.rule_id);
    return job?.state === 'accepted';
  }, 8000);
  const job2 = Object.values(store.data.jobs).find((entry) => entry.rule_id === rule2.rule_id);
  assert.ok(job2, 'no Job was registered for the rule created during the poll');
  assert.equal(job2.state, 'accepted');
  assert.equal(store.cursor('connection1', 'HASHI1'), 102);
  await engine.stop();
});

test('two independent Workbench engines run their own rules against the same HASHI', async (t) => {
  const first = fixture(t);
  const second = fixture(t);
  const gatewayA = fakeGateway();
  const gatewayB = fakeGateway();
  const a = new HeaEngine({ store: first.store, gateway: gatewayA, registry: {} });
  const b = new HeaEngine({ store: second.store, gateway: gatewayB, registry: {} });
  await Promise.all([a.start(), b.start()]);
  assert.equal(a.lifecycle, 'idle');
  assert.equal(b.lifecycle, 'idle');
  first.store.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  second.store.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  assert.equal(await until(() => a.lifecycle === 'running' && b.lifecycle === 'running'), true);
  assert.notEqual(first.root, second.root);
  assert.equal(fs.existsSync(path.join(first.root, 'hea-executor.lock')), false);
  assert.equal(fs.existsSync(path.join(second.root, 'hea-executor.lock')), false);
  await a.stop();
  assert.equal(b.lifecycle, 'running', 'stopping another Workbench does not affect this runner');
  await b.stop();
});

test('the engine starts only when its own rules exist and returns to idle', async (t) => {
  const { root, store } = fixture(t);
  const gateway = fakeGateway();
  const engine = new HeaEngine({ store, gateway, registry: {} });
  await engine.start();
  assert.equal(engine.lifecycle, 'idle');
  assert.equal(gateway.state.feedCalls, 0);
  // First rule activates the executor.
  const rule = store.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  await until(() => engine.lifecycle === 'running', 5000);
  // Disabling the only rule returns the engine to idle and releases the lock.
  store.setEnabled(rule.rule_id, false, { cancelPending: true });
  await until(() => engine.lifecycle === 'idle', 5000);
  await engine.stop();
});

test('an idle engine with a pending recovery Job holds the executor', async (t) => {
  const { root, store } = fixture(t);
  const gateway = fakeGateway();
  // Seed durable work BEFORE the engine starts.
  const rule = store.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: sourceEvent(), cursor: 10, rules: [rule],
  });
  store.setEnabled(rule.rule_id, false, { cancelPending: true });
  store.recordJob('job-uncertain', {
    rule_id: rule.rule_id, canvas_id: 'main', connection_id: 'connection1',
    state: 'needs_reconciliation', target_session_id: 'session-b', instance_id: 'HASHI1',
    idempotency_key: 'hea:job-uncertain', request_body: { idempotency_key: 'hea:job-uncertain' },
    next_attempt_at: new Date().toISOString(),
  }, { durable: true });
  const engine = new HeaEngine({ store, gateway, registry: {} });
  await engine.start();
  assert.equal(engine.lifecycle, 'running');
  // Reconciling the uncertain Job (HASHI proves absence; rule paused ->
  // cancelled) drains all work and returns the engine to idle.
  await until(() => store.job('job-uncertain').state === 'cancelled', 8000);
  await until(() => engine.lifecycle === 'idle', 5000);
  await engine.stop();
});

test('event feed instance_id comparison is case-insensitive against rule binding', async (t) => {
  const { store } = fixture(t);
  const gateway = fakeGateway(); // feed & probe return uppercase 'HASHI1'
  const engine = new HeaEngine({ store, gateway, registry: {} });
  const rule = store.add(ruleSpec(), { connectionId: 'connection1', instanceId: 'hashi1', startCursor: 0 });
  gateway.state.feedQueue.push(sourceEvent({ cursor: 101, event_id: 'evt-case-101', run_id: 'run-case-101' }));
  await engine.start();
  await until(() => {
    const job = Object.values(store.data.jobs).find((entry) => entry.rule_id === rule.rule_id);
    return job?.state === 'accepted';
  }, 8000);
  assert.equal(engine.lastErrors.get('connection1'), undefined);
  assert.equal(store.cursor('connection1', 'hashi1'), 101);
  await engine.stop();
});
