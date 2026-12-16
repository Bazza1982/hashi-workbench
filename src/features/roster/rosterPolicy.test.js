import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyRosterLayout, makeRosterMemberId } from '../../../shared/roster_layout_contract.js';
import { UNGROUPED_ID, projectAgentMembers, projectRosterSections, materializeRosterDraft, addRosterGroup,
  renameRosterGroup, deleteRosterGroup, moveRosterGroups, moveRosterMembers, reorderRosterMember,
  removeRosterReference, rosterUnreadSummary } from './rosterPolicy.js';
const id = name => projectAgentMembers([{ id: name, agent_lifecycle_id: 'creation-' + name }], 's')[0].id;
const agents = Array.from({ length: 100 }, (_, n) => ({ id: String(n).padStart(3, '0'),
  agent_lifecycle_id: 'creation-' + String(n).padStart(3, '0'), isActive: n % 2 === 0, online: false }));
const members = projectAgentMembers(agents, 's');
function setup() { return materializeRosterDraft(addRosterGroup(emptyRosterLayout('s'), 'g', 'Research'), members); }
test('a drop targets a row without losing hidden members or changing the previous draft', () => {
  const original = moveRosterMembers(setup(), [id('000'), id('001'), id('002')], 'g');
  const moved = moveRosterMembers(original, [id('005'), id('000')], 'g', { anchorId: id('001'), after: true });
  assert.deepEqual(moved.groups[0].member_ids, ['001', '000', '005', '002'].map(id));
  assert.deepEqual(original.groups[0].member_ids, ['000', '001', '002'].map(id));
  assert.equal(moved.ungrouped_member_ids.length, 96);
  assert.throws(() => moveRosterMembers(original, [id('002')], 'g', { anchorId: id('008') }));
  const groups = addRosterGroup(addRosterGroup(original, 'second', 'Second'), 'third', 'Third');
  assert.deepEqual(moveRosterGroups(groups, 'third', -2).groups.map(g => g.id), ['third', 'g', 'second']);
});

test('no groups remains an explicit legacy branch', () => {
  assert.equal(projectRosterSections(emptyRosterLayout('s'), members).legacy, true);
});
test('100/500 members and bulk moving 20 are independent of 9-panel / 12-page limits', () => {
  let state = setup(); const chosen = members.slice(0, 20).map(member => member.id);
  state = moveRosterMembers(state, chosen.reverse(), 'g');
  assert.equal(state.groups[0].member_ids.length, 20);
  assert.deepEqual(state.groups[0].member_ids, members.slice(0, 20).map(member => member.id));
  const fiveHundred = projectAgentMembers(Array.from({ length: 500 }, (_, n) => ({ id: `id${n}`, agent_lifecycle_id: 'creation-id' + n })), 's');
  assert.equal(projectRosterSections(state, fiveHundred).sections.at(-1).members.length, 500);
});
test('status/name/snapshot order cannot change saved positions; new members append deterministically', () => {
  const state = moveRosterMembers(setup(), [id('000'), id('001')], 'g');
  const changed = projectAgentMembers([...agents].reverse().map(agent => ({ ...agent, displayName: 'different', online: true })), 's');
  assert.deepEqual(projectRosterSections(state, changed).sections[0].members.map(member => member.id), [id('000'), id('001')]);
  const next = projectRosterSections(state, [...changed, ...projectAgentMembers([
    { id: 'z', agent_lifecycle_id: 'creation-z' }, { id: 'x', agent_lifecycle_id: 'creation-x' }], 's')]);
  assert.deepEqual(next.sections.at(-1).members.slice(-2).map(member => member.id), [id('x'), id('z')]);
});
test('delete group appends members to ungrouped, delete last returns legacy, never mutates source', () => {
  const original = moveRosterMembers(setup(), [id('000'), id('001')], 'g');
  const before = JSON.stringify(original); const next = deleteRosterGroup(original, 'g');
  assert.deepEqual(next.ungrouped_member_ids.slice(-2), [id('000'), id('001')]);
  assert.equal(projectRosterSections(next, members).legacy, true); assert.equal(JSON.stringify(original), before);
});
test('rename, group order, member order and explicit missing-reference removal are stable', () => {
  let state = addRosterGroup(setup(), 'second', 'Second'); state = moveRosterGroups(state, 'second', -1);
  assert.equal(state.groups[0].id, 'second'); state = renameRosterGroup(state, 'g', 'Renamed');
  state = moveRosterMembers(state, [id('000'), id('001')], 'g');
  state = reorderRosterMember(state, 'g', id('001'), -1);
  assert.deepEqual(state.groups.find(group => group.id === 'g').member_ids, [id('001'), id('000')]);
  state = removeRosterReference(state, id('001')); assert.equal(state.groups.find(group => group.id === 'g').member_ids.length, 1);
});
test('empty snapshots and visibility filters retain missing relationships without fake runtime objects', () => {
  const state = moveRosterMembers(setup(), [id('000'), id('001')], 'g');
  const missing = projectRosterSections(state, []).sections[0]; assert.equal(missing.missingCount, 2); assert.equal(missing.members.length, 0);
  const filtered = projectRosterSections(state, members, member => member.data.isActive).sections[0];
  assert.equal(filtered.hiddenCount, 1); assert.equal(state.groups[0].member_ids.length, 2);
});
test('unread sums numeric evidence across hidden members and preserves unknown/storage status', () => {
  const state = moveRosterMembers(setup(), [id('000'), id('001')], 'g');
  const section = projectRosterSections(state, members, () => false).sections[0];
  const result = rosterUnreadSummary(section, { '000': { count: 4, badge: '99+' }, '001': { count: 5, syncError: true } });
  assert.equal(result.count, 9); assert.equal(result.syncError, true); assert.equal(result.unknown, false);
  assert.equal(rosterUnreadSummary(section, {}).unknown, true);
});
test('generic human fixture fits existing grouping operations, without a human runtime', () => {
  const human = { id: makeRosterMemberId('human', 'future', 'alice'), label: 'Synthetic colleague' };
  const draft = materializeRosterDraft(addRosterGroup(emptyRosterLayout('s'), 'g', 'Research'), [human]);
  const placed = moveRosterMembers(draft, [human.id], 'g');
  assert.equal(projectRosterSections(placed, [human]).sections[0].members[0], human);
  assert.equal(moveRosterMembers(placed, [human.id], UNGROUPED_ID).ungrouped_member_ids[0], human.id);
});

