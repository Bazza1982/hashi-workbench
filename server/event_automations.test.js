import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  HEA_EVENTS,
  HEA_JOB_STATES,
  HeaStore,
  createHeaRouter,
  setRuleEnabled,
  parseRunAdmission,
  validateHeaRule,
} from './event_automations.js';

function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hea-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return new HeaStore({ root, ...options });
}

function spec() {
  return {
    canvas_id: 'main', source_agent_id: 'agent-a',
    target_agent_id: 'agent-b', event_type: 'agent.run.completed',
    prompt: 'Review the latest work by agent-a.',
  };
}

function add(store) {
  return store.add(spec(), { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 9 });
}

function event() {
  return {
    cursor: 10, type: 'agent.run.completed', agent_id: 'agent-a',
    event_id: 'source-event-1', run_id: 'run-1', session_id: 'session-1',
    occurred_at: '2026-11-20T00:00:00.000Z', automation_origin: false,
  };
}

test('catalogue stays minimal and same-Agent rules are allowed', () => {
  assert.deepEqual(HEA_EVENTS.map((item) => item.id), ['agent.run.completed', 'agent.run.failed']);
  assert.deepEqual(HEA_JOB_STATES, [
    'pending', 'preparing', 'ready', 'admitting', 'accepted',
    'rejected', 'retry_pending', 'needs_reconciliation', 'cancelled',
  ]);
  assert.equal(validateHeaRule(spec()).prompt, 'Review the latest work by agent-a.');
  // Same-Agent automation is a supported v1 case (non-recursive by default).
  assert.equal(validateHeaRule({ ...spec(), target_agent_id: 'agent-a' }).target_agent_id, 'agent-a');
  assert.throws(() => validateHeaRule({ ...spec(), event_type: 'tool.start' }), /hea_event_not_supported/);
  assert.throws(() => validateHeaRule({ ...spec(), prompt: ' ' }), /hea_prompt_invalid/);
  assert.throws(() => validateHeaRule({ ...spec(), prompt: 'x'.repeat(12001) }), /hea_prompt_invalid/);
});

test('rule, cursor and Job receipts survive a store reopen via the journal', (t) => {
  const store = fixture(t);
  const rule = add(store);
  store.markCursor('connection1', 'HASHI1', 11);
  store.recordJob('job-example', { rule_id: rule.rule_id, canvas_id: 'main', state: 'needs_reconciliation', connection_id: 'connection1' });
  const reopened = new HeaStore({ root: path.dirname(store.file) });
  assert.equal(reopened.list({ canvasId: 'main' }).length, 1);
  assert.equal(reopened.cursor('connection1', 'HASHI1'), 11);
  assert.equal(reopened.job('job-example').state, 'needs_reconciliation');
});

test('a torn final journal line is discarded and never applied', (t) => {
  const store = fixture(t);
  add(store);
  fs.appendFileSync(store.journalPath, '{"seq":999,"kind":"cursor_set","connection_i');
  const reopened = new HeaStore({ root: path.dirname(store.file) });
  assert.equal(reopened.cursor('connection1', 'HASHI1'), 9);
  reopened.markCursor('connection1', 'HASHI1', 12);
  assert.equal(reopened.cursor('connection1', 'HASHI1'), 12);
});

test('legacy single-file state is migrated once and preserved', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hea-legacy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const legacy = {
    schema: 1,
    rules: [{
      rule_id: 'hea-legacy', canvas_id: 'main', source_agent_id: 'agent-a',
      target_agent_id: 'agent-b', event_type: 'agent.run.completed',
      prompt: 'legacy', enabled: true, connection_id: 'connection1',
      instance_id: 'HASHI1', start_cursor: 3, created_at: '2026-11-19T00:00:00Z',
    }],
    cursors: { connection1: { instance_id: 'HASHI1', cursor: 7 } },
    jobs: { 'job-legacy': { rule_id: 'hea-legacy', state: 'accepted', run_id: 'run-x', connection_id: 'connection1' } },
  };
  fs.writeFileSync(path.join(root, 'event-automations-v1.json'), JSON.stringify(legacy));
  const store = new HeaStore({ root });
  assert.equal(store.rule('hea-legacy').prompt, 'legacy');
  assert.equal(store.cursor('connection1', 'HASHI1'), 7);
  assert.equal(store.job('job-legacy').state, 'accepted');
  assert.ok(fs.readdirSync(root).some((name) => name.startsWith('event-automations-v1.json.migrated-')));
});

