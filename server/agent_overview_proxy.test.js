import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { fetchAgentOverview } from './agent_overview_proxy.js';

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));


test('agent overview proxy contains no HASHI storage or usage calculation knowledge', () => {
  const source = fs.readFileSync(path.join(currentDirectory, 'agent_overview_proxy.js'), 'utf8');
  assert.doesNotMatch(source, /node:fs|token_usage\.jsonl|sys_prompts\.json|parked_topics\.json|workzone\.json/u);
  assert.doesNotMatch(source, /input\s*\+\s*output|cost_usd\s*\+/u);
});


test('Workbench overview route uses the HASHI response without a local identity projection', () => {
  const source = fs.readFileSync(path.join(currentDirectory, 'index.js'), 'utf8');
  const route = source.slice(
    source.indexOf("app.get('/api/agents/:agentId/overview'"),
    source.indexOf("app.get('/api/agents/:agentId/commands'"),
  );
  assert.doesNotMatch(route, /agentMetadataProjection|connectionId/u);
});


test('agent overview is a transparent single-agent HASHI proxy', async () => {
  const requests = [];
  const payload = { ok: true, overview: { agent: { id: 'agent one' } } };
  const result = await fetchAgentOverview({
    bridgeApi: 'http://127.0.0.1:18800/',
    agentId: 'agent one',
    requestHeaders: {
      authorization: 'Bearer session-token',
      cookie: 'private-cookie',
    },
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    },
  });

  const overviewReq = requests.find(r => r.url.endsWith('/overview'));
  assert.ok(overviewReq);
  assert.equal(overviewReq.url, 'http://127.0.0.1:18800/api/agents/agent%20one/overview');
  assert.deepEqual(overviewReq.options.headers, { authorization: 'Bearer session-token' });
  assert.equal(overviewReq.options.cache, 'no-store');
  assert.equal(result.status, 200);
  assert.equal(result.contentType, 'application/json; charset=utf-8');
  assert.equal(JSON.parse(result.body).overview.agent.id, 'agent one');
});


test('agent overview preserves an upstream unavailable response', async () => {
  const result = await fetchAgentOverview({
    bridgeApi: 'http://127.0.0.1:18800',
    agentId: 'offline',
    fetchImpl: async () => new Response('{"ok":false}', {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    }),
  });

  assert.equal(result.status, 503);
  assert.equal(result.body, '{"ok":false}');
});


test('agent overview keeps the HASHI-owned identity unchanged', async () => {
  const authoritativeIdentity = {
    id: 'mimi', name: 'mimi', display_name: '咪咪', emoji: '🐱',
  };
  const fetchImpl = async (url) => {
    const target = String(url);
    if (target.includes('/overview')) {
      return jsonResponse({ ok: true, overview: { agent: { ...authoritativeIdentity } } });
    }
    if (target.endsWith('/api/agents')) {
      return jsonResponse({ ok: true, agents: [{ ...authoritativeIdentity }] });
    }
    if (target.endsWith('/api/health')) return jsonResponse({ ready: true });
    if (target.includes('/scheduler/jobs')) return jsonResponse({ jobs: [] });
    throw new Error(`unexpected fetch: ${target}`);
  };
  const result = await fetchAgentOverview({
    bridgeApi: 'http://instance',
    agentId: 'mimi',
    fetchImpl,
  });
  assert.deepEqual(JSON.parse(result.body).overview.agent, authoritativeIdentity);
});


test('agent overview prioritizes mode over type in hashi_status', async () => {
  const result = await fetchAgentOverview({
    bridgeApi: 'http://127.0.0.1:18800/',
    agentId: 'agent-1',
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes('/overview')) {
        return new Response(JSON.stringify({ ok: true, overview: { agent: { id: 'agent-1' } } }), { status: 200 });
      }
      if (u.includes('/api/agents')) {
        return new Response(JSON.stringify({ ok: true, agents: [{ id: 'agent-1', type: 'flex', mode: 'fixed' }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ ready: true }), { status: 200 });
    },
  });

  const parsed = JSON.parse(result.body);
  assert.equal(parsed.overview.hashi_status.mode, 'fixed');
});


