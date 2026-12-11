// Minato's issue queue: a startup warning clears itself once the component is
// healthy again, and "Ignore" quiets one occurrence without blinding the reader
// to the next one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ISSUE_INSTANCE_LENGTH, MinatoIssueDismissals } from './minato_issue_dismissals.js';
import {
  dismissIssueOccurrence, projectOperationalWarnings, settleBoundIssueRead,
} from './operational_warnings.js';

const REMOTE_FAILURE = {
  code: 'remote_supervisor_start_failed',
  component: 'remote',
  severity: 'warning',
  summary: 'Hashi Remote supervisor failed to start.',
  details: { agents: ['kqs'], lifecycle_action: 'supervisor_start_failed' },
};

const LOST_EVENTS = {
  code: 'gateway_lost_events',
  component: 'gateway',
  severity: 'warning',
  summary: 'The gateway dropped 89 events.',
};

function tempStore(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'minato-dismissals-'));
  return {
    dir,
    store: new MinatoIssueDismissals({
      filePath: path.join(dir, 'minato_issue_dismissals.json'),
      ...options,
    }),
  };
}

test('a start failure disappears once the same health read reports the component up', () => {
  assert.deepEqual(
    projectOperationalWarnings({ issues: [REMOTE_FAILURE], remote: { available: true } }),
    [],
    'a recovered Remote makes its startup warning history',
  );
  assert.equal(projectOperationalWarnings({ issues: [REMOTE_FAILURE] }).length, 1,
    'without corroboration the warning is still shown');
  assert.equal(
    projectOperationalWarnings({ issues: [REMOTE_FAILURE], remote: { available: false } }).length,
    1,
    'a Remote that is still down keeps its warning',
  );
  const telegram = { code: 'agent_telegram_unavailable', component: 'telegram', severity: 'warning', summary: 'x' };
  assert.equal(
    projectOperationalWarnings({ issues: [telegram], remote: { available: true } }).length,
    1,
    'the recovery probe only silences the component it can see',
  );
  const hostile = {
    issues: [REMOTE_FAILURE],
    get remote() {
      throw new Error('boom');
    },
  };
  assert.equal(projectOperationalWarnings(hostile).length, 1,
    'a health read that cannot answer keeps the warning');
});

test('ignoring hides the occurrence the reader saw, and nothing else', () => {
  const { store } = tempStore({ now: () => '2026-12-08T00:00:00Z' });
  const health = { issues: [LOST_EVENTS] };

  const [row] = projectOperationalWarnings(health, { dismissals: store });
  assert.match(row.instance, /^issue-[0-9a-f]{40}$/,
    'the occurrence is a fixed-length fingerprint the page hands back verbatim');
  assert.equal(row.instance.length, ISSUE_INSTANCE_LENGTH);

  assert.equal(store.dismiss(row), row.instance);
  assert.deepEqual(projectOperationalWarnings(health, { dismissals: store }), [],
    'the ignored occurrence stays away while it keeps being reported');

  // A producer that dates its issue makes a fresh report a new occurrence.
  const dated = { ...LOST_EVENTS, observed_at: '2026-12-08T09:00:00Z' };
  const [next] = projectOperationalWarnings({ issues: [dated] }, { dismissals: store });
  assert.match(next.instance, /^issue-[0-9a-f]{40}$/);
  assert.notEqual(next.instance, row.instance, 'a later report is not the dismissed one');
});

test('the same code shows again once the issue clears and comes back', () => {
  let tick = 0;
  const { store } = tempStore({ now: () => `2026-12-08T00:00:0${tick++}Z` });
  const health = { issues: [LOST_EVENTS] };

  const [row] = projectOperationalWarnings(health, { dismissals: store });
  store.dismiss(row);
  assert.deepEqual(projectOperationalWarnings(health, { dismissals: store }), []);

  // The component reports nothing for a poll: the occurrence is over.
  assert.deepEqual(projectOperationalWarnings({ issues: [] }, { dismissals: store }), []);
  // A fresh failure after that clean poll is a new occurrence, so it shows again.
  const [again] = projectOperationalWarnings(health, { dismissals: store });
  assert.ok(again, 'a fresh failure after a clean poll is not silenced');
  assert.notEqual(again.instance, row.instance);
});

