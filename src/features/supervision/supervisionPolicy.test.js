import assert from 'node:assert/strict';
import test from 'node:test';

import {
  normalizeSupervision,
  supervisionTabs,
  supervisionCounts,
  supervisionSwitches,
  mergeSwitchReceipt,
  isSupervisionPath,
  SUPERVISION_SWITCHES,
  summariseReport,
  SUPERVISION_REPORTS,
  reportFailure,
  policyAlertsOf,
} from './supervisionPolicy.js';

const text = { instanceManaged: 'Managed', instancePeer: 'Peer', instanceStatusUnknown: 'State not reported', controlEventAt: 'When' };

test('an instance that has not configured supervision reads as standalone', () => {
  const model = normalizeSupervision({}, text);
  assert.equal(model.role, 'standalone');
  assert.equal(model.readOnly, false);
  assert.deepEqual(model.switches.map((entry) => entry.name), [...SUPERVISION_SWITCHES]);
  assert.ok(model.switches.every((entry) => entry.on === false));
  assert.deepEqual(model.managed, []);
  assert.deepEqual(model.peers, []);
  assert.equal(model.overlay, null);
  assert.equal(model.lastApply, null);
});

test('the switches the instance reports are the switches the console shows', () => {
  const model = normalizeSupervision({ switches: { administration: true, supervision: true, control: 'yes' } }, text);
  assert.deepEqual(
    model.switches.map((entry) => [entry.name, entry.on]),
    [['administration', true], ['control', false], ['supervision', true]],
  );
  assert.equal(supervisionCounts(model).switchesOn, 2);
});

test('off is the default for a switch the instance never reported', () => {
  assert.deepEqual(supervisionSwitches({}), [
    { name: 'administration', on: false },
    { name: 'control', on: false },
    { name: 'supervision', on: false },
  ]);
  assert.deepEqual(supervisionSwitches({ switches: null }), supervisionSwitches({}));
});

test('a managed instance gets the read-only surface and no dispatch tabs', () => {
  const model = normalizeSupervision({ role: 'managed', administrator: { instance: 'inst-a' } }, text);
  assert.equal(model.readOnly, true);
  assert.deepEqual(supervisionTabs(model), ['overview']);
  assert.equal(model.administrator.instance, 'inst-a');
});

test('managed control keeps reported enforcement and leaves missing control unknown', () => {
  const policy = { enforce: false, locked: ['model.local'], usage_window: { start: '09:00', end: '17:00' } };
  assert.equal(normalizeSupervision({ role: 'managed' }).managedControl, null);
  assert.equal(normalizeSupervision({ role: 'administrator', overlay: { control: policy } }).managedControl, null);
  assert.deepEqual(normalizeSupervision({ role: 'managed', overlay: { control: policy } }).managedControl, {
    enforced: false, locked: ['model.local'], window: '09:00–17:00',
  });
});

test('an administrator gets all five tabs, reports included', () => {
  const model = normalizeSupervision({ role: 'administrator' }, text);
  assert.deepEqual(supervisionTabs(model), ['overview', 'instances', 'configuration', 'control', 'activity']);
});

test('an instance row without a reported state says so instead of guessing', () => {
  const model = normalizeSupervision({ managed: [{ instance: 'inst-b' }], peers: [{ display_name: 'Remote' }] }, text);
  assert.equal(model.managed[0].id, 'inst-b');
  assert.equal(model.managed[0].statusLabel, 'State not reported');
  assert.equal(model.managed[0].lastSeen, '');
  assert.equal(model.peers[0].id, '');
  assert.equal(model.peers[0].label, 'Remote');
});

