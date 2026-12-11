import { makeRosterMemberId } from '../shared/roster_layout_contract.js';
import { rosterConnectionContext } from './roster_layout_store.js';

const normalizedInstance = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const validReceipt = (event, state) => event?.state === state
  && typeof event.package_id === 'string' && /^[a-zA-Z0-9-]{1,128}$/.test(event.package_id)
  && typeof event.agent_lifecycle_id === 'string' && /^[0-9a-f]{32}$/.test(event.agent_lifecycle_id)
  && typeof event.agent_id === 'string' && Boolean(event.agent_id.trim())
  && event.agent_id === event.agent_id.trim() && event.agent_id.length <= 200
  && !/[\u0000-\u001f\u007f]/u.test(event.agent_id)
  && typeof event.completed_at === 'string' && Number.isFinite(Date.parse(event.completed_at));

/** Caller authenticates the captured Remote target before reading this payload. */
export function reconcileRosterDepartures({ store, payload, connection, authenticatedInstanceId, assertCurrent = () => {} }) {
  const facts = payload?.agent_departures;
  if (payload?.ok !== true || !Array.isArray(payload.agents)
      || facts?.schema_version !== 1 || !Array.isArray(facts.events)
      || !normalizedInstance(authenticatedInstanceId)
      || normalizedInstance(facts.source_instance_id) !== normalizedInstance(authenticatedInstanceId)) return null;
  const context = rosterConnectionContext(connection);
  const latestDeparture = new Map();
  let result = null;
  for (const event of facts.events) {
    if (!validReceipt(event, 'source_cleaned')) continue;
    const lifecycleId = event.agent_lifecycle_id;
    const completed = Date.parse(event.completed_at);
    latestDeparture.set(lifecycleId, Math.max(latestDeparture.get(lifecycleId) ?? -Infinity, completed));
    const ids = [
      makeRosterMemberId('hashi', context.scopeId, '@lifecycle/' + lifecycleId),
      // Legacy name references remain retired; current Agents use lifecycle identity.
      makeRosterMemberId('hashi', context.scopeId, event.agent_id),
      makeRosterMemberId('hashi', context.scopeId, '@unverified/' + event.agent_id),
    ];
    assertCurrent();
    result = store.retireMembers(context.scopeId, ids, {
      legacyScope: context.legacyScopeId, completionId: event.package_id, assertCurrent,
    });
  }
  for (const receipt of (Array.isArray(facts.returns) ? facts.returns : [])) {
    if (!validReceipt(receipt, 'target_completed')
        || !latestDeparture.has(receipt.agent_lifecycle_id)
        || Date.parse(receipt.completed_at) <= latestDeparture.get(receipt.agent_lifecycle_id)) continue;
    assertCurrent();
    result = store.permitReturnedMember(context.scopeId,
      makeRosterMemberId('hashi', context.scopeId, '@lifecycle/' + receipt.agent_lifecycle_id),
      assertCurrent);
  }
  return result;
}