test('dismissals survive a restart of the store, so a page refresh keeps them hidden', () => {
  const { dir, store } = tempStore();
  const dated = { ...LOST_EVENTS, observed_at: '2026-12-08T10:00:00Z' };
  const [row] = projectOperationalWarnings({ issues: [dated] }, { dismissals: store });
  store.dismiss(row);

  const reopened = new MinatoIssueDismissals({ filePath: path.join(dir, 'minato_issue_dismissals.json') });
  assert.deepEqual(projectOperationalWarnings({ issues: [dated] }, { dismissals: reopened }), [],
    'the record lives on disk, not in the tab');
  assert.deepEqual(reopened.instances(), [row.instance]);
});

test('a dismissal writes a bounded record and rejects an issue without a code', () => {
  const { dir, store } = tempStore();
  assert.equal(store.dismiss({ component: 'gateway' }), '',
    'an issue without a code cannot be ignored');
  const [row] = projectOperationalWarnings({ issues: [LOST_EVENTS] }, { dismissals: store });
  store.dismiss(row);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'minato_issue_dismissals.json'), 'utf8'));
  assert.equal(saved.schema_version, 1);
  assert.equal(saved.dismissals.length, 1);
  assert.equal(saved.dismissals[0].instance, row.instance);
  assert.equal(saved.dismissals[0].code, 'gateway_lost_events');
});

test('a report that names many Agents is dismissible, and a later one still shows', () => {
  let tick = 0;
  const { dir, store } = tempStore({ now: () => `2026-12-08T00:00:${String(tick++).padStart(2, '0')}Z` });
  const agents = Array.from({ length: 16 }, (_, index) => `agent-${String(index).padStart(2, '0')}-long-name`);
  // The shape the reviewer used: sixteen names long enough that the joined
  // identity ran past the 300-character clip the layers used to apply.
  assert.ok(`conn-lab|agent_startup_failed:agents:${agents.join(',')}`.length > 300,
    'the identity that used to be handed out was longer than the clip');
  const startup = {
    code: 'agent_startup_failed',
    component: 'agents',
    severity: 'warning',
    summary: 'Sixteen Agents failed to start after the upgrade.',
    details: { agents },
  };
  const health = { issues: [startup], instance_id: 'lab' };

  const [row] = projectOperationalWarnings(health, { dismissals: store, source: 'conn-lab' });
  assert.equal(row.instance.length, ISSUE_INSTANCE_LENGTH,
    'a report naming sixteen Agents still yields one fixed-length fingerprint');
  assert.match(row.instance, /^issue-[0-9a-f]{40}$/);

  // The page posts the value it was handed, verbatim. This round trip used to be
  // refused with 409: the identity was 397 characters, clipped to 300 on the way
  // in and to 200 in the page's own list, so it matched no live occurrence.
  const accepted = dismissIssueOccurrence(store, health, {
    instance: row.instance, code: row.code, component: row.component, source: 'conn-lab',
  });
  assert.equal(accepted.ok, true, accepted.error_code || '');
  assert.deepEqual(projectOperationalWarnings(health, { dismissals: store, source: 'conn-lab' }), [],
    'a page refresh reads the same record and keeps the report hidden');

  // The store writes exactly the string it handed out, so no layer clips it on disk.
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'minato_issue_dismissals.json'), 'utf8'));
  assert.equal(saved.dismissals[0].instance, row.instance);

  // Naming a different set of Agents is a different occurrence: a clipped
  // identity would have made these two collide.
  const fewer = { ...startup, details: { agents: agents.slice(0, 15) } };
  const [narrower] = projectOperationalWarnings({ issues: [fewer], instance_id: 'lab' },
    { dismissals: store, source: 'conn-lab' });
  assert.notEqual(narrower.instance, row.instance,
    'the fingerprint covers every Agent the report names');

  // The Agents come back up and fail again: a new occurrence, so it shows again.
  projectOperationalWarnings({ issues: [], instance_id: 'lab' }, { dismissals: store, source: 'conn-lab' });
  const [again] = projectOperationalWarnings(health, { dismissals: store, source: 'conn-lab' });
  assert.ok(again, 'a fresh startup failure is not silenced by the old dismissal');
  assert.notEqual(again.instance, row.instance);
});