test('event registration is one atomic batch: jobs + cursor advance together', (t) => {
  const store = fixture(t);
  const ruleA = add(store);
  const ruleB = store.add({ ...spec(), source_agent_id: 'agent-b' },
    { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  const created = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: { ...event(), agent_id: 'agent-a' }, cursor: 10,
    rules: [ruleA, ruleB].filter((rule) => rule.source_agent_id === 'agent-a'),
  });
  assert.equal(created.length, 1);
  assert.equal(store.cursor('connection1', 'HASHI1'), 10);
  const job = store.job(created[0]);
  assert.equal(job.state, 'pending');
  assert.equal(job.rule_id, ruleA.rule_id);
  assert.equal(job.source_event_id, 'source-event-1');
  assert.equal(job.source_run_id, 'run-1');
  assert.equal(job.root_event_id, 'source-event-1');
  assert.equal(job.automation_origin, 'hea');
  assert.equal(job.hop_count, 1);
  // Durable dedupe: re-registering the same event creates no second Job but
  // the cursor still advances safely.
  const again = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: { ...event(), agent_id: 'agent-a', cursor: 11 }, cursor: 11,
    rules: [ruleA],
  });
  assert.equal(again.length, 0);
  assert.equal(store.cursor('connection1', 'HASHI1'), 11);
});

test('rule deletion cancels pre-admission Jobs and preserves accepted history', (t) => {
  const store = fixture(t);
  const rule = add(store);
  const [pendingJobId] = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: event(), cursor: 10, rules: [rule],
  });
  store.recordJob('job-accepted', {
    rule_id: rule.rule_id, canvas_id: 'main', connection_id: 'connection1',
    state: 'accepted', run_id: 'run-ok',
  });
  const result = store.remove(rule.rule_id);
  assert.equal(result.cancelled, 1);
  assert.equal(store.job(pendingJobId).state, 'cancelled');
  assert.equal(store.job(pendingJobId).error_code, 'hea_rule_deleted_before_admission');
  assert.equal(store.job('job-accepted').state, 'accepted');
  assert.equal(store.list({ canvasId: 'main' }).length, 0);
  // History stays attributable to the Canvas even after rule deletion.
  const history = store.recentJobs('main');
  assert.ok(history.some((job) => job.job_id === 'job-accepted'));
  assert.ok(history.some((job) => job.job_id === pendingJobId));
});

test('pausing cancels pre-admission Jobs; resume triggers only new events', (t) => {
  const store = fixture(t);
  const rule = add(store);
  const created = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: event(), cursor: 10, rules: [rule],
  });
  const jobId = created[0];
  store.setEnabled(rule.rule_id, false, { cancelPending: true });
  assert.equal(store.job(jobId).state, 'cancelled');
  assert.equal(store.job(jobId).error_code, 'hea_rule_paused_before_admission');
  store.setEnabled(rule.rule_id, true);
  // A new event after resume creates a fresh Job; the paused-era Job stays
  // cancelled: no unexpected catch-up.
  const createdAfter = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: { ...event(), event_id: 'source-event-2', cursor: 11 }, cursor: 11,
    rules: [store.rule(rule.rule_id)],
  });
  assert.equal(createdAfter.length, 1);
  assert.equal(store.job(jobId).state, 'cancelled');
  assert.equal(store.job(createdAfter[0]).state, 'pending');
});

test('Journal compaction produces a consistent snapshot and rotates the journal', (t) => {
  const store = fixture(t, { compactAfterBytes: 2048 });
  const rule = add(store);
  for (let index = 0; index < 60; index += 1) {
    store.recordJob(`job-${index}`, {
      rule_id: rule.rule_id, canvas_id: 'main', connection_id: 'connection1',
      state: index % 2 ? 'accepted' : 'rejected', run_id: index % 2 ? `run-${index}` : null,
    });
  }
  assert.ok(fs.existsSync(store.snapshotPath));
  const reopened = new HeaStore({ root: path.dirname(store.file) });
  assert.equal(reopened.job('job-59').state, 'accepted');
  assert.equal(reopened.rule(rule.rule_id).rule_id, rule.rule_id);
  assert.equal(reopened.cursor('connection1', 'HASHI1'), 9);
});

