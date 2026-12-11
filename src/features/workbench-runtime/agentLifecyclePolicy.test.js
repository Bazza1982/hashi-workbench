import assert from 'node:assert/strict';
import test from 'node:test';

import {
  agentLifecyclePendingText,
  agentLifecycleReached,
  agentLifecycleResponseOutcome,
  reconcileAgentLifecycle,
} from './agentLifecyclePolicy.js';

test('pending lifecycle copy distinguishes starting from stopping', () => {
  const text = {
    lifecycleChanging: 'Updating', lifecycleStarting: 'Starting', lifecycleStopping: 'Stopping',
  };
  assert.equal(agentLifecyclePendingText({ pending: true, targetActive: true }, text), 'Starting');
  assert.equal(agentLifecyclePendingText({ pending: true, targetActive: false }, text), 'Stopping');
  assert.equal(agentLifecyclePendingText({ pending: true }, text), 'Updating');
  assert.equal(agentLifecyclePendingText({ pending: false, targetActive: true }, text), '');
});

test('activation requires both configured active state and a live runtime', () => {
  assert.equal(agentLifecycleReached({ isActive: true, online: false, status: 'offline' }, true), false);
  assert.equal(agentLifecycleReached({ is_active: true, online: true, status: 'online' }, true), true);
  assert.equal(agentLifecycleReached({ isActive: false, online: false, status: 'inactive' }, false), true);
  assert.equal(agentLifecycleReached({ isActive: false, online: true, status: 'running' }, false), false);
});

test('typed 202 lifecycle response is pending rather than a terminal success or failure', () => {
  assert.equal(agentLifecycleResponseOutcome(
    { status: 202, ok: true },
    { ok: true, pending: true, outcome: 'unknown' },
  ), 'pending');
  assert.equal(agentLifecycleResponseOutcome({ status: 200, ok: true }, { ok: true }), 'succeeded');
  assert.equal(agentLifecycleResponseOutcome({ status: 502, ok: false }, { ok: false }), 'failed');
});

test('starting is never projected as activation success, including legacy HTTP 200 responses', () => {
  assert.equal(agentLifecycleResponseOutcome(
    { status: 202, ok: true },
    { ok: true, lifecycle: { status: 'starting' } },
  ), 'pending');
  assert.equal(agentLifecycleResponseOutcome(
    { status: 200, ok: true },
    { ok: true, lifecycle: { status: 'starting' } },
  ), 'pending');
  assert.equal(agentLifecycleResponseOutcome(
    { status: 200, ok: true },
    { ok: true, status: 'online', lifecycle: { status: 'online' } },
  ), 'succeeded');
});

test('client timeout reconciles a backend that becomes active later without resubmitting', async () => {
  const snapshots = [
    { agents: [{ id: 'phd_1', isActive: true, online: false, status: 'offline' }] },
    { agents: [{ id: 'phd_1', isActive: true, online: true, status: 'online' }] },
  ];
  let reads = 0;
  let clock = 0;
  const outcome = await reconcileAgentLifecycle({
    agentId: 'phd_1',
    targetActive: true,
    fetchConfig: async () => snapshots[Math.min(reads++, snapshots.length - 1)],
    wait: async (duration) => { clock += duration; },
    now: () => clock,
    timeoutMs: 10_000,
    intervalMs: 100,
  });

  assert.equal(outcome.status, 'succeeded');
  assert.equal(outcome.attempts, 2);
  assert.equal(reads, 2, 'reconciliation performs read-only state checks');
});

test('reconciliation remains outcome-unknown when the authoritative state never converges', async () => {
  let clock = 0;
  const outcome = await reconcileAgentLifecycle({
    agentId: 'phd_1',
    targetActive: true,
    fetchConfig: async () => ({
      agents: [{ id: 'phd_1', isActive: true, online: false, status: 'offline' }],
    }),
    wait: async (duration) => { clock += duration; },
    now: () => clock,
    timeoutMs: 250,
    intervalMs: 100,
  });

  assert.equal(outcome.status, 'unknown');
  assert.ok(outcome.attempts >= 2);
});

test('reconciliation stops immediately when the authoritative lifecycle reports failed', async () => {
  let polls = 0;
  const result = await reconcileAgentLifecycle({
    agentId: 'agent-1',
    targetActive: true,
    fetchConfig: async () => {
      polls += 1;
      return {
        agents: [{
          id: 'agent-1',
          isActive: true,
          online: false,
          status: 'failed',
          status_reason: 'worker_boot_failed',
        }],
      };
    },
    wait: async () => {},
    now: () => 0,
  });

  assert.equal(result.status, 'failed');
  assert.equal(result.lastError?.code, 'agent_lifecycle_failed');
  assert.match(result.lastError?.message || '', /worker_boot_failed/);
  assert.equal(polls, 1);
});