test('a numeric timestamp becomes an ISO stamp and an unparsable string is kept verbatim', () => {
  const model = normalizeSupervision({ updated_at: 1770000000, events: [{ at: 'nonsense' }] }, text);
  assert.match(model.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
  // The console never turns a stamp it cannot parse into a fake time: it shows
  // exactly what the instance reported.
  assert.equal(model.events[0].at, 'nonsense');
});

test('the deep link is only ours', () => {
  assert.equal(isSupervisionPath('/supervision'), true);
  assert.equal(isSupervisionPath('/supervision?tab=instances'), true);
  assert.equal(isSupervisionPath('/supervision-extra'), false);
  assert.equal(isSupervisionPath('/canvas'), false);
  assert.equal(isSupervisionPath(''), false);
});
test('a managed row reports the health and the report time HASHI sent', () => {
  const model = normalizeSupervision({
    role: 'administrator',
    managed: [{ instance: 'lab-2', health: 'online', last_report_at: '2026-12-08T04:00:00Z', last_receipt: { result: 'applied', at: '2026-12-08T04:00:00Z' } }],
  }, {});
  const row = model.managed[0];
  assert.equal(row.statusLabel, 'online');
  assert.equal(row.lastSeen, '2026-12-08T04:00:00Z');
  assert.equal(row.lastReceipt.result, 'applied');
  assert.equal(row.lastReceipt.at, '2026-12-08T04:00:00Z');
});

test('a dispatch receipt is read the way HASHI writes it', () => {
  // HASHI answers {ok: true, applied: [...]} on success and {ok: false, error}
  // on failure; reading result/status/outcome left both rows blank.
  const model = normalizeSupervision({
    role: 'administrator',
    managed: [
      { instance: 'lab-2', last_receipt: { ok: true, applied: ['model', 'agent'] } },
      { instance: 'lab-3', last_receipt: { ok: false, error: 'instance_unreachable' } },
    ],
  }, {});
  assert.equal(model.managed[0].lastReceipt.ok, true);
  assert.equal(model.managed[0].lastReceipt.result, 'model, agent');
  assert.equal(model.managed[1].lastReceipt.ok, false);
  assert.equal(model.managed[1].lastReceipt.reason, 'instance_unreachable');
  assert.equal(model.managed[1].lastReceipt.result, 'instance_unreachable');
});

test('a numeric policy version is not dropped for being a number', () => {
  const model = normalizeSupervision({ role: 'managed', policy_version: 7 }, {});
  assert.equal(model.policyVersion, '7');
});

test('a switch receipt keeps the role and the managed rows it did not mention', () => {
  const raw = { role: 'administrator', revision: 12, managed: [{ instance: 'lab-2' }], switches: { administration: true, control: true, supervision: false } };
  const merged = mergeSwitchReceipt(raw, { ok: true, switches: { administration: false, control: true, supervision: false } });
  assert.equal(merged.role, 'administrator');
  assert.equal(merged.revision, 12);
  assert.equal(merged.managed.length, 1);
  assert.equal(merged.switches.administration, false);
  assert.equal(merged.switches.control, true);
});

test('a switch write sends the switch name at the top level, as HASHI expects', async () => {
  const { setSupervisionSwitch } = await import('./supervisionClient.js');
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    seen.push({ url: String(url), body: JSON.parse(options.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true, switches: { administration: false, control: true, supervision: false } }) };
  };
  try {
    await setSupervisionSwitch('inst-a', 'administration', false);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].body, { administration: false });
});

test('a summary becomes report counts and only the policy kinds worth a look', () => {
  const report = summariseReport({
    event_count: 12,
    event_counts: { heartbeat: 8, receipt: 2, state_modified: 1, clock_skew: 1 },
    queued: { count: 3 },
    managed_instances: 2,
    received: { 'inst-a': 4, 'inst-b': 1 },
    generated_at: '2026-12-12T00:00:00Z',
    level: 'standard',
  }, 604800);
  assert.equal(report.ok, true);
  assert.equal(report.windowSeconds, 604800);
  assert.equal(report.eventCount, 12);
  assert.equal(report.queuedCount, 3);
  assert.equal(report.managedInstances, 2);
  assert.equal(report.receivedTotal, 5);
  // Counters are not violations: the summary has no authorised event source.
  assert.equal(report.policySourceAvailable, false);
  assert.equal(report.violations, undefined);
});

// The reviewed scenario: event_counts carries local lifetime counters
// (clock_skew, state_modified) recorded long ago while the window received
// nothing. Those counters are never cut by occurrence time, so presenting them
// as this window's alerts is exactly the false alarm that was reported.
test('lifetime local counters never surface as this window policy alerts', () => {
  const report = summariseReport({
    event_counts: {
      'task.completed': 12,
      'agent.started': 4,
      'task.failed': 3,
      'instance.online': 1,
      clock_skew: 6,
      state_modified: 2,
    },
    received: {},
    received_window_seconds: 604800,
    received_coverage: { counted: 0, window_seconds: 604800, oldest_epoch: null },
  }, 604800);
  assert.equal(report.policySourceAvailable, false);
  assert.equal(report.violations, undefined);
  // A counted zero from the backend stays visible; it is not the same as "no source".
  assert.equal(report.coverageReported, true);
  assert.deepEqual(report.receivedCoverage, { counted: 0, windowSeconds: 604800, oldestEpoch: null });
});

