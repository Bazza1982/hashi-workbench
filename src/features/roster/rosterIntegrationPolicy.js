import { selectRegistryAgents } from '../agent-registry/agentRegistryPolicy.js';
import { projectAgentMembers, projectRosterSections } from './rosterPolicy.js';

/** Preserve the legacy selector exactly unless custom groups have been saved. */
export function selectRosterRegistryAgents(agents, options = {}, layout = null) {
  if (!layout?.groups.length) return selectRegistryAgents(agents, options);
  const members = projectAgentMembers(agents, layout.scope_id);
  const query = String(options.query || '').trim().toLocaleLowerCase();
  const matching = new Set(selectRegistryAgents(agents, { ...options, expanded: true }).visible.map(agent => agent.id));
  const statusMatching = new Set(selectRegistryAgents(agents, { ...options, query: '', expanded: true }).visible.map(agent => agent.id));
  const grouped = projectRosterSections(layout, members, (member, group) => matching.has(member.subjectId)
    || (query && group.name.toLocaleLowerCase().includes(query) && statusMatching.has(member.subjectId)));
  const visible = grouped.sections.flatMap(section => section.members.map(member => member.data));
  return { visible, total: visible.length, hasMore: false };
}
export function orderRosterConversationRows(rows, layout) {
  if (!layout?.groups.length) return rows;
  const members = projectAgentMembers(rows.map(row => row.agent), layout.scope_id);
  const sectionBySubject = new Map();
  projectRosterSections(layout, members).sections.forEach((section, sectionIndex) => {
    for (const member of section.members) sectionBySubject.set(member.subjectId, sectionIndex);
  });
  // Groups stay in their saved order, while the already recent-first rows keep
  // their relative order inside each group.
  return rows.map((row, index) => ({ row, index, section: sectionBySubject.get(row.agent.id) ?? Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => a.section - b.section || a.index - b.index)
    .map(item => item.row);
}


/**
 * Put an absent seat back where it sat. A member the list cannot resolve has no
 * recency of its own, so the remembered order is the only evidence of where it
 * belongs: it is placed next to the neighbours that are still live rather than
 * jumping to the front of the group or to its end. When a seat has no live
 * neighbour left - the whole group dropped out at once, or every neighbour is
 * absent too - the remembered relative order is all the evidence there is, and
 * before anything was shown the order the seats arrive in (the saved order) is.
 */
export function placeAbsentRosterMembers(liveRows, absent, remembered = []) {
  if (!absent.length) return liveRows;
  const live = new Set(liveRows.map(member => member.id));
  const at = new Map(remembered.map((id, index) => [id, index]));
  const seatOrder = member => at.get(member.id) ?? Number.MAX_SAFE_INTEGER;
  const after = new Map();
  const before = new Map();
  const loose = [];
  // Ascending remembered order, so seats sharing an anchor keep their order
  // instead of being inserted in front of each other.
  for (const member of [...absent].sort((a, b) => seatOrder(a) - seatOrder(b))) {
    const index = at.has(member.id) ? at.get(member.id) : -1;
    let previous = null;
    let next = null;
    for (let i = index - 1; index >= 0 && i >= 0 && !previous; i -= 1) if (live.has(remembered[i])) previous = remembered[i];
    for (let i = index + 1; index >= 0 && !previous && i < remembered.length && !next; i += 1) if (live.has(remembered[i])) next = remembered[i];
    const bucket = previous ? after : (next ? before : null);
    if (!bucket) { loose.push(member); continue; }
    const anchor = previous || next;
    if (!bucket.has(anchor)) bucket.set(anchor, []);
    bucket.get(anchor).push(member);
  }
  const rows = [];
  for (const row of liveRows) rows.push(...before.get(row.id) || [], row, ...after.get(row.id) || []);
  return rows.concat(loose);
}

/** Registry uses saved member order; Chat uses its recent-first child order. */
export function orderRosterSectionMembers(members, subjectOrder, view) {
  if (view !== 'chat') return members;
  return members.map((member, index) => ({
    member,
    index,
    order: subjectOrder.get(member.subjectId) ?? Number.MAX_SAFE_INTEGER,
  })).sort((a, b) => a.order - b.order || a.index - b.index).map(item => item.member);
}