test('canonical HASHI admission shapes are parsed without an accepted boolean', () => {
  // Fresh canonical success: HTTP 202 with ok:true + run_id (no accepted).
  assert.deepEqual(parseRunAdmission(202, {
    ok: true, session_id: 's1', run_id: 'run-1', message_id: 'm1',
    request_id: 'r1', state: 'queued',
  }), {
    kind: 'accepted', run_id: 'run-1', message_id: 'm1', request_id: 'r1',
    state: 'queued', replayed: false,
  });
  // Compatibility: accepted:true still works.
  assert.equal(parseRunAdmission(202, { ok: true, accepted: true, run_id: 'run-2' }).kind, 'accepted');
  // Confirmation pending: accepted:false without a run is NOT a rejection.
  assert.deepEqual(parseRunAdmission(202, {
    ok: true, accepted: false, state: 'awaiting_confirmation',
    confirmation_required: true, confirmation: { id: 'c1' },
  }).kind, 'confirmation_required');
  // Explicit rejections.
  assert.equal(parseRunAdmission(400, { ok: false, code: 'invalid_request' }).kind, 'rejected');
  assert.equal(parseRunAdmission(409, { ok: false, code: 'idempotency_conflict' }).kind, 'rejected');
  assert.equal(parseRunAdmission(404, { ok: false, code: 'session_not_found' }).kind, 'rejected');
  // Transient unavailability is retryable, not a definitive rejection.
  // Ambiguous gateway statuses are UNCERTAIN: the POST may have been
  // forwarded, so reconciliation is mandatory before any resubmission.
  // Anything else is uncertain.
  assert.equal(parseRunAdmission(200, { ok: false }).kind, 'uncertain');
  assert.equal(parseRunAdmission(202, { ok: true, state: 'queued' }).kind, 'uncertain');
});

test('resume baselines from the current authenticated HASHI cursor atomically', async (t) => {
  const store = fixture(t);
  const rule = add(store);
  store.setEnabled(rule.rule_id, false, { cancelPending: true });
  assert.equal(store.rule(rule.rule_id).enabled, false);
  const baselineCalls = [];
  const gateway = {
    async request(apiPath) {
      baselineCalls.push(apiPath);
      assert.match(apiPath, /automation\/events\?after=-1&limit=1/);
      return new Response(JSON.stringify({
        ok: true, schema: 'hashi.automation-events/v1', instance_id: 'HASHI1',
        events: [], next_cursor: 105, latest_cursor: 105,
        reset_required: false, has_more: false,
      }), { status: 200 });
    },
  };
  const updated = await setRuleEnabled({
    store, engine: {}, gateway,
    getActiveConnection: () => ({ id: 'connection1' }),
    ruleId: rule.rule_id, enabled: true,
  });
  assert.equal(updated.enabled, true);
  assert.equal(updated.start_cursor, 105);
  assert.equal(baselineCalls.length, 1);
  // The enable + baseline pair survived a reopen as one committed record.
  const reopened = new HeaStore({ root: path.dirname(store.file) });
  assert.equal(reopened.rule(rule.rule_id).enabled, true);
  assert.equal(reopened.rule(rule.rule_id).start_cursor, 105);
});

test('resume uses the rule source even when another chat connection is selected', async (t) => {
  const store = fixture(t);
  const rule = add(store);
  store.setEnabled(rule.rule_id, false, { cancelPending: true });
  const requested = [];
  const updated = await setRuleEnabled({
    store,
    gateway: { async request(_path, _options, connectionId) {
      requested.push(connectionId);
      return Response.json({ ok: true, schema: 'hashi.automation-events/v1',
        instance_id: 'HASHI1', next_cursor: 105 });
    } },
    getActiveConnection: () => ({ id: 'different-connection' }),
    getConnection: (id) => ({ id, enabled: true }),
    ruleId: rule.rule_id,
    enabled: true,
  });
  assert.deepEqual(requested, ['connection1']);
  assert.equal(updated.enabled, true);
  assert.equal(updated.start_cursor, 105);
});

test('resume with HASHI offline keeps the rule paused and reports 503', async (t) => {
  const store = fixture(t);
  const rule = add(store);
  store.setEnabled(rule.rule_id, false, { cancelPending: true });
  const gateway = {
    async request() { throw new Error('connection refused'); },
  };
  await assert.rejects(
    () => setRuleEnabled({
      store, engine: {}, gateway,
      getActiveConnection: () => ({ id: 'connection1' }),
      ruleId: rule.rule_id, enabled: true,
    }),
    (error) => error.code === 'hea_resume_baseline_unavailable' && error.status === 503,
  );
  // No partial enable: the rule stays paused; the caller retries later.
  assert.equal(store.rule(rule.rule_id).enabled, false);
});