test('a recreated Agent cannot inherit the previous lifecycle group', () => {
  const original = { id: 'reused', agent_lifecycle_id: 'creation-a', online: true, engine: 'codex-cli' };
  const first = projectAgentMembers([original], 's');
  const layout = moveRosterMembers(materializeRosterDraft(
    addRosterGroup(emptyRosterLayout('s'), 'g', 'Research'), first), [first[0].id], 'g');
  const offline = projectAgentMembers([{ ...original, online: false, engine: 'her-v3', displayName: 'Renamed' }], 's');
  assert.equal(projectRosterSections(layout, offline).sections[0].members[0].subjectId, 'reused');
  const recreated = projectAgentMembers([{ ...original, agent_lifecycle_id: 'creation-b' }], 's');
  const sections = projectRosterSections(layout, recreated).sections;
  assert.equal(sections[0].members.length, 0, 'a repeated name is not the same member');
  assert.equal(sections[0].missingCount, 1);
  assert.equal(sections.at(-1).members[0].subjectId, 'reused');
  assert.notEqual(first[0].id, recreated[0].id);
});

test('group counts use the full known roster, including offline and filtered members', () => {
  const current = projectAgentMembers([
    { id: 'offline', agent_lifecycle_id: 'life-offline', online: false },
    { id: 'removed', agent_lifecycle_id: 'life-removed', online: true },
  ], 's');
  const layout = moveRosterMembers(materializeRosterDraft(
    addRosterGroup(emptyRosterLayout('s'), 'g', 'Research'), current), current.map(m => m.id), 'g');
  const before = JSON.stringify(layout);
  const group = projectRosterSections(layout, [current[0]], () => false).sections[0];
  assert.equal(group.memberCount, 1, 'offline is present; an unavailable reference is counted separately');
  assert.equal(group.hiddenCount, 1);
  assert.equal(group.missingCount, 1);
  const partial = projectRosterSections(layout, []).sections[0];
  assert.equal(partial.memberCount, 0);
  assert.equal(partial.missingCount, 2);
  assert.equal(JSON.stringify(layout), before, 'incomplete snapshots never prune saved relationships');
});

test('unbound legacy references are retained without binding a current same-name Agent', () => {
  const legacyId = makeRosterMemberId('hashi', 's', 'reused');
  const legacy = { ...emptyRosterLayout('s'), groups: [{ id: 'g', name: 'Research', member_ids: [legacyId] }] };
  const known = projectAgentMembers([{ id: 'reused', agent_lifecycle_id: 'creation-b' }], 's');
  const draft = materializeRosterDraft(legacy, known);
  const sections = projectRosterSections(draft, known).sections;
  assert.deepEqual(draft.groups[0].member_ids, [legacyId], 'legacy work is preserved');
  assert.equal(sections[0].members.length, 0, 'no lifecycle evidence exists for the old assignment');
  assert.equal(sections.at(-1).members.length, 1);
});

test('missing lifecycle evidence cannot create a reusable saved group identity', () => {
  const unknown = projectAgentMembers([{ id: 'unverified', online: false }], 's');
  assert.equal(unknown[0].identityVerified, false);
  const draft = materializeRosterDraft(addRosterGroup(emptyRosterLayout('s'), 'g', 'Research'), unknown);
  assert.deepEqual(draft.ungrouped_member_ids, [], 'unverified identities are not persisted');
  const sections = projectRosterSections(draft, unknown).sections;
  assert.equal(sections.at(-1).members[0].subjectId, 'unverified', 'the normal list stays usable');
});
