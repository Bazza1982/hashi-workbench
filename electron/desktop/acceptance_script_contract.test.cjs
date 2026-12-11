'use strict';
// The packaged acceptance script is the only place that can record the desktop
// browser chain end to end, so its hand-off payload and its verdict are pinned
// here: a payload the browser rejects, or an exit code that says "fine" when the
// takeover never happened, must fail this test rather than a review.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const path = require('node:path');
const { promisify } = require('node:util');

const { createHandoff } = require('./browser/browser_live_handoff.js');
const {
  acceptanceVerdict,
  handoffPayload,
  EXIT_CODE,
  TAKEOVER_TEXT,
} = require('../../scripts/acceptance/desktop_browser_acceptance.cjs');

const TAKEOVER = TAKEOVER_TEXT[0];
const FIXTURE = { url: 'http://127.0.0.1:3412/fixture/this-run', title: 'acceptance fixture this-run' };

function reportOf(overrides = {}) {
  return {
    steps: {
      snapshotAfterOpen: { opened: true },
      unlocked: true,
      fixture: FIXTURE,
      navigate: { ok: true },
      tab: { ...FIXTURE, tab_count: 1, locked: false, loading: false },
      handoff: { ok: true, event: 'handoff_started', live_handoffs: [{}] },
      agentControlActive: true,
      descriptorPublished: true,
      settingsAfterHandoff: ['访问状态', '已就绪', TAKEOVER, '桥接状态', '运行中'],
      ...overrides,
    },
  };
}

test('the acceptance hand-off carries the read-only task the browser requires', () => {
  const payload = handoffPayload('acceptance-agent');
  const created = createHandoff({ ...payload, tab_id: 'tab-1' });
  assert.equal(created.error_code, undefined, JSON.stringify(created));
  assert.equal(created.handoff.status, 'dispatching');
  assert.equal(created.handoff.agent_name, 'acceptance-agent');
  assert.equal(created.handoff.permission, 'read', 'the acceptance must not ask for more than reading');
  assert.match(created.handoff.task, /^Read-only acceptance check/);

  // The shape the script used to send: an Agent and a permission, no task.
  const rejected = createHandoff({ agent_name: 'acceptance-agent', permission: 'read', tab_id: 'tab-1' });
  assert.deepEqual(rejected, { error_code: 'browser_handoff_invalid' });
});

test('every gate passing is the only way to exit 0', () => {
  const verdict = acceptanceVerdict(reportOf());
  assert.equal(verdict.outcome, 'passed', JSON.stringify(verdict.blockers));
  for (const gate of ['window', 'pin', 'tab', 'handoff', 'descriptor', 'settings']) {
    assert.equal(verdict.gates[gate].result, 'pass', `${gate} passed`);
  }
  assert.deepEqual(verdict.blockers, []);
  assert.equal(EXIT_CODE[verdict.outcome], 0);
});

test('a tab that never loaded cannot pass, whatever the rest says', () => {
  const verdict = acceptanceVerdict(reportOf({ tab: { tab_count: 0 } }));
  assert.equal(verdict.gates.tab.result, 'fail');
  assert.equal(verdict.outcome, 'failed');
  assert.equal(EXIT_CODE[verdict.outcome], 1);
});

test('a failed navigation cannot count an existing tab as this run’s fixture', () => {
  const verdict = acceptanceVerdict(reportOf({
    navigate: { ok: false, error_code: 'navigation_failed' },
    tab: { url: 'about:blank', title: '', tab_count: 1, locked: false, loading: false },
  }));
  assert.equal(verdict.gates.tab.result, 'fail');
  assert.equal(EXIT_CODE[verdict.outcome], 1);
});

test('the active tab must finish loading this exact fixture', () => {
  for (const mismatch of [
    { url: 'http://127.0.0.1:3412/fixture/another-run' },
    { title: 'Error page' },
    { loading: true },
  ]) {
    const verdict = acceptanceVerdict(reportOf({
      tab: { ...FIXTURE, tab_count: 1, locked: false, loading: false, ...mismatch },
    }));
    assert.equal(verdict.gates.tab.result, 'fail', JSON.stringify(mismatch));
  }
});

test('unreachable CDP exits without leaving the fixture running', async () => {
  const reserved = createServer();
  reserved.listen(0, '127.0.0.1');
  await once(reserved, 'listening');
  const cdpPort = reserved.address().port;
  await promisify(reserved.close.bind(reserved))();
  const script = path.resolve(__dirname, '../../scripts/acceptance/desktop_browser_acceptance.cjs');
  await assert.rejects(
    promisify(execFile)(process.execPath, [script, `--cdp=${cdpPort}`, '--fixture=0'], { timeout: 3500 }),
    (error) => {
      assert.equal(error.killed, false, 'acceptance must exit without the test killing it');
      assert.equal(error.code, 1);
      assert.match(error.stderr, /acceptance failed:.*ECONNREFUSED/);
      return true;
    },
  );
});

test('an environment without an online Agent is not verified, never a pass', () => {
  const verdict = acceptanceVerdict(reportOf({
    handoff: { ok: false, error_code: 'browser_handoff_agent_unavailable' },
    agentControlActive: false,
    descriptorPublished: false,
    settingsAfterHandoff: ['访问状态', '已就绪', '已就绪 — 可以接管'],
  }));
  assert.equal(verdict.gates.window.result, 'pass');
  assert.equal(verdict.gates.pin.result, 'pass');
  assert.equal(verdict.gates.tab.result, 'pass');
  assert.equal(verdict.gates.handoff.result, 'not_verified');
  assert.equal(verdict.gates.descriptor.result, 'not_verified');
  assert.equal(verdict.gates.settings.result, 'not_verified');
  assert.equal(verdict.outcome, 'not_verified');
  assert.equal(EXIT_CODE[verdict.outcome], 2);
  assert.ok(verdict.blockers.some((line) => line.includes('browser_handoff_agent_unavailable')));
});

test('a rejected payload is a failure, not an unverified environment', () => {
  const verdict = acceptanceVerdict(reportOf({
    handoff: { ok: false, error_code: 'browser_handoff_invalid' },
    agentControlActive: false,
    descriptorPublished: false,
  }));
  assert.equal(verdict.gates.handoff.result, 'fail');
  assert.equal(verdict.outcome, 'failed');
  assert.equal(EXIT_CODE[verdict.outcome], 1);
});

test('a takeover without a published descriptor is a failure', () => {
  const verdict = acceptanceVerdict(reportOf({ descriptorPublished: false }));
  assert.equal(verdict.gates.handoff.result, 'pass');
  assert.equal(verdict.gates.descriptor.result, 'fail');
  assert.equal(verdict.outcome, 'failed');
});

test('a takeover the settings page never shows is a failure', () => {
  const verdict = acceptanceVerdict(reportOf({
    settingsAfterHandoff: ['访问状态', '已就绪', '已就绪 — 可以接管'],
  }));
  assert.equal(verdict.gates.handoff.result, 'pass');
  assert.equal(verdict.gates.settings.result, 'fail');
  assert.equal(verdict.outcome, 'failed');
});

test('an accepted hand-off that reports no takeover is not verified', () => {
  const verdict = acceptanceVerdict(reportOf({
    handoff: { ok: true, event: 'handoff_started' },
    agentControlActive: false,
    descriptorPublished: false,
    settingsAfterHandoff: ['访问状态', '已就绪 — 可以接管'],
  }));
  assert.equal(verdict.gates.handoff.result, 'not_verified');
  assert.equal(verdict.outcome, 'not_verified');
  assert.equal(EXIT_CODE[verdict.outcome], 2);
});