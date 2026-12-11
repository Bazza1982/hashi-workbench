import { isSystemDefaultTitle } from './simpleUpgradeText.js';

export function connectionHeaders(connection) {
  const connectionEpoch = Number(connection?.connection_epoch);
  if (!connection?.id || !connection?.remote_url || !connection?.authorization_namespace
      || !connection?.authenticated_instance_id || !Number.isSafeInteger(connectionEpoch)
      || connectionEpoch < 0) {
    throw new Error('hashi_connection_scope_unavailable');
  }
  return {
    'x-workbench-connection-id': connection.id,
    'x-workbench-connection-url': connection.remote_url,
    'x-workbench-authorization-namespace': connection.authorization_namespace,
    'x-workbench-instance-id': connection.authenticated_instance_id,
    'x-workbench-connection-epoch': String(connectionEpoch),
  };
}

export async function simpleRequest(connection, path, options = {}) {
  const response = await fetch(`/api/simple${path}`, { ...options, headers: {
    ...(options.body ? { 'Content-Type':'application/json' } : {}), ...options.headers,
    ...connectionHeaders(connection),
  } });
  const payload = await response.json();
  if (!response.ok || payload.ok === false) throw new Error(payload.error_code || `HTTP ${response.status}`);
  return payload;
}

function isUnusedSystemConversation(row) {
  return row?.title_source === 'system' && !row?.is_default
    && isSystemDefaultTitle(row?.title);
}

export function visibleConversations(rows, query = '', { status = 'active', selectedSessionId = '' } = {}) {
  const needle = query.trim().toLocaleLowerCase();
  return (Array.isArray(rows) ? rows : []).filter(row => row?.session_id && row.status === status
    && (!row.session_kind || row.session_kind === 'conversation')
    && (status !== 'active' || row.session_id === selectedSessionId || !isUnusedSystemConversation(row))
    && (!needle || String(row.title || '').toLocaleLowerCase().includes(needle)));
}

export function sessionDateBucket(updatedAt, now = new Date()) {
  const updated = new Date(updatedAt);
  const current = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(updated.getTime()) || Number.isNaN(current.getTime())) return 'older';
  const currentDay = Date.UTC(current.getFullYear(), current.getMonth(), current.getDate());
  const updatedDay = Date.UTC(updated.getFullYear(), updated.getMonth(), updated.getDate());
  const difference = Math.floor((currentDay - updatedDay) / 86400000);
  if (difference <= 0) return 'today';
  if (difference === 1) return 'yesterday';
  if (difference <= 7) return 'previous7Days';
  return 'older';
}

export function groupConversationsByDate(rows, query = '', { status = 'active', now = new Date(), selectedSessionId = '' } = {}) {
  const ordered = visibleConversations(rows, query, { status, selectedSessionId }).slice().sort((left, right) => {
    const rightTime = Date.parse(right?.updated_at || '') || 0;
    const leftTime = Date.parse(left?.updated_at || '') || 0;
    return rightTime - leftTime;
  });
  const groups = new Map([
    ['today', []],
    ['yesterday', []],
    ['previous7Days', []],
    ['older', []],
  ]);
  for (const row of ordered) groups.get(sessionDateBucket(row.updated_at, now)).push(row);
  return [...groups].map(([key, conversations]) => ({ key, conversations }))
    .filter(group => group.conversations.length > 0);
}
