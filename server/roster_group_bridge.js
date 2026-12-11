import { makeRosterMemberId, parseRosterMemberId, validateRosterLayout, RosterError } from '../shared/roster_layout_contract.js';


const LIFECYCLE_SUBJECT = '@lifecycle/';
const UNVERIFIED_SUBJECT = '@unverified/';

/**
 * The identity an Agent has on both sides of the bridge.
 *
 * The layout keys a member by its immutable lifecycle (an Agent name can be
 * reused by a different Agent later), while HASHI stores plain Agent names.
 * New assignments use the connection's Agent list. Existing assignments use
 * the identities stored by the instance.
 */
export function agentIdentityMaps(agents = [], scopeId) {
  const nameByMemberId = new Map();
  for (const agent of (Array.isArray(agents) ? agents : [])) {
    const id = typeof agent?.id === 'string' ? agent.id.trim() : '';
    const name = typeof agent?.name === 'string' && agent.name.trim() ? agent.name.trim() : id;
    if (!name) continue;
    const lifecycle = typeof agent?.agent_lifecycle_id === 'string' ? agent.agent_lifecycle_id.trim() : '';
    const memberId = makeRosterMemberId(
      'hashi', scopeId, lifecycle ? LIFECYCLE_SUBJECT + lifecycle : UNVERIFIED_SUBJECT + (id || name),
    );
    nameByMemberId.set(memberId, name);
  }
  return { nameByMemberId };
}

function storedIdentity(document, name) {
  const stored = document?.member_identities;
  return stored && Object.hasOwn(stored, name) && typeof stored[name] === 'string' ? stored[name] : '';
}

function hashiMemberId(document, name, scopeId) {
  const identity = storedIdentity(document, name);
  if (identity) {
    try { return makeRosterMemberId('hashi', scopeId, identity); } catch {}
  }
  // A legacy name does not identify a particular incarnation of an Agent.
  return makeRosterMemberId('hashi', scopeId, name);
}

/** Encode the target document, using current instance records to preserve history. */
export function layoutToHashi(layout, scopeId, { identities = null, current = null, onOmit = null } = {}) {
  const omitted = [];
  const currentNames = new Map();
  if (current) {
    const names = current.groups.flatMap(group => Array.isArray(group?.members) ? group.members : [])
      .concat(current.ungrouped_members).map(String);
    for (const name of names) currentNames.set(hashiMemberId(current, name, scopeId), name);
  }
  const retainedNames = new Set();
  const desiredIds = layout.groups.flatMap(group => group.member_ids).concat(layout.ungrouped_member_ids);
  for (const id of desiredIds) {
    if (currentNames.has(id)) retainedNames.add(currentNames.get(id).toLowerCase());
  }
  const memberIdentities = new Map();
  const usedNames = new Set();
  const names = (ids, ungrouped = false) => ids.flatMap(memberId => {
    const parsed = parseRosterMemberId(memberId);
    if (parsed.adapterId !== 'hashi' || parsed.sourceId !== scopeId) {
      throw new RosterError('roster_member_scope_mismatch', 'Member belongs to another source.', 409);
    }
    const subject = parsed.subjectId;
    const qualified = subject.startsWith(LIFECYCLE_SUBJECT) || subject.startsWith(UNVERIFIED_SUBJECT);
    const currentName = currentNames.get(memberId);
    const liveName = identities?.nameByMemberId.get(memberId);
    const name = currentName ?? liveName ?? (qualified ? null : subject);
    if (name === null) {
      omitted.push(memberId);
      return [];
    }

    const key = name.toLowerCase();
    // The editor materializes live Agents in the default ungrouped list. If
    // HASHI already holds this name for a retained historical identity, the
    // live Agent is still shown as ungrouped without a second persisted entry.
    if (ungrouped && !currentName && liveName && retainedNames.has(key)) return [];
    if (usedNames.has(key)) {
      throw new RosterError('roster_duplicate_member', 'Remove the old member reference before assigning the same Agent name.', 409);
    }
    usedNames.add(key);
    const stored = storedIdentity(current, name);
    const identity = (currentName && stored) || (liveName && subject) || stored;
    if (identity) memberIdentities.set(name, identity);
    return [name];
  });
  const groups = layout.groups.map(group => ({
    id: group.id, name: group.name, members: names(group.member_ids),
  }));
  const ungroupedMembers = names(layout.ungrouped_member_ids, true);
  if (omitted.length && typeof onOmit === 'function') onOmit(omitted);
  return {
    groups, ungrouped_members: ungroupedMembers,
    member_identities: Object.fromEntries(memberIdentities), omitted,
  };
}

/** Read shared identities from the instance. A legacy name remains unresolved. */
export function hashiToLayout(document, scopeId, revision = document?.revision ?? 0) {
  if (!document || !Array.isArray(document.groups) || !Array.isArray(document.ungrouped_members)) {
    throw new RosterError('roster_source_invalid', 'The instance returned no usable groups.', 502);
  }
  const member = name => hashiMemberId(document, String(name), scopeId);
  return validateRosterLayout({
    schema_version: 1,
    scope_id: scopeId,
    revision: Number.isSafeInteger(revision) && revision >= 0 ? revision : 0,
    groups: document.groups.map(group => ({
      id: String(group?.id ?? ''),
      name: String(group?.name ?? ''),
      member_ids: Array.isArray(group?.members) ? group.members.map(member) : [],
    })),
    ungrouped_member_ids: document.ungrouped_members.map(member),
  });
}

function assignments(layout) {
  const map = new Map();
  for (const group of layout.groups) {
    for (const memberId of group.member_ids) map.set(memberId, group.id);
  }
  for (const memberId of layout.ungrouped_member_ids) map.set(memberId, '');
  return map;
}
