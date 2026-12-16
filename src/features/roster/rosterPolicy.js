import { makeRosterMemberId, parseRosterMemberId, validateRosterLayout, rosterId, RosterError } from '../../../shared/roster_layout_contract.js';
export const UNGROUPED_ID = '__ungrouped__';
const compareId = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const LIFECYCLE_SUBJECT = '@lifecycle/';
const UNVERIFIED_SUBJECT = '@unverified/';

/**
 * A member saved in a group whose Agent is not in the current list.
 *
 * The reference itself is the only evidence left: a name-shaped subject still
 * names the Agent, and a reference saved before identities existed still carries
 * the Agent id, so the live Agent of that id can name it. A creation id carries
 * no name at all, so the caller supplies its own wording instead of inventing one.
 *
 * Absence is not evidence of removal: a partial snapshot (another source has not
 * arrived yet) and an unreachable instance look exactly the same from here. Only
 * a live Agent of the same id naming the seat is explicit, and it says the seat
 * predates that Agent's identity. Everything else reports what is actually known.
 */
export function unavailableMember(id, bySubject, presence = 'unknown') {
  let subject = id;
  try { subject = parseRosterMemberId(id).subjectId; } catch { /* keep the raw id */ }
  const unverified = subject.startsWith(UNVERIFIED_SUBJECT);
  const agentId = unverified ? subject.slice(UNVERIFIED_SUBJECT.length) : '';
  const known = agentId ? bySubject.get(agentId) : null;
  const named = !unverified && !subject.startsWith(LIFECYCLE_SUBJECT);
  return { id, missing: true, subject, label: known?.label || (named ? subject : ''),
    unavailable: known ? 'identity' : (presence || 'unknown') };
}
/**
 * What the list can prove about a saved seat whose Agent is not in it right
 * now: an unreachable instance and a list that is still loading say nothing
 * about whether the Agent was removed. The list and the editor share it so
 * both report the same state.
 */