test('resume against a mismatched instance refuses the baseline', async (t) => {
  const store = fixture(t);
  const rule = add(store);
  store.setEnabled(rule.rule_id, false, { cancelPending: true });
  const gateway = {
    async request() {
      return new Response(JSON.stringify({
        ok: true, schema: 'hashi.automation-events/v1', instance_id: 'HASHI-OTHER',
        events: [], next_cursor: 5, latest_cursor: 5,
        reset_required: false, has_more: false,
      }), { status: 200 });
    },
  };
  await assert.rejects(
    () => setRuleEnabled({
      store, engine: {}, gateway,
      getActiveConnection: () => ({ id: 'connection1' }),
      ruleId: rule.rule_id, enabled: true,
    }),
    (error) => error.code === 'hea_event_source_mismatch',
  );
  assert.equal(store.rule(rule.rule_id).enabled, false);
});

test('disabling through setRuleEnabled cancels pre-admission Jobs only', async (t) => {
  const store = fixture(t);
  const rule = add(store);
  const [jobId] = store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: event(), cursor: 10, rules: [rule],
  });
  store.recordJob('job-admitting', {
    rule_id: rule.rule_id, canvas_id: 'main', connection_id: 'connection1',
    state: 'admitting', target_session_id: 'session-b', idempotency_key: 'hea:job-admitting',
    request_body: { idempotency_key: 'hea:job-admitting', prompt: 'x' },
  }, { durable: true });
  const updated = await setRuleEnabled({
    store, engine: {}, gateway: {},
    getActiveConnection: () => ({ id: 'connection1' }),
    ruleId: rule.rule_id, enabled: false,
  });
  assert.equal(updated.enabled, false);
  assert.equal(store.job(jobId).state, 'cancelled');
  const parked = store.job('job-admitting');
  assert.equal(parked.state, 'needs_reconciliation');
  assert.ok(parked.request_body);
});

test('disabling with a mismatched target instance is refused (never cross-instance pause)', async (t) => {
  const store = fixture(t);
  const rule = add(store); // instanceId 'HASHI1'
  await assert.rejects(
    () => setRuleEnabled({
      store, engine: {}, gateway: {},
      getActiveConnection: () => ({ id: 'connection1' }),
      ruleId: rule.rule_id, enabled: false, targetInstanceId: 'HASHI-OTHER',
    }),
    (error) => error.code === 'hea_instance_mismatch',
  );
  assert.equal(store.rule(rule.rule_id).enabled, true); // untouched
});

test('disabling with the matching target instance succeeds', async (t) => {
  const store = fixture(t);
  const rule = add(store); // instanceId 'HASHI1'
  const updated = await setRuleEnabled({
    store, engine: {}, gateway: {},
    getActiveConnection: () => ({ id: 'connection1' }),
    ruleId: rule.rule_id, enabled: false, targetInstanceId: 'HASHI1',
  });
  assert.equal(updated.enabled, false);
});

// --- Route-level: pause must not depend on the execution engine -------------

async function dispatchRouter(router, { method, path, body = null }) {
  const result = { status: 0, body: null };
  const req = {
    method,
    params: {},
    body: body ?? {},
    query: {},
    get(name) { return name === 'host' ? '127.0.0.1' : undefined; },
  };
  let settled;
  const done = new Promise((resolve) => { settled = resolve; });
  const res = {
    statusCode: 0,
    status(code) { this.statusCode = code; return this; },
    set() { return this; },
    json(payload) { result.body = payload; result.status = this.statusCode || 200; settled(); return this; },
    end() { settled(); return this; },
  };
  const segments = path.split('/').filter(Boolean);

  async function walk(index) {
    if (index >= router.stack.length) { settled(); return; }
    const layer = router.stack[index];
    if (!layer.route) {
      let next = false;
      await layer.handle(req, res, () => { next = true; });
      if (next) await walk(index + 1);
      return;
    }
    const routeSegments = layer.route.path.split('/').filter(Boolean);
    if (layer.route.methods && layer.route.methods[method.toLowerCase()]
        && routeSegments.length === segments.length) {
      const params = {};
      let match = true;
      for (let i = 0; i < routeSegments.length; i += 1) {
        if (routeSegments[i].startsWith(':')) params[routeSegments[i].slice(1)] = decodeURIComponent(segments[i]);
        else if (routeSegments[i] !== segments[i]) { match = false; break; }
      }
      if (match) {
        req.params = params;
        await layer.handle(req, res, () => {});
        await done;
        return;
      }
    }
    await walk(index + 1);
  }

  await walk(0);
  return result;
}

