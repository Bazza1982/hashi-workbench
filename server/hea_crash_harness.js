/**
 * HEA crash-injection harness (child process).
 *
 * Modes (env HEA_MODE):
 *  - register: seed one rule + one registered event Job, print REGISTERED,
 *    then exit. The parent test hard-kills the process to simulate a crash
 *    after durable registration but before admission.
 *  - run: start the engine against a file-backed fake HASHI. If
 *    HEA_TEST_CRASH_POINT is set, the engine exits 97 at that phase; otherwise
 *    it runs until every Job is terminal, prints DONE and exits 0.
 *
 * The fake gateway keeps admissions in gateway-admissions.json inside
 * HEA_ROOT so post-crash reconciliation exercises the real engine path.
 */
import fs from 'node:fs';
import path from 'node:path';

import { HeaStore } from './hea_store.js';
import { HeaEngine } from './hea_engine.js';

const root = process.env.HEA_ROOT;
if (!root) {
  process.stderr.write('HEA_ROOT missing\n');
  process.exit(2);
}
const admissionsFile = path.join(root, 'gateway-admissions.json');
const readAdmissions = () => {
  try { return JSON.parse(fs.readFileSync(admissionsFile, 'utf8')); } catch { return { admissions: {} }; }
};
const writeAdmissions = (data) => {
  const temporary = `${admissionsFile}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(data, null, 2));
  fs.renameSync(temporary, admissionsFile);
};

const store = new HeaStore({ root });
const ok = (body, status = 200) => new Response(JSON.stringify(body), { status });
const gateway = {
  async probe() {
    return { id: 'connection1', online: true, authenticated: true, instance: { instance_id: 'HASHI1' } };
  },
  async request(apiPath, init = {}) {
    if (apiPath.includes('/api/v1/automation/events')) {
      return ok({
        schema: 'hashi.automation-events/v1', instance_id: 'HASHI1',
        events: [], next_cursor: 100, latest_cursor: 100,
        reset_required: false, has_more: false,
      });
    }
    if (apiPath.includes('/primary-session')) {
      return ok({ ok: true, session: { session_id: 'session-b', agent_id: 'agent-b', context_generation: 1 } });
    }
    if (apiPath.includes('/runs/by-idempotency')) {
      const key = decodeURIComponent(apiPath.match(/idempotency_key=([^&]+)/)?.[1] || '');
      const data = readAdmissions();
      return ok({ ok: true, session_id: 'session-b', idempotency_key: key, run: data.admissions[key] || null });
    }
    if (apiPath.endsWith('/runs') && init.method === 'POST') {
      const body = JSON.parse(init.body);
      const data = readAdmissions();
      let run = data.admissions[body.idempotency_key];
      if (!run) {
        run = {
          run_id: `run-${Object.keys(data.admissions).length + 1}`,
          session_id: 'session-b', state: 'queued',
          idempotency_key: body.idempotency_key,
        };
        data.admissions[body.idempotency_key] = run;
        writeAdmissions(data);
      }
      return ok({
        ok: true, session_id: 'session-b', run_id: run.run_id,
        message_id: 'msg-1', request_id: 'req-1', state: 'queued',
      }, 202);
    }
    return ok({ ok: false, code: 'unexpected', error: apiPath }, 404);
  },
};

const mode = process.env.HEA_MODE || 'run';

if (mode === 'register') {
  const rule = store.add({
    canvas_id: 'main', source_agent_id: 'agent-a', target_agent_id: 'agent-b',
    event_type: 'agent.run.completed', prompt: 'fixed prompt',
  }, { connectionId: 'connection1', instanceId: 'HASHI1', startCursor: 0 });
  store.registerEventMatches({
    connectionId: 'connection1', instanceId: 'HASHI1',
    event: {
      cursor: 10, type: 'agent.run.completed', agent_id: 'agent-a',
      event_id: 'source-event-1', run_id: 'run-1', session_id: 'session-1',
      occurred_at: '2026-11-20T00:00:00.000Z', automation_origin: false,
    },
    cursor: 10, rules: [rule],
  });
  process.stdout.write(`REGISTERED ${rule.rule_id}\n`);
  process.exit(0);
}

const engine = new HeaEngine({
  store, gateway, registry: {},
});
await engine.start();
const poll = setInterval(async () => {
  const stats = store.jobStats();
  const busy = stats.pending || stats.preparing || stats.ready || stats.admitting
    || stats.retry_pending || stats.needs_reconciliation;
  if (!busy) {
    clearInterval(poll);
    await engine.stop();
    process.stdout.write(`DONE ${JSON.stringify(store.jobStats())}\n`);
    process.exit(0);
  }
}, 150);
