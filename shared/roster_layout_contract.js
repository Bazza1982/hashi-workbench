/** Display organisation only. Never an execution, broadcast or permission group. */
export const ROSTER_SCHEMA_VERSION = 1;
export const ROSTER_LIMITS = Object.freeze({ groups: 128, members: 4096, id: 512, name: 80, bytes: 1024 * 1024 });
export class RosterError extends Error {
  constructor(code, message, status = 400) { super(message); this.name = 'RosterError'; this.code = code; this.status = status; }
}
const fail = (code, message, status) => { throw new RosterError(code, message, status); };
function object(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail('roster_invalid', 'Expected an object.');
  if (Object.keys(value).some(key => !keys.includes(key))) fail('roster_invalid', 'Unexpected document field.');
}
export function rosterId(value) {
  if (typeof value !== 'string' || !value || value !== value.trim() || value.length > ROSTER_LIMITS.id
      || /[\u0000-\u001f\u007f]/u.test(value)) fail('roster_invalid_id', 'Invalid identifier.');
  return value;
}
export function makeRosterMemberId(adapterId, sourceId, subjectId) {
  try { return rosterId([adapterId, sourceId, subjectId].map(part => encodeURIComponent(rosterId(part))).join(':')); }
  catch (error) { if (error instanceof RosterError) throw error; fail('roster_invalid_id', 'Invalid member identifier.'); }
}
export function parseRosterMemberId(value) {
  const parts = rosterId(value).split(':');
  if (parts.length !== 3) fail('roster_invalid_id', 'Invalid member identifier.');
  try {
    const decoded = parts.map(part => rosterId(decodeURIComponent(part)));
    if (makeRosterMemberId(...decoded) !== value) fail('roster_invalid_id', 'Member identifier must be canonical.');
    return { adapterId: decoded[0], sourceId: decoded[1], subjectId: decoded[2] };
  } catch (error) { if (error instanceof RosterError) throw error; fail('roster_invalid_id', 'Invalid member identifier.'); }
}
export function rosterRevision(value) {
  if (!Number.isSafeInteger(value) || value < 0) fail('roster_invalid_revision', 'Invalid revision.');
  return value;
}
export function emptyRosterLayout(scopeId) {
  return { schema_version: 1, scope_id: rosterId(scopeId), revision: 0, groups: [], ungrouped_member_ids: [] };
}
/** Returns a detached, normalised document. Duplicate references are errors, not silent edits. */
export function validateRosterLayout(value, { writable = false, sourceId = null } = {}) {
  const revisionKey = writable ? 'expected_revision' : 'revision';
  object(value, ['schema_version', 'scope_id', revisionKey, 'groups', 'ungrouped_member_ids']);
  if (value.schema_version !== 1) fail('roster_version_unsupported', 'Unsupported roster schema.', 409);
  const scopeId = rosterId(value.scope_id);
  const revision = rosterRevision(value[revisionKey]);
  if (!Array.isArray(value.groups) || !Array.isArray(value.ungrouped_member_ids)) fail('roster_invalid', 'Expected ordered arrays.');
  if (value.groups.length > ROSTER_LIMITS.groups) fail('roster_limit', 'Too many groups.', 413);
  const groupsSeen = new Set(); const membersSeen = new Set();
  const memberIds = ids => {
    if (!Array.isArray(ids)) fail('roster_invalid', 'Expected member identifiers.');
    return ids.map(id => {
      const parsed = parseRosterMemberId(id);
      if (sourceId !== null && (parsed.adapterId !== 'hashi' || parsed.sourceId !== sourceId)) {
        fail('roster_member_scope_mismatch', 'Member belongs to another source.', 409);
      }
      if (membersSeen.has(id)) fail('roster_duplicate_member', 'A member may occur only once.');
      membersSeen.add(id);
      if (membersSeen.size > ROSTER_LIMITS.members) fail('roster_limit', 'Too many member references.', 413);
      return id;
    });
  };
  const groups = value.groups.map(group => {
    object(group, ['id', 'name', 'member_ids']);
    const id = rosterId(group.id);
    if (id === '__ungrouped__' || groupsSeen.has(id)) fail('roster_duplicate_group', 'Invalid or duplicate group identifier.');
    groupsSeen.add(id);
    if (typeof group.name !== 'string') fail('roster_invalid_name', 'Group name is required.');
    const name = group.name.trim();
    if (!name || [...name].length > ROSTER_LIMITS.name || /[\u0000-\u001f\u007f]/u.test(name)) {
      fail('roster_invalid_name', 'Invalid group name.');
    }
    return { id, name, member_ids: memberIds(group.member_ids) };
  });
  return { schema_version: 1, scope_id: scopeId, [revisionKey]: revision, groups,
    ungrouped_member_ids: memberIds(value.ungrouped_member_ids) };
}
export function rosterContentEqual(a, b) {
  return Boolean(a && b && a.scope_id === b.scope_id
    && JSON.stringify(a.groups) === JSON.stringify(b.groups)
    && JSON.stringify(a.ungrouped_member_ids) === JSON.stringify(b.ungrouped_member_ids));
}
export function rosterWriteBody(layout, expectedRevision = layout.revision) {
  return validateRosterLayout({ schema_version: 1, scope_id: layout.scope_id, expected_revision: expectedRevision,
    groups: layout.groups, ungrouped_member_ids: layout.ungrouped_member_ids }, { writable: true });
}