export function rosterMemberPresence(roster, presence) {
  if (presence === 'offline') return 'offline';
  return roster?.status === 'loading' || roster?.status === 'idle' ? 'loading' : 'unknown';
}
export function projectAgentMembers(agents = [], scopeId) {
  if (!scopeId) return [];
  return agents.map(agent => {
    const lifecycle = typeof agent.agent_lifecycle_id === 'string'
      ? agent.agent_lifecycle_id.trim() : '';
    // A reusable route/name is not a membership identity. Keep the schema's
    // opaque three-part ID and qualify its subject with the immutable creation.
    const subject = lifecycle ? '@lifecycle/' + lifecycle : '@unverified/' + agent.id;
    return { id: makeRosterMemberId('hashi', scopeId, subject),
      subjectId: agent.id, identityVerified: Boolean(lifecycle),
      label: agent.displayName || agent.display_name || agent.name || agent.id, data: agent };
  });
}
export function projectRosterSections(layout, members = [], isVisible = () => true, presence = 'unknown') {
  if (!layout?.groups.length) return { legacy: true, sections: [] };
  const byId = new Map(members.map(member => [member.id, member]));
  const bySubject = new Map(members.map(member => [member.subjectId, member]));
  const saved = new Set([...layout.groups.flatMap(group => group.member_ids), ...layout.ungrouped_member_ids]);
  const appended = members.filter(member => !saved.has(member.id)).map(member => member.id).sort(compareId);
  const sections = [...layout.groups, { id: UNGROUPED_ID, name: '',
    member_ids: [...layout.ungrouped_member_ids, ...appended] }].map(group => {
    const all = group.member_ids.map(id => byId.get(id) || unavailableMember(id, bySubject, presence));
    return { ...group, all, memberCount: all.filter(member => !member.missing).length,
      members: all.filter(member => !member.missing && isVisible(member, group)),
      missingCount: all.filter(member => member.missing).length,
      hiddenCount: all.filter(member => !member.missing && !isVisible(member, group)).length };
  });
  return { legacy: false, sections };
}
export function materializeRosterDraft(layout, members) {
  const copy = validateRosterLayout(layout);
  const saved = new Set([...copy.groups.flatMap(group => group.member_ids), ...copy.ungrouped_member_ids]);
  copy.ungrouped_member_ids.push(...members.filter(member => member.identityVerified !== false)
    .map(member => member.id).filter(id => !saved.has(id)).sort(compareId));
  return validateRosterLayout(copy);
}
function edit(layout, fn) { const next = validateRosterLayout(layout); fn(next); return validateRosterLayout(next); }
export function addRosterGroup(layout, id, name) {
  return edit(layout, next => next.groups.push({ id: rosterId(id), name, member_ids: [] }));
}
export function renameRosterGroup(layout, id, name) {
  return edit(layout, next => { const group = next.groups.find(item => item.id === id);
    if (!group) throw new RosterError('roster_group_missing', 'Group no longer exists.'); group.name = name; });
}
export function deleteRosterGroup(layout, id) {
  return edit(layout, next => { const index = next.groups.findIndex(group => group.id === id);
    if (index < 0) throw new RosterError('roster_group_missing', 'Group no longer exists.');
    next.ungrouped_member_ids.push(...next.groups.splice(index, 1)[0].member_ids); });
}
export function moveRosterGroups(layout, id, delta) {
  return edit(layout, next => { const from = next.groups.findIndex(group => group.id === id); const to = from + delta;
    if (from < 0 || !Number.isInteger(delta) || to < 0 || to >= next.groups.length) return;
    next.groups.splice(to, 0, next.groups.splice(from, 1)[0]); });
}
function bucket(layout, id) {
  if (id === UNGROUPED_ID) return layout.ungrouped_member_ids;
  const group = layout.groups.find(item => item.id === id);
  if (!group) throw new RosterError('roster_group_missing', 'Group no longer exists.');
  return group.member_ids;
}
export function moveRosterMembers(layout, memberIds, targetId, { anchorId, after = false } = {}) {
  return edit(layout, next => {
    const selected = new Set(memberIds);
    const ordered = [...next.groups.flatMap(group => group.member_ids), ...next.ungrouped_member_ids].filter(id => selected.has(id));
    if (ordered.length !== selected.size) throw new RosterError('roster_member_missing', 'Selected member is not in the editing snapshot.');
    bucket(next, targetId); // validate before removing anything
    for (const group of next.groups) group.member_ids = group.member_ids.filter(id => !selected.has(id));
    next.ungrouped_member_ids = next.ungrouped_member_ids.filter(id => !selected.has(id));
    const target = bucket(next, targetId);
    const index = anchorId == null ? target.length : target.indexOf(anchorId);
    if (index < 0) throw new RosterError('roster_member_missing', 'The drop target is not in the editing snapshot.');
    target.splice(index + (after ? 1 : 0), 0, ...ordered);
  });
}
export function reorderRosterMember(layout, groupId, memberId, delta) {
  return edit(layout, next => { const ids = bucket(next, groupId); const from = ids.indexOf(memberId); const to = from + delta;
    if (from < 0 || ![-1, 1].includes(delta) || to < 0 || to >= ids.length) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]); });
}
export function removeRosterReference(layout, memberId) {
  return edit(layout, next => { for (const group of next.groups) group.member_ids = group.member_ids.filter(id => id !== memberId);
    next.ungrouped_member_ids = next.ungrouped_member_ids.filter(id => id !== memberId); });
}
/** Members whose unread total is known and non-zero; only these can be marked read. */
export function rosterMarkableUnreadMembers(section, unreadByAgent = {}) {
  const ids = [];
  for (const member of section?.all || []) {
    if (member.missing) continue;
    const unread = unreadByAgent[member.subjectId];
    // A still-loading count is not evidence of unread messages.
    if (!unread || unread.loading) continue;
    if (!Number.isSafeInteger(unread.count) || unread.count <= 0) continue;
    ids.push(member.subjectId);
  }
  return ids;
}

export function rosterUnreadSummary(section, unreadByAgent = {}) {
  let count = 0; let unknown = false; let storageError = false; let syncError = false;
  for (const member of section.all) {
    // A saved member without an Agent has no conversations, so it cannot make
    // the total unknown; counting it as unknown hid totals that were known.
    if (member.missing) continue;
    const unread = unreadByAgent[member.subjectId];
    if (!unread || !Number.isSafeInteger(unread.count) || unread.count < 0 || unread.unknown) unknown = true;
    else count += unread.count;
    storageError ||= Boolean(unread?.storageError); syncError ||= Boolean(unread?.syncError);
  }
  return { count, unknown, storageError, syncError };
}
export function rosterGroupLabels(layout, members, ungroupedLabel) {
  const labels = new Map();
  for (const section of projectRosterSections(layout, members).sections) {
    for (const member of section.all) if (!member.missing) labels.set(member.subjectId, section.name || ungroupedLabel);
  }
  return labels;
}