test('the receipt coverage the summary reports is carried through', () => {
  const report = summariseReport({
    received: { a: 2, b: 1 },
    received_window_seconds: 604800,
    received_coverage: { counted: 3, window_seconds: 604800, oldest_epoch: 1796428800 },
  }, 86400);
  assert.deepEqual(report.receivedCoverage, { counted: 3, windowSeconds: 604800, oldestEpoch: 1796428800 });
});

test('a summary without coverage reports an empty one, never a made-up number', () => {
  const report = summariseReport({ received: { a: 1 } }, 604800);
  assert.deepEqual(report.receivedCoverage, { counted: 0, windowSeconds: 604800, oldestEpoch: null });
  // Nothing was reported, which the surface shows differently from a counted zero.
  assert.equal(report.coverageReported, false);
});

test('a counted zero keeps its window instead of reading as unreported', () => {
  const report = summariseReport({
    received: {},
    received_coverage: { counted: 0, window_seconds: 604800, oldest_epoch: null },
  }, 604800);
  assert.equal(report.coverageReported, true);
  assert.deepEqual(report.receivedCoverage, { counted: 0, windowSeconds: 604800, oldestEpoch: null });
});

test('a summary with routine kinds only reports no policy events', () => {
  const report = summariseReport({ event_counts: { heartbeat: 5, receipt: 1 } }, 86400);
  assert.equal(report.policySourceAvailable, false);
  assert.equal(report.eventCount, 0);
});

test('a body that is not a summary is reported as unread rather than as zero risk', () => {
  const report = summariseReport('nope', 86400);
  assert.equal(report.ok, false);
  assert.equal(report.coverageReported, false);
  assert.equal(report.policySourceAvailable, false);
});

test('an unrecognised kind never becomes a policy alert', () => {
  const report = summariseReport({ event_counts: { ['x'.repeat(80)]: 1, heartbeat: 2 } }, 86400);
  assert.equal(report.policySourceAvailable, false);
});

// A refusal and a broken link look different to the person reading the report.
test('a refused report is told apart from a broken link', () => {
  assert.deepEqual(reportFailure({ code: 'not_authenticated', status: 401 }), {
    unauthorised: true,
    code: 'supervision_unauthorised',
  });
  assert.equal(reportFailure({ code: 'supervision_forbidden', status: 403 }).unauthorised, true);
  const broken = reportFailure({ code: 'supervision_upstream_unavailable', status: 502 });
  assert.equal(broken.unauthorised, false);
  assert.equal(broken.code, 'supervision_upstream_unavailable');
  const offline = reportFailure(new Error('offline'));
  assert.equal(offline.unauthorised, false);
  assert.equal(offline.code, 'supervision_unavailable');
});

// The alert entry draws from the occurrence-time list and nothing else.
test('policy alerts keep the deviation kinds, with their own occurrence time', () => {
  const raw = {
    event_counts: { 'task.completed': 30, 'agent.started': 12, clock_skew: 3 },
    policy_events: [
      { kind: 'task.completed', occurred_at: 1796400000 },
      { kind: 'clock_skew', occurred_at: 1796410000, instance: 'inst-a' },
      { kind: 'state_modified', occurred_at: 1796420000, instance: 'inst-b' },
      { kind: 'agent.started', occurred_at: 1796430000 },
      { kind: 'clock_skew', occurred_at: 'not-a-number' },
    ],
  };
  const report = summariseReport(raw, 604800);
  assert.equal(report.policySourceAvailable, true);
  assert.deepEqual(report.policyAlerts.map((alert) => alert.kind), ['state_modified', 'clock_skew']);
  assert.deepEqual(report.policyAlerts.map((alert) => alert.occurredEpoch), [1796420000, 1796410000]);
  assert.equal(report.policyAlerts[1].instance, 'inst-a');
  assert.deepEqual(policyAlertsOf(raw).map((alert) => alert.kind), ['state_modified', 'clock_skew']);
});

test('a summary that never reports policy events is not read as zero alerts', () => {
  const report = summariseReport({ event_counts: { clock_skew: 4, 'task.failed': 9 } }, 604800);
  assert.equal(report.policySourceAvailable, false);
  assert.deepEqual(report.policyAlerts, []);
  assert.equal(policyAlertsOf({ event_counts: { clock_skew: 4 } }), null);
});
