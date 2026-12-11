// Narrow, scope-fenced projection of HASHI-owned Telegram access settings.
// User IDs and upstream error bodies are never logged or reflected as errors.

import { normalizeTelegramUserId, parseTelegramAccessSnapshot } from '../shared/telegram_access_contract.js';

export function sanitizeTelegramAccessBody(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
      || Object.keys(raw).length !== 4
      || !['expected_revision','scope','action','user_id'].every(key=>Object.hasOwn(raw,key))
      || typeof raw.expected_revision !== 'string'
      || !/^[a-f0-9]{64}$/u.test(raw.expected_revision)
      || !['global','agent'].includes(raw.scope)
      || !['add','remove'].includes(raw.action)) return null;
  const user_id=normalizeTelegramUserId(raw.user_id);
  return user_id ? {expected_revision:raw.expected_revision,scope:raw.scope,action:raw.action,user_id} : null;
}

export function publicTelegramAccessPayload(raw, status, agentId) {
  const invalid = code => ({ok:false,error_code:code});
  if (!raw || typeof raw !== 'object' || raw.ok !== true) {
    return invalid(status===404 || status===501 ? 'telegram_access_unavailable'
      : raw?.error_code==='telegram_access_changed' ? 'telegram_access_changed'
        : 'telegram_access_failed');
  }
  const snapshot=parseTelegramAccessSnapshot(raw,agentId);
  if (!snapshot) return invalid('telegram_access_unavailable');
  return {ok:true,management_supported:true,agent_id:agentId,revision:snapshot.revision,
    global_management_supported:snapshot.globalManagementSupported,
    primary_user_id:snapshot.primary,global_user_ids:snapshot.global,agent_user_ids:snapshot.agent};
}

export async function requestTelegramAccessViaBridge({bridgeRequest,agentId,body,debugLog}) {
  const agent=String(agentId || '').trim();
  if (!agent || agent.length>160) return {status:400,payload:{ok:false,error_code:'invalid_agent_id'}};
  const mutation=body!==undefined;
  const safeBody=mutation ? sanitizeTelegramAccessBody(body) : null;
  if (mutation && !safeBody) return {status:400,payload:{ok:false,error_code:'invalid_request'}};
  const options=mutation ? {
    method:'PUT',cache:'no-store',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(safeBody),
  } : {method:'GET',cache:'no-store'};
  const response=await bridgeRequest(`/api/admin/agents/${encodeURIComponent(agent)}/telegram-access`,options);
  const raw=await response.json().catch(()=>null);
  const projected=publicTelegramAccessPayload(raw,response.status,agent);
  debugLog?.record('agent.telegram_access.request', {
    status:response.status,operation:mutation ? 'change' : 'read',
    error_code:projected.ok ? null : projected.error_code,
  });
  return {status:!projected.ok && response.status<400 ? 502 : response.status,payload:projected};
}