test('an occurrence that ended is refused instead of silencing the report that replaced it', () => {
  let tick = 0;
  const { store } = tempStore({ now: () => `2026-12-08T00:00:0${tick++}Z` });
  const health = { issues: [REMOTE_FAILURE], instance_id: 'lab' };
  const [stale] = projectOperationalWarnings(health, { dismissals: store, source: 'conn-lab' });
  assert.equal(stale.instance.length, ISSUE_INSTANCE_LENGTH,
    'the occurrence is handed out as one fixed-length fingerprint');
  const [onAnotherConnection] = projectOperationalWarnings(health, { dismissals: store, source: 'conn-studio' });
  assert.notEqual(onAnotherConnection.instance, stale.instance,
    'the same code on another connection is a different occurrence');

  // The component comes up, so the occurrence is over.
  assert.deepEqual(
    projectOperationalWarnings({ issues: [], instance_id: 'lab' }, { dismissals: store, source: 'conn-lab' }),
    [],
  );
  // It fails again: that is a new occurrence, not the one the page is showing.
  const [renewed] = projectOperationalWarnings(health, { dismissals: store, source: 'conn-lab' });
  assert.notEqual(renewed.instance, stale.instance, 'the renewed report is a different occurrence');

  // A page still showing the old row posts the stamp it was given.
  const refused = dismissIssueOccurrence(store, health, {
    instance: stale.instance, code: stale.code, component: stale.component, source: 'conn-lab',
  });
  assert.deepEqual({ ok: refused.ok, error_code: refused.error_code },
    { ok: false, error_code: 'issue_occurrence_not_active' });
  assert.deepEqual(store.instances(), [], 'nothing was recorded for the lapsed stamp');
  assert.equal(projectOperationalWarnings(health, { dismissals: store, source: 'conn-lab' }).length, 1,
    'the report that replaced the stale click is still on screen');

  // The live occurrence can still be ignored, and then it stays away.
  const accepted = dismissIssueOccurrence(store, health, { instance: renewed.instance, source: 'conn-lab' });
  assert.equal(accepted.ok, true);
  assert.deepEqual(projectOperationalWarnings(health, { dismissals: store, source: 'conn-lab' }), []);
});

test('a dismissal read that sees the recovery retires the stamp, even with no poll in between', () => {
  let tick = 0;
  const { store } = tempStore({ now: () => `2026-12-08T00:00:0${tick++}Z` });
  const down = { issues: [REMOTE_FAILURE], instance_id: 'lab' };
  const up = { issues: [REMOTE_FAILURE], remote: { available: true }, instance_id: 'lab' };

  const [seen] = projectOperationalWarnings(down, { dismissals: store, source: 'conn-lab' });

  // The component comes up but no page polls, so the only read that sees the
  // recovery is the one behind this click.
  const refused = dismissIssueOccurrence(store, up, {
    instance: seen.instance, code: seen.code, component: seen.component, source: 'conn-lab',
  });
  assert.equal(refused.error_code, 'issue_occurrence_not_active');
  assert.deepEqual(store.instances(), [],
    'the read behind the click retires the stamp of the occurrence it no longer reports');

  // It fails again. That report must not inherit the ended occurrence's stamp:
  // a page still showing the old row would post it and hide this one.
  const [renewed] = projectOperationalWarnings(down, { dismissals: store, source: 'conn-lab' });
  assert.notEqual(renewed.instance, seen.instance, 'the renewed report is a new occurrence');
  assert.equal(projectOperationalWarnings(down, { dismissals: store, source: 'conn-lab' }).length, 1,
    'the report that replaced the lapsed click is on screen');
});

