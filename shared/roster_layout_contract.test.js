import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyRosterLayout, makeRosterMemberId, parseRosterMemberId, validateRosterLayout, rosterWriteBody, ROSTER_LIMITS } from './roster_layout_contract.js';
const member = makeRosterMemberId('hashi', 'source', 'a');
const layout = () => ({ ...emptyRosterLayout('source'), groups: [{ id: 'g', name: ' Research ', member_ids: [member] }] });
test('member identity independently escapes each part without delimiter collisions', () => {
  for (const parts of [['hashi', 'a:b', 'c'], ['hashi', 'a', 'b:c'], ['human', 'source', '同事/1']]) {
    const id = makeRosterMemberId(...parts); const parsed = parseRosterMemberId(id);
    assert.deepEqual([parsed.adapterId, parsed.sourceId, parsed.subjectId], parts);
  }
  assert.notEqual(makeRosterMemberId('hashi', 'a:b', 'c'), makeRosterMemberId('hashi', 'a', 'b:c'));
  for (const id of ['hashi:s:%', 'hashi:s:', 'hashi:s:%61', 'a:b:c:d']) assert.throws(() => parseRosterMemberId(id));
});
test('validation is detached, trims names, and does not rewrite caller arrays', () => {
  const raw = layout(); const clean = validateRosterLayout(raw); clean.groups[0].member_ids.push('not-persisted');
  assert.equal(raw.groups[0].name, ' Research '); assert.equal(raw.groups[0].member_ids.length, 1);
});
test('duplicates across groups and ungrouped are rejected instead of silently deduplicated', () => {
  const raw = layout(); raw.ungrouped_member_ids = [member];
  assert.throws(() => validateRosterLayout(raw), { code: 'roster_duplicate_member' });
  raw.ungrouped_member_ids = []; raw.groups.push({ id: 'g', name: 'same', member_ids: [] });
  assert.throws(() => validateRosterLayout(raw), { code: 'roster_duplicate_group' });
});
test('write shape is strict; version, revision and injected runtime fields are rejected', () => {
  for (const patch of [{ schema_version: 2 }, { revision: -1 }, { revision: 0.5 }, { model: 'human' }, { groups: {} }]) {
    assert.throws(() => validateRosterLayout({ ...layout(), ...patch }));
  }
  const body = rosterWriteBody(layout(), 4); assert.equal(body.expected_revision, 4); assert.equal('revision' in body, false);
  assert.throws(() => validateRosterLayout({ ...body, revision: 5 }, { writable: true }));
});
test('generic references allow synthetic humans, current API source validation does not', () => {
  const raw = layout(); raw.groups[0].member_ids = [makeRosterMemberId('human', 'source', 'colleague')];
  assert.doesNotThrow(() => validateRosterLayout(raw));
  assert.throws(() => validateRosterLayout(raw, { sourceId: 'source' }), { code: 'roster_member_scope_mismatch' });
  assert.throws(() => validateRosterLayout(layout(), { sourceId: 'other' }), { code: 'roster_member_scope_mismatch' });
});
test('input limits and malformed object shapes are bounded', () => {
  assert.throws(() => validateRosterLayout({ ...layout(), groups: Array.from({ length: ROSTER_LIMITS.groups + 1 }, (_, i) => ({ id: `g${i}`, name: 'group', member_ids: [] })) }), { status: 413 });
  assert.throws(() => validateRosterLayout({ ...layout(), groups: [{ id: 'g', name: 'x'.repeat(81), member_ids: [] }] }));
  assert.throws(() => validateRosterLayout(Object.assign(Object.create({ hidden: 1 }), layout())));
  assert.throws(() => validateRosterLayout(JSON.parse('{"__proto__":{},"schema_version":1}')));
});
