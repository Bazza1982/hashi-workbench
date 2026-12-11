// Telegram IDs are decimal strings so no browser number conversion loses precision.
export function normalizeTelegramUserId(value) {
  if (typeof value !== 'string' || !/^[0-9]{1,16}$/u.test(value.trim())) return null;
  const id=BigInt(value.trim());
  return id > 0n && id <= 4503599627370495n ? id.toString() : null;
}

export function parseTelegramAccessSnapshot(value, agentId) {
  if (!value || value.ok !== true || value.management_supported !== true
      || value.agent_id !== agentId || typeof value.revision !== 'string'
      || (value.global_management_supported !== undefined
          && typeof value.global_management_supported !== 'boolean')
      || !/^[a-f0-9]{64}$/u.test(value.revision)) return null;
  const lists=[value.global_user_ids,value.agent_user_ids];
  if (lists.some(list=>!Array.isArray(list) || list.length>500
      || list.some(id=>normalizeTelegramUserId(id)!==id)
      || new Set(list).size!==list.length)) return null;
  const primary=value.primary_user_id;
  if (primary===null && lists[0].length) return null;
  if (primary!==null && (normalizeTelegramUserId(primary)!==primary || !lists[0].includes(primary))) return null;
  return {revision:value.revision,primary,global:lists[0],agent:lists[1],
    globalManagementSupported:value.global_management_supported ?? true};
}