test('a health read is only attributed to the connection it started on', () => {
  const health = { issues: [REMOTE_FAILURE], instance_id: 'alpha' };
  assert.deepEqual(settleBoundIssueRead({ boundId: 'alpha', currentId: 'beta', health }),
    { stale: true, health: null, source: '' },
    'a read that lands after a switch describes the instance the operator left');
  assert.deepEqual(settleBoundIssueRead({ boundId: 'alpha', currentId: 'alpha', health }),
    { stale: false, health, source: 'alpha' });
  assert.equal(settleBoundIssueRead({ boundId: '', currentId: '', health }).source, 'alpha',
    'a workbench with no connection id still names the instance from its own payload');
});

test('a dismissal belongs to the HASHI connection that reported the issue', () => {
  const { store } = tempStore();
  const onMsi = { issues: [REMOTE_FAILURE], instance_id: 'lab' };
  const onStudio = { issues: [REMOTE_FAILURE], instance_id: 'studio' };
  const [row] = projectOperationalWarnings(onMsi, { dismissals: store, source: 'conn-lab' });

  const crossed = dismissIssueOccurrence(store, onStudio, { instance: row.instance, source: 'conn-studio' });
  assert.equal(crossed.ok, false, 'another connection does not hold that fingerprint');
  assert.equal(crossed.error_code, 'issue_occurrence_not_active');
  assert.equal(projectOperationalWarnings(onStudio, { dismissals: store, source: 'conn-studio' }).length, 1,
    'the second connection keeps reporting its own alert');

  assert.equal(dismissIssueOccurrence(store, onMsi, { instance: row.instance, source: 'conn-lab' }).ok, true);
  assert.deepEqual(projectOperationalWarnings(onMsi, { dismissals: store, source: 'conn-lab' }), [],
    'the connection that reported it stays quiet');
  const other = projectOperationalWarnings(onStudio, { dismissals: store, source: 'conn-studio' });
  assert.equal(other.length, 1);
  assert.notEqual(other[0].instance, row.instance, 'each connection has its own fingerprint');
});

test('a read for one HASHI never retires another connection\'s occurrence', () => {
  // A clock that always moves: with two stamps in the same millisecond the
  // fingerprints would be identical and this test could not tell a retired
  // occurrence from a surviving one.
  let tick = 0;
  const { store } = tempStore({ now: () => `2026-12-08T01:00:00.${String(tick++).padStart(3, '0')}Z` });
  const onMsi = { issues: [REMOTE_FAILURE], instance_id: 'lab' };
  const [onMsiRow] = projectOperationalWarnings(onMsi, { dismissals: store, source: 'conn-lab' });

  // The other connection's alert clears. That read answers for its own instance
  // only: retiring the lab stamp would hand the next lab report a new
  // fingerprint, and the row the reader was looking at would stop being live.
  assert.deepEqual(projectOperationalWarnings({ issues: [] }, { dismissals: store, source: 'conn-studio' }), []);

  const honoured = dismissIssueOccurrence(store, onMsi, {
    instance: onMsiRow.instance,
    code: onMsiRow.code,
    component: onMsiRow.component,
    source: 'conn-lab',
  });
  assert.equal(honoured.ok, true, 'the lab occurrence survives a read of another connection');
  assert.equal(projectOperationalWarnings(onMsi, { dismissals: store, source: 'conn-lab' }).length, 0);
});

test('a dismissal has to name the occurrence it saw', () => {
  const { store } = tempStore();
  const health = { issues: [LOST_EVENTS] };
  const refused = dismissIssueOccurrence(store, health, { code: LOST_EVENTS.code, component: 'gateway' });
  assert.equal(refused.ok, false);
  assert.equal(refused.error_code, 'issue_instance_required');
  assert.deepEqual(store.instances(), []);
  assert.equal(projectOperationalWarnings(health, { dismissals: store, source: 'conn-a' }).length, 1,
    'nothing is hidden by a dismissal that named no occurrence');
});
