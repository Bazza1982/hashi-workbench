import test from 'node:test';
import assert from 'node:assert/strict';

import { createAutoUpdateController } from './self_update_auto.js';

function harness(initial = {}, { now, check, start } = {}) {
  let config = { ...initial };
  const writes = [];
  const calls = { check: 0, start: 0 };
  const controller = createAutoUpdateController({
    readConfig: () => config,
    writeConfig: (patch) => { writes.push(patch); config = { ...config, ...patch }; },
    checkForUpdate: async () => { calls.check += 1; return check ? check() : { ok: true, behind: 1, target: 'b'.repeat(40) }; },
    startUpdate: async () => { calls.start += 1; return start ? start() : { status: 202, body: { ok: true, from: 'a'.repeat(40), to: 'b'.repeat(40) } }; },
    now: now || (() => new Date('2026-12-01T10:00:00').getTime()),
  });
  return { controller, calls, writes, config: () => config };
}

const ON_WINDOW = { autoEnabled: true, autoStart: '0900', autoEnd: '1700' };

test('a switched-off window never checks the remote and never starts an update', async () => {
  const { controller, calls } = harness({});
  const decision = await controller.tick();
  assert.equal(decision.action, 'idle');
  assert.equal(decision.reason, 'disabled');
  assert.equal(calls.check, 0);
  assert.equal(calls.start, 0);
});

test('outside the window nothing happens and nothing is retried later', async () => {
  const { controller, calls } = harness(ON_WINDOW, { now: () => new Date('2026-12-01T18:30:00').getTime() });
  const decision = await controller.tick();
  assert.equal(decision.action, 'idle');
  assert.equal(decision.reason, 'outside_window');
  assert.equal(calls.check, 0);
  assert.equal(calls.start, 0);
});

test('a tokenless automatic window checks and starts through the shared handler', async () => {
  const { controller, calls, config } = harness(ON_WINDOW);
  const outcome = await controller.tick();
  assert.equal(outcome.reason, 'started');
  assert.deepEqual(calls, { check: 1, start: 1 });
  assert.equal(config().autoLast.result, 'started');
  assert.equal(config().autoLast.windowKey, '2026-12-01');
});

test('an already up-to-date branch reports up_to_date and does not restart', async () => {
  const { controller, calls, config } = harness({ ...ON_WINDOW, token: 'ghp_example' }, {
    check: () => ({ ok: true, behind: 0, ahead: 0, target: 'c'.repeat(40) }),
  });
  const outcome = await controller.tick();
  assert.equal(outcome.reason, 'up_to_date');
  assert.equal(calls.check, 1);
  assert.equal(calls.start, 0, 'no restart may be requested when there is nothing new');
  assert.equal(config().autoLast.result, 'up_to_date');
});

test('a new commit goes through the existing start handler exactly once', async () => {
  const { controller, calls, config } = harness({ ...ON_WINDOW, token: 'ghp_example' });
  const outcome = await controller.tick();
  assert.equal(outcome.reason, 'started');
  assert.equal(calls.check, 1);
  assert.equal(calls.start, 1);
  assert.equal(config().autoLast.result, 'started');
  assert.equal(config().autoLast.windowKey, '2026-12-01');
  // A second tick in the same window must not start a second update.
  const again = await controller.tick();
  assert.equal(again.action, 'idle');
  assert.equal(again.reason, 'already_attempted');
  assert.equal(calls.start, 1);
});

test('a restart in the middle of an attempt cannot turn into a retry loop', async () => {
  // Simulate the crash/restart: the claim was persisted with result 'running'
  // before the update began, and the new process sees only that record.
  const { controller, calls } = harness({
    ...ON_WINDOW, token: 'ghp_example',
    autoLast: { windowKey: '2026-12-01', at: '2026-12-01T10:00:00.000Z', result: 'running' },
  });
  const outcome = await controller.tick();
  assert.equal(outcome.action, 'idle');
  assert.equal(outcome.reason, 'already_attempted');
  assert.equal(calls.check, 0);
  assert.equal(calls.start, 0);
});

