import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { fingerprintText } from '../shared/chat_draft_contract.js';
import { compileCanvasWorkflow, materializeWorkflowPackage } from './workflow_package.js';
import { WorkflowRunStore } from './workflow_run_store.js';

const REPOSITORY_ROOT = fileURLToPath(new URL('../', import.meta.url));

function packageFixture(root) {
  const document = {
    schema_version: 3,
    id: 'live-run',
    title: 'Live run',
    revision: 1,
    nodes: [
      { id: 'agent-writer', type: 'agent', data: { agent_id: 'writer', title: 'Writer' } },
      { id: 'write', type: 'task', data: { agent_id: 'writer', title: 'Write', text: 'Write.' } },
    ],
    edges: [],
  };
  const built = compileCanvasWorkflow(document);
  const packageRoot = path.join(root, 'packages');
  materializeWorkflowPackage(built, packageRoot);
  return { built, packageRoot };
}

class FakePipe extends EventEmitter {
  constructor() {
    super();
    this.destroyed = false;
    this.writes = [];
  }

  setEncoding() {}
  write(value) { this.writes.push(value); return true; }
  destroy(error) { this.destroyed = true; if (error) this.emit('captured-error', error); }
}

function liveFixture(t, { loseSessionReply = false, failSessionRead = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hashi-workflow-live-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const { built, packageRoot } = packageFixture(root);
  const connection = { id: 'a', remote_url: 'https://a.example', enabled: true };
  const registry = {
    get(id) { if (id !== 'a') throw new Error('missing'); return connection; },
    active() { return connection; },
    sharedToken() { return 'token-a'; },
  };
  const requests = [];
  const gateway = {
    async probe() {
      return {
        online: true,
        authenticated: true,
        instance: { instance_id: 'instance-a' },
      };
    },
    async request(apiPath, init, connectionId) {
      requests.push({ apiPath, init, connectionId });
      if (loseSessionReply && init.method === 'POST') {
        throw new Error('injected lost Session reply');
      }
      if (failSessionRead && init.method === 'GET') {
        throw new Error('injected Session verification outage');
      }
      return new Response(JSON.stringify({
        ok: true,
        session: {
          session_id: 'session-writer',
          owner_id: 'owner-a',
          agent_id: 'writer',
          context_generation: 1,
        },
      }), { status: init.method === 'POST' ? 201 : 200, headers: { 'Content-Type': 'application/json' } });
    },
  };
  const spawns = [];
  const spawnImpl = (command, args, options) => {
    const child = new EventEmitter();
    child.pid = 999_999;
    child.stdio = [null, null, null, new FakePipe(), new FakePipe()];
    child.kill = () => true;
    spawns.push({ command, args, options, child });
    return child;
  };
  const store = new WorkflowRunStore({
    packageRoot,
    runsRoot: path.join(root, 'runs'),
    repositoryRoot: REPOSITORY_ROOT,
    spawnImpl,
    connectionRegistry: registry,
    hashiGateway: gateway,
  });
  const target = {
    connection_id: 'a',
    remote_url: 'https://a.example',
    authorization_namespace: fingerprintText('token-a'),
    authenticated_instance_id: 'instance-a',
  };
  return { built, requests, spawns, store, target };
}

test('live submission binds one dedicated Session and launches a secret-free managed pipe', async (t) => {
  const value = liveFixture(t);
  const input = {
    submission_id: 'live-once',
    package_sha256: value.built.manifest.package_sha256,
    mode: 'live',
    confirmed: true,
    invocation_target: value.target,
  };
  const first = await value.store.submit(input);
  assert.equal(first.setup_status, 'ready');
  assert.equal(first.target_connection_id, 'a');
  assert.equal(value.requests.length, 2);
  assert.equal(value.requests[0].apiPath, '/api/v1/sessions');
  assert.equal(value.requests[1].apiPath, '/api/v1/sessions/session-writer');
  assert.equal(value.spawns.length, 1);
  assert.deepEqual(value.spawns[0].options.stdio.slice(3), ['pipe', 'pipe']);
  assert.equal(value.spawns[0].options.env.HASHI_WORKFLOW_GATEWAY_FD, '3');
  assert.equal(value.spawns[0].options.env.HASHI_WORKFLOW_GATEWAY_RESPONSE_FD, '4');
  assert.equal(value.spawns[0].options.env.HASHI_REMOTE_SHARED_TOKEN, undefined);
  const binding = JSON.parse(value.spawns[0].options.env.HASHI_WORKFLOW_BINDING_JSON);
  assert.equal(binding.target.connection_id, 'a');
  assert.equal(binding.sessions.writer.session_id, 'session-writer');

  const repeated = await value.store.submit(input);
  assert.equal(repeated.reused, true);
  assert.equal(repeated.run_id, first.run_id);
  assert.equal(value.requests.length, 2);
  assert.equal(value.spawns.length, 1);
});

test('unknown Session setup outcome is persisted and never automatically repeated', async (t) => {
  const value = liveFixture(t, { loseSessionReply: true });
  const input = {
    submission_id: 'live-session-unknown',
    package_sha256: value.built.manifest.package_sha256,
    mode: 'live',
    confirmed: true,
    invocation_target: value.target,
  };
  await assert.rejects(
    value.store.submit(input),
    (error) => error.code === 'workflow_session_setup_outcome_unknown'
      && error.details?.outcome_unknown === true,
  );
  const repeated = await value.store.submit(input);
  assert.equal(repeated.setup_status, 'reconciliation_required');
  assert.equal(repeated.reused, true);
  assert.equal(value.requests.length, 1);
  assert.equal(value.spawns.length, 0);
});

test('Session read failure preserves the candidate identity and never launches or recreates it', async (t) => {
  const value = liveFixture(t, { failSessionRead: true });
  const input = {
    submission_id: 'live-session-read-unknown',
    package_sha256: value.built.manifest.package_sha256,
    mode: 'live',
    confirmed: true,
    invocation_target: value.target,
  };
  await assert.rejects(
    value.store.submit(input),
    (error) => error.code === 'workflow_session_setup_outcome_unknown',
  );
  const run = await value.store.submit(input);
  assert.equal(run.setup_status, 'reconciliation_required');
  const ledger = JSON.parse(fs.readFileSync(value.store.submissionsPath, 'utf8'));
  const record = Object.values(ledger.submissions)
    .find((item) => item.run_id === run.run_id);
  assert.equal(record.session_setup.writer.phase, 'outcome_unknown');
  assert.equal(record.session_setup.writer.session_id, 'session-writer');
  assert.equal(value.requests.length, 2);
  assert.equal(value.spawns.length, 0);
});

test('resume rejects a host binding that differs from the persisted runner binding', async (t) => {
  const value = liveFixture(t);
  const first = await value.store.submit({
    submission_id: 'live-binding-conflict',
    package_sha256: value.built.manifest.package_sha256,
    mode: 'live',
    confirmed: true,
    invocation_target: value.target,
  });
  const runDir = path.join(value.store.runsRoot, first.run_id);
  fs.writeFileSync(path.join(runDir, 'state.json'), JSON.stringify({
    run_id: first.run_id,
    workflow_status: 'running',
    meta: {
      fc_invocation: {
        schema_version: 1,
        target: { ...value.target, connection_id: 'different' },
        sessions: {
          writer: {
            agent_id: 'writer',
            session_id: 'session-writer',
            owner_id: 'owner-a',
            context_generation: 1,
          },
        },
      },
    },
    steps: {},
  }), 'utf8');
  assert.throws(
    () => value.store.control(first.run_id, 'resume'),
    (error) => error.code === 'workflow_reconciliation_required',
  );
  assert.equal(value.spawns.length, 1);
});

test('an unreadable submission ledger fails closed before any remote or child effect', async (t) => {
  const value = liveFixture(t);
  fs.mkdirSync(path.dirname(value.store.submissionsPath), { recursive: true });
  fs.writeFileSync(value.store.submissionsPath, '{not-json', 'utf8');
  assert.throws(
    () => value.store.submit({
      submission_id: 'ledger-corrupt',
      package_sha256: value.built.manifest.package_sha256,
      mode: 'live',
      confirmed: true,
      invocation_target: value.target,
    }),
    (error) => error.code === 'workflow_submission_ledger_unreadable',
  );
  assert.equal(value.requests.length, 0);
  assert.equal(value.spawns.length, 0);
});