function jsonResponse(value) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    json: async () => value,
    text: async () => JSON.stringify(value),
  };
}

async function activityStateFor(agentData) {
  const fetchImpl = async (url) => {
    const target = String(url);
    if (target.includes('/overview')) {
      return jsonResponse({ overview: { agent: { id: 'agent-1', status: 'online', online: true } } });
    }
    if (target.endsWith('/api/health')) {
      return jsonResponse({ ready: true, agent_status: 'online' });
    }
    if (target.endsWith('/api/agents')) {
      return jsonResponse({ agents: [agentData] });
    }
    if (target.includes('/scheduler/jobs')) {
      return jsonResponse({ jobs: [] });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };
  const result = await fetchAgentOverview({
    bridgeApi: 'http://instance',
    agentId: 'agent-1',
    fetchImpl,
  });
  return JSON.parse(result.body).overview.hashi_status.activity;
}

async function overviewProjectionFor({ agentData = {}, health = { ready: true }, jobs = [] } = {}) {
  const fetchImpl = async (url) => {
    const target = String(url);
    if (target.includes('/overview')) {
      return jsonResponse({ overview: { agent: { id: 'agent-1', status: 'online', online: true } } });
    }
    if (target.endsWith('/api/health')) return jsonResponse(health);
    if (target.endsWith('/api/agents')) return jsonResponse({ agents: [{ id: 'agent-1', ...agentData }] });
    if (target.includes('/scheduler/jobs')) return jsonResponse({ jobs });
    throw new Error(`unexpected fetch: ${target}`);
  };
  const result = await fetchAgentOverview({
    bridgeApi: 'http://instance',
    agentId: 'agent-1',
    fetchImpl,
  });
  return JSON.parse(result.body).overview;
}

test('agent overview uses the authoritative runtime status for delivery blocking', async () => {
  const staleFlag = await overviewProjectionFor({
    agentData: { status: 'online', telegram_delivery_blocked: true },
  });
  assert.equal(staleFlag.hashi_status.delivery.blocked, false);
  assert.equal(staleFlag.hashi_status.delivery.status, 'healthy');

  const activeBlock = await overviewProjectionFor({
    agentData: {
      status: 'delivery-blocked',
      telegram_delivery_blocked: false,
      telegram_delivery_blocked_until: '2026-09-19T21:00:00+10:00',
      telegram_delivery_failover_agent: 'agent2',
    },
  });
  assert.equal(activeBlock.hashi_status.delivery.blocked, true);
  assert.equal(activeBlock.hashi_status.delivery.status, 'blocked');
  assert.equal(activeBlock.hashi_status.delivery.blocked_until, '2026-09-19T21:00:00+10:00');
  assert.equal(activeBlock.hashi_status.delivery.failover_agent, 'agent2');
});

test('agent overview excludes instance-wide health reasons and projects scheduler definitions', async () => {
  const overview = await overviewProjectionFor({
    agentData: { online: true },
    health: {
      ready: false,
      degraded: true,
      status: 'degraded',
      issues: [{
        code: 'remote_already_running_degraded',
        component: 'remote',
        summary: 'Remote/HChat is degraded.',
        cause: 'Trusted handshaking is degraded.',
        impact: 'Remote/HChat cannot connect.',
        unaffected: ['Workbench', 'API'],
      }],
    },
    jobs: [{
      kind: 'cron',
      job_id: 'email-agent-1-mail-weekday-0000',
      enabled: true,
      job: {
        id: 'email-agent-1-mail-weekday-0000',
        schedule: '0 0 * * 1-5',
        timezone: 'Australia/Sydney',
        action: 'enqueue_prompt',
        note: 'Work email briefing · weekdays 00:00',
      },
    }],
  });

  assert.equal(overview.hashi_status.health.state, 'healthy');
  assert.equal(overview.hashi_status.health.issue_code, null);
  assert.deepEqual(overview.hashi_status.health.issue_unaffected, []);
  assert.equal(overview.jobs.active_count, 1);
  assert.deepEqual(overview.jobs.items[0], {
    id: 'email-agent-1-mail-weekday-0000',
    kind: 'cron',
    enabled: true,
    schedule: '0 0 * * 1-5',
    interval_seconds: null,
    timezone: 'Australia/Sydney',
    action: 'enqueue_prompt',
    note: 'Work email briefing · weekdays 00:00',
    deletion_revision: null,
  });
});

test('overview preserves the confirmed job revision and marks an unavailable scheduler honestly', async () => {
  const revision = 'a'.repeat(64);
  const view = await overviewProjectionFor({ jobs: [
    { kind:'cron', job_id:'one', enabled:false, deletion_revision:revision },
    { kind:'cron', job_id:'two', enabled:false, deletion_revision:'not-a-revision' },
  ] });
  assert.equal(view.jobs.items[0].deletion_revision, revision);
  assert.equal(view.jobs.items[1].deletion_revision, null);
  const result = await fetchAgentOverview({
    agentId:'agent-1', bridgeApi:'http://instance',
    fetchImpl:async url => String(url).includes('/overview')
      ? jsonResponse({overview:{agent:{id:'agent-1'}}})
      : String(url).includes('/scheduler/jobs')
        ? new Response('',{status:503}) : jsonResponse({}),
  });
  assert.equal(JSON.parse(result.body).overview.jobs.available, false);
});

test('an Agent-specific Telegram warning is not repeated as a global failure for every Agent', async () => {
  const health = {
    ready: false,
    degraded: true,
    status: 'degraded',
    issues: [{
      code: 'agent_telegram_unavailable',
      component: 'telegram',
      severity: 'warning',
      summary: '1 agent(s) have no active Telegram connection.',
      details: { agents: ['temp'] },
    }],
    failed_agents: 0,
    startup: { services_ready: true, failed_agents: 0 },
  };
  const unaffected = await overviewProjectionFor({
    agentData: { channels: { telegram: true } },
    health,
  });
  assert.equal(unaffected.hashi_status.health.state, 'healthy');
  assert.equal(unaffected.hashi_status.health.issue_code, null);

  const affected = await overviewProjectionFor({
    agentData: {
      online: true,
      channels: { telegram: false },
      telegram_connector_permanent_failure: 'invalid_token',
    },
    health: {
      ...health,
      issues: [{ ...health.issues[0], details: { agents: ['agent-1'] } }],
    },
  });
  assert.equal(affected.hashi_status.health.state, 'attention');
  assert.equal(affected.hashi_status.health.issue_code, 'agent_telegram_unavailable');
  assert.equal(affected.hashi_status.health.issue_summary, null);
  assert.equal(affected.hashi_status.health.issue_reason, 'invalid_token');

  const recovered = await overviewProjectionFor({
    agentData: { online: true, channels: { telegram: true } },
    health: {
      ...health,
      issues: [{ ...health.issues[0], details: { agents: ['agent-1'] } }],
    },
  });
  assert.equal(recovered.hashi_status.health.state, 'healthy');
  assert.equal(recovered.hashi_status.health.issue_code, null);
});

test('agent overview activity is idle only when every busy signal is absent', async () => {
  const idle = await activityStateFor({
    id: 'agent-1',
    worker_phase: 'idle',
    queue_depth: 0,
    is_generating: false,
    current_request_meta: null,
  });
  assert.deepEqual(idle, { state: 'idle', queue_depth: 0 });
});

test('agent overview activity treats in-service worker phase Active as idle when no generation is active', async () => {
  const activeIdle = await activityStateFor({
    id: 'agent-1',
    worker_phase: 'Active',
    queue_depth: 0,
    is_generating: false,
    current_request_meta: null,
  });
  assert.deepEqual(activeIdle, { state: 'idle', queue_depth: 0 });
});

test('agent overview activity turns busy on any single working signal', async () => {
  const cases = [
    [{ is_generating: true }, { state: 'busy', queue_depth: 0 }],
    [{ current_request_meta: { request_id: 'r1' } }, { state: 'busy', queue_depth: 0 }],
    [{ current_request_meta: 'req-1' }, { state: 'busy', queue_depth: 0 }],
    [{ worker_phase: '  working  ' }, { state: 'busy', queue_depth: 0 }],
    [{ worker_phase: 'running' }, { state: 'busy', queue_depth: 0 }],
    [{ worker_phase: 'generating' }, { state: 'busy', queue_depth: 0 }],
    [{ worker_phase: 'busy' }, { state: 'busy', queue_depth: 0 }],
    [{ queue_depth: 3 }, { state: 'busy', queue_depth: 3 }],
  ];
  for (const [extra, expected] of cases) {
    const activity = await activityStateFor({
      id: 'agent-1',
      worker_phase: 'idle',
      queue_depth: 0,
      ...extra,
    });
    assert.deepEqual(activity, expected);
  }
});

test('agent overview ignores empty request metadata and preserves queue depth', async () => {
  const emptyObject = await activityStateFor({
    id: 'agent-1',
    worker_phase: 'idle',
    queue_depth: 0,
    current_request_meta: {},
  });
  assert.deepEqual(emptyObject, { state: 'idle', queue_depth: 0 });

  const emptyArray = await activityStateFor({
    id: 'agent-1',
    worker_phase: 'idle',
    queue_depth: 0,
    current_request_meta: [],
  });
  assert.deepEqual(emptyArray, { state: 'idle', queue_depth: 0 });

  const queued = await activityStateFor({
    id: 'agent-1',
    worker_phase: 'idle',
    queue_depth: 7,
  });
  assert.deepEqual(queued, { state: 'busy', queue_depth: 7 });
});

test('agent overview reports an unknown runtime state when the roster read fails', async () => {
  const result = await fetchAgentOverview({
    bridgeApi: 'http://instance',
    agentId: 'agent-1',
    fetchImpl: async (url) => {
      const target = String(url);
      if (target.includes('/overview')) {
        return jsonResponse({ overview: { agent: { id: 'agent-1', status: 'online', online: true } } });
      }
      if (target.endsWith('/api/health')) return jsonResponse({ ready: true, agent_status: 'online' });
      if (target.endsWith('/api/agents')) {
        // Roster read fails: no per-agent entry is available.
        return { ok: false, status: 503, headers: { get: () => 'application/json' }, json: async () => ({ ok: false }), text: async () => '{}' };
      }
      if (target.includes('/scheduler/jobs')) return jsonResponse({ jobs: [] });
      throw new Error(`unexpected fetch: ${target}`);
    },
  });

  const hashiStatus = JSON.parse(result.body).overview.hashi_status;
  assert.equal(hashiStatus.available, false);
  assert.equal(hashiStatus.mode, 'unknown');
  assert.deepEqual(hashiStatus.activity, { state: 'unknown', queue_depth: null });
  assert.equal(hashiStatus.health.ready, false);
  assert.equal(hashiStatus.health.degraded, true);
});


async function statusSectionResult(fetchImpl) {
  return fetchAgentOverview({
    bridgeApi: 'http://instance',
    agentId: 'agent-1',
    fetchImpl,
    section: 'status',
  });
}

function rosterResponse({ ok = true, status = 200, value = null, jsonError = false } = {}) {
  return {
    ok,
    status,
    headers: { get: () => 'application/json' },
    json: async () => { if (jsonError) throw new SyntaxError('bad json'); return value; },
    text: async () => JSON.stringify(value),
  };
}

test('status section returns unavailable on a temporary roster 503 (P1-03)', async () => {
  const result = await statusSectionResult(async (url) => {
    const target = String(url);
    if (target.endsWith('/api/agents')) return rosterResponse({ ok: false, status: 503 });
    if (target.endsWith('/api/health')) return jsonResponse({ ready: true });
    throw new Error(`unexpected fetch: ${target}`);
  });
  assert.equal(result.status, 503);
  assert.deepEqual(JSON.parse(result.body), { ok: false, error_code: 'agent_overview_roster_unavailable' });
});

test('status section returns unavailable on a roster network exception (P1-03)', async () => {
  const result = await statusSectionResult(async (url) => {
    const target = String(url);
    if (target.endsWith('/api/agents')) throw new Error('network down');
    if (target.endsWith('/api/health')) return jsonResponse({ ready: true });
    throw new Error(`unexpected fetch: ${target}`);
  });
  assert.equal(result.status, 503);
  assert.deepEqual(JSON.parse(result.body), { ok: false, error_code: 'agent_overview_roster_unavailable' });
});

test('status section returns invalid_response on malformed roster JSON (P1-03)', async () => {
  const result = await statusSectionResult(async (url) => {
    const target = String(url);
    if (target.endsWith('/api/agents')) return rosterResponse({ ok: true, status: 200, jsonError: true });
    if (target.endsWith('/api/health')) return jsonResponse({ ready: true });
    throw new Error(`unexpected fetch: ${target}`);
  });
  assert.equal(result.status, 502);
  assert.deepEqual(JSON.parse(result.body), { ok: false, error_code: 'agent_overview_invalid_response' });
});

test('status section returns not_found when the Agent is absent from the roster (P1-03)', async () => {
  const result = await statusSectionResult(async (url) => {
    const target = String(url);
    if (target.endsWith('/api/agents')) return rosterResponse({ value: { agents: [{ id: 'other' }] } });
    if (target.endsWith('/api/health')) return jsonResponse({ ready: true });
    throw new Error(`unexpected fetch: ${target}`);
  });
  assert.equal(result.status, 404);
  assert.deepEqual(JSON.parse(result.body), { ok: false, error_code: 'agent_not_found' });
});

test('status section preserves an authentication failure instead of converting it (P1-03)', async () => {
  const result = await statusSectionResult(async (url) => {
    const target = String(url);
    if (target.endsWith('/api/agents')) {
      return { ok: false, status: 403, headers: { get: () => 'application/json' }, json: async () => ({}), text: async () => '{"ok":false}' };
    }
    if (target.endsWith('/api/health')) return jsonResponse({ ready: true });
    throw new Error(`unexpected fetch: ${target}`);
  });
  assert.equal(result.status, 403);
  assert.equal(result.body, '{"ok":false}');
});

test('status section projects the current runtime when the roster is healthy (P1-03)', async () => {
  const result = await statusSectionResult(async (url) => {
    const target = String(url);
    if (target.endsWith('/api/agents')) {
      return rosterResponse({ value: { agents: [{ id: 'agent-1', online: true, status: 'online', worker_phase: 'idle', queue_depth: 0 }] } });
    }
    if (target.endsWith('/api/health')) return jsonResponse({ ready: true });
    throw new Error(`unexpected fetch: ${target}`);
  });
  assert.equal(result.status, 200);
  const parsed = JSON.parse(result.body);
  assert.equal(parsed.overview.hashi_status.available, true);
  assert.deepEqual(parsed.overview.hashi_status.activity, { state: 'idle', queue_depth: 0 });
});

test('a healthy roster stays visible when the health projection cannot be read', async () => {
  const cases = [
    { status: 503, code: 'health_unavailable' },
    { status: 401, code: 'health_unauthorized' },
    { status: 403, code: 'health_unauthorized' },
  ];
  for (const { status, code } of cases) {
    const result = await fetchAgentOverview({
      bridgeApi: 'http://instance',
      agentId: 'agent-1',
      fetchImpl: async (url) => {
        const target = String(url);
        if (target.includes('/overview')) {
          return jsonResponse({ overview: { agent: { id: 'agent-1' } } });
        }
        if (target.endsWith('/api/agents')) {
          return jsonResponse({ agents: [{ id: 'agent-1', online: true, status: 'online', worker_phase: 'idle', queue_depth: 0 }] });
        }
        if (target.endsWith('/api/health')) return rosterResponse({ ok: false, status, value: { ok: false } });
        if (target.includes('/scheduler/jobs')) return jsonResponse({ jobs: [] });
        throw new Error(`unexpected fetch: ${target}`);
      },
    });
    const status_body = JSON.parse(result.body).overview.hashi_status;
    // Online status is projected independently from the health read.
    assert.equal(status_body.available, true);
    assert.deepEqual(status_body.activity, { state: 'idle', queue_depth: 0 });
    assert.notEqual(status_body.health.state, 'healthy');
    assert.equal(status_body.health.state, 'unavailable');
    assert.equal(status_body.health.ready, false);
    assert.equal(status_body.health.degraded, true);
    assert.equal(status_body.health.issue_code, code);
    assert.ok(status_body.health.issue_summary, 'an unavailable health read needs a summary');
  }
});


test('the status section reports an unreadable health projection as unavailable', async () => {
  const result = await statusSectionResult(async (url) => {
    const target = String(url);
    if (target.endsWith('/api/agents')) {
      return rosterResponse({ value: { agents: [{ id: 'agent-1', online: true, status: 'online', worker_phase: 'idle', queue_depth: 0 }] } });
    }
    if (target.endsWith('/api/health')) return rosterResponse({ ok: false, status: 503, value: { ok: false } });
    throw new Error(`unexpected fetch: ${target}`);
  });
  const health = JSON.parse(result.body).overview.hashi_status.health;
  assert.equal(health.state, 'unavailable');
  assert.equal(health.issue_code, 'health_unavailable');
  assert.equal(health.ready, false);
});


test('health recovers to the latest instance projection after a failed read', async () => {
  let healthStatus = 503;
  const result = await fetchAgentOverview({
    bridgeApi: 'http://instance',
    agentId: 'agent-1',
    fetchImpl: async (url) => {
      const target = String(url);
      if (target.includes('/overview')) return jsonResponse({ overview: { agent: { id: 'agent-1' } } });
      if (target.endsWith('/api/agents')) {
        return jsonResponse({ agents: [{ id: 'agent-1', online: true, status: 'online', worker_phase: 'idle', queue_depth: 0 }] });
      }
      if (target.endsWith('/api/health')) {
        if (healthStatus !== 200) return rosterResponse({ ok: false, status: healthStatus, value: { ok: false } });
        return jsonResponse({ ready: true, startup: { services_ready: true }, issues: [] });
      }
      if (target.includes('/scheduler/jobs')) return jsonResponse({ jobs: [] });
      throw new Error(`unexpected fetch: ${target}`);
    },
  });
  assert.equal(JSON.parse(result.body).overview.hashi_status.health.state, 'unavailable');

  healthStatus = 200;
  const recovered = await fetchAgentOverview({
    bridgeApi: 'http://instance',
    agentId: 'agent-1',
    fetchImpl: async (url) => {
      const target = String(url);
      if (target.includes('/overview')) return jsonResponse({ overview: { agent: { id: 'agent-1' } } });
      if (target.endsWith('/api/agents')) {
        return jsonResponse({ agents: [{ id: 'agent-1', online: true, status: 'online', worker_phase: 'idle', queue_depth: 0 }] });
      }
      if (target.endsWith('/api/health')) {
        if (healthStatus !== 200) return rosterResponse({ ok: false, status: healthStatus, value: { ok: false } });
        return jsonResponse({ ready: true, startup: { services_ready: true }, issues: [] });
      }
      if (target.includes('/scheduler/jobs')) return jsonResponse({ jobs: [] });
      throw new Error(`unexpected fetch: ${target}`);
    },
  });
  const health = JSON.parse(recovered.body).overview.hashi_status.health;
  assert.equal(health.state, 'healthy');
  assert.equal(health.ready, true);
  assert.equal(health.degraded, false);
});