test('a refused start is reported with the handler error code, not as success', async () => {
  const { controller, config } = harness({ ...ON_WINDOW, token: 'ghp_example' }, {
    start: () => ({ status: 409, body: { ok: false, error_code: 'worktree_dirty' } }),
  });
  const outcome = await controller.tick();
  assert.equal(outcome.reason, 'failed');
  assert.equal(config().autoLast.result, 'failed');
  assert.equal(config().autoLast.detail, 'worktree_dirty');
});

test('a failed remote check is recorded as failed and never starts an update', async () => {
  const { controller, calls, config } = harness({ ...ON_WINDOW, token: 'ghp_example' }, {
    check: () => ({ ok: false, code: 'fetch_failed', detail: 'fatal: could not read from remote' }),
  });
  const outcome = await controller.tick();
  assert.equal(outcome.reason, 'failed');
  assert.equal(calls.start, 0);
  assert.equal(config().autoLast.result, 'failed');
  assert.match(config().autoLast.detail, /could not read from remote/u);
});

test('a thrown check keeps the reason and does not escape the tick', async () => {
  const { controller, config } = harness({ ...ON_WINDOW, token: 'ghp_example' }, {
    check: () => { throw new Error('boom'); },
  });
  const outcome = await controller.tick();
  assert.equal(outcome.reason, 'failed');
  assert.equal(config().autoLast.detail, 'boom');
});

test('the next day is a new occurrence and is attempted again', async () => {
  let clock = new Date('2026-12-01T10:00:00').getTime();
  const { controller, calls } = harness({ ...ON_WINDOW, token: 'ghp_example' }, { now: () => clock });
  await controller.tick();
  assert.equal(calls.start, 1);
  clock = new Date('2026-12-02T10:00:00').getTime();
  const second = await controller.tick();
  assert.equal(second.reason, 'started');
  assert.equal(calls.start, 2);
});

test('an update already in progress is never started twice and keeps the attempt', async () => {
  let config = { ...ON_WINDOW, token: 'ghp_example' };
  const calls = { check: 0, start: 0 };
  const controller = createAutoUpdateController({
    readConfig: () => config,
    writeConfig: (patch) => { config = { ...config, ...patch }; },
    checkForUpdate: async () => { calls.check += 1; return { ok: true, behind: 1, target: 'b'.repeat(40) }; },
    startUpdate: async () => { calls.start += 1; return { status: 202, body: { ok: true } }; },
    isUpdateRunning: () => true,
    now: () => new Date('2026-12-01T10:00:00').getTime(),
  });
  const outcome = await controller.tick();
  assert.equal(outcome.reason, 'update_in_progress');
  assert.equal(calls.check, 0);
  assert.equal(calls.start, 0);
  // The window's single attempt is still available once the running update ends.
  assert.equal(config.autoLast, undefined);
});

test('concurrent ticks never run two attempts', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { controller, calls } = harness({ ...ON_WINDOW, token: 'ghp_example' }, {
    check: async () => { await gate; return { ok: true, behind: 1, target: 'b'.repeat(40) }; },
  });
  const first = controller.tick();
  const second = await controller.tick();
  assert.equal(second.reason, 'in_flight');
  release();
  await first;
  assert.equal(calls.start, 1);
});

test('overnight window rechecks an unchanged branch hourly, then consumes the single deploy', async () => {
  let time = new Date('2026-12-01T23:30:00').getTime();
  const window = { autoEnabled: true, autoStart: '2200', autoEnd: '1000' };
  const first = harness({ ...window, autoLast: { phase: 'failed', to: 'stale' } }, {
    now: () => time, check: () => ({ ok: true, behind: 0 }),
  });
  assert.equal((await first.controller.tick()).reason, 'up_to_date');
  const resumed = harness(first.config(), { now: () => time });
  time += 3599999;
  assert.equal((await resumed.controller.tick()).action, 'idle');
  time += 1;
  assert.equal((await resumed.controller.tick()).reason, 'started');
  time += 3600000;
  assert.equal((await resumed.controller.tick()).reason, 'already_attempted');
  assert.deepEqual(resumed.calls, { check: 1, start: 1 });
  assert.equal(first.config().autoLast.phase, undefined);
  assert.equal(first.config().autoLast.to, undefined);
});