test('disabling a rule is not blocked when the execution engine cannot start', async (t) => {
  const store = fixture(t);
  const rule = add(store);
  const engine = {
    lifecycle: 'idle',
    running: new Set(),
    lastErrors: new Map(),
    isRunning() { return this.lifecycle === 'running'; },
    state() { return { role: this.lifecycle, connections: [], errors: {} }; },
    async activate() { throw new Error('engine boot failed'); },
    refresh() {},
  };
  const router = createHeaRouter({
    store,
    engine,
    gateway: {},
    getActiveConnection: () => ({ id: 'connection1' }),
  });
  const result = await dispatchRouter(router, {
    method: 'POST',
    path: `/${rule.rule_id}/enabled`,
    body: { enabled: false },
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);
  assert.equal(result.body.rule.enabled, false);
  assert.equal(store.rule(rule.rule_id).enabled, false);
});

// --- F60: rule creation must not require Agent catalogue / event feed availability --

function creationRouter(store, gateway) {
  const engine = {
    lifecycle: 'idle',
    running: new Set(),
    lastErrors: new Map(),
    isRunning() { return this.lifecycle === 'running'; },
    state() { return { role: this.lifecycle, connections: [], errors: {} }; },
    async activate() { this.lifecycle = 'running'; return true; },
    refresh() {},
  };
  return createHeaRouter({
    store,
    engine,
    gateway,
    getActiveConnection: () => ({ id: 'connection1' }),
  });
}

function authenticatedProbe() {
  return { online: true, authenticated: true, instance: { instance_id: 'HASHI1' } };
}

function baselineResponse(cursor = 42) {
  return new Response(JSON.stringify({
    ok: true, schema: 'hashi.automation-events/v1', instance_id: 'HASHI1',
    events: [], next_cursor: cursor, latest_cursor: cursor,
    reset_required: false, has_more: false,
  }), { status: 200 });
}

test('F60: creation succeeds with not-yet-known Agents and records pending validation', async (t) => {
  const store = fixture(t);
  const gateway = {
    async probe() { return authenticatedProbe(); },
    async request(apiPath) {
      if (apiPath === '/api/v1/agents') {
        return new Response(JSON.stringify({ ok: true, agents: [{ agent_id: 'someone-else' }] }), { status: 200 });
      }
      return baselineResponse();
    },
  };
  const router = creationRouter(store, gateway);
  const result = await dispatchRouter(router, { method: 'POST', path: '/', body: spec() });
  assert.equal(result.status, 201);
  assert.equal(result.body.ok, true);
  assert.equal(result.body.rule.enabled, true);
  assert.equal(result.body.rule.validation.state, 'pending');
  assert.equal(result.body.rule.validation.source_ok, false);
  assert.equal(result.body.rule.validation.target_ok, false);
  assert.equal(store.rule(result.body.rule.rule_id).enabled, true);
});

test('F60: creation survives an unavailable event feed by creating the rule disabled', async (t) => {
  const store = fixture(t);
  const gateway = {
    async probe() { return authenticatedProbe(); },
    async request(apiPath) {
      if (apiPath === '/api/v1/agents') {
        return new Response(JSON.stringify({ ok: true, agents: [
          { agent_id: 'agent-a' }, { agent_id: 'agent-b' }] }), { status: 200 });
      }
      throw new Error('event feed offline');
    },
  };
  const router = creationRouter(store, gateway);
  const result = await dispatchRouter(router, { method: 'POST', path: '/', body: spec() });
  assert.equal(result.status, 201);
  assert.equal(result.body.ok, true);
  assert.equal(result.body.rule.enabled, false);
  assert.equal(result.body.rule.validation.state, 'pending');
  assert.equal(result.body.rule.validation.cursor_ok, false);
  assert.equal(store.rule(result.body.rule.rule_id).enabled, false);
});

test('F60: enabling a rule created while the feed was down initialises the connection cursor', (t) => {
  const store = fixture(t);
  const rule = store.add(spec(), {
    connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0, enabled: false,
  });
  assert.equal(rule.enabled, false);
  assert.equal(store.cursor('connection1', 'HASHI1'), null);

  const enabled = store.setEnabled(rule.rule_id, true, { startCursor: 105 });
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.start_cursor, 105);
  assert.equal(store.cursor('connection1', 'HASHI1'), 105);

  // The cursor initialisation and the enable transition are one committed record.
  const reopened = new HeaStore({ root: path.dirname(store.file) });
  assert.equal(reopened.cursor('connection1', 'HASHI1'), 105);
  assert.equal(reopened.rule(rule.rule_id).enabled, true);
});

test('F60: enabling preserves an existing cursor used by other rules', (t) => {
  const store = fixture(t);
  store.markCursor('connection1', 'HASHI1', 9);
  const rule = store.add(spec(), {
    connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0, enabled: false,
  });
  store.setEnabled(rule.rule_id, true, { startCursor: 105 });
  assert.equal(store.cursor('connection1', 'HASHI1'), 9);
  assert.equal(store.rule(rule.rule_id).start_cursor, 105);
});
