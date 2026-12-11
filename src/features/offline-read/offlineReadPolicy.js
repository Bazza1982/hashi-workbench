import { fingerprintText } from '../../../shared/chat_draft_contract.js';

export const OFFLINE_READ_PREF_KEY = 'workbench-offline-read-enabled-v1';
export const OFFLINE_READ_LAST_CONNECTION_KEY = 'workbench-offline-read-last-connection-v1';
export const OFFLINE_READ_DB = 'workbench-offline-read-v1';
export const OFFLINE_READ_STORE = 'snapshots';
export const OFFLINE_READ_META_STORE = 'meta';
export const OFFLINE_READ_MAX_BYTES = 50 * 1024 * 1024;
export const OFFLINE_READ_MAX_MESSAGES_PER_AGENT = 200;
export const OFFLINE_READ_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

function cleanString(value, max = 8192) {
  if (typeof value !== 'string') return '';
  return value.slice(0, max);
}

export function offlineReadEnabled(storage = globalThis.localStorage) {
  try { return storage?.getItem(OFFLINE_READ_PREF_KEY) !== '0'; } catch { return true; }
}

export function setOfflineReadEnabled(enabled, storage = globalThis.localStorage) {
  try {
    if (enabled) storage?.setItem(OFFLINE_READ_PREF_KEY, '1');
    else storage?.setItem(OFFLINE_READ_PREF_KEY, '0');
    return true;
  } catch { return false; }
}

export function offlineReadConnectionMarker({ accountId = '', connectionId = '', endpoint = '', endpointFingerprint: suppliedFingerprint = '' } = {}) {
  const id = cleanString(connectionId, 512);
  if (!id) return null;
  return {
    schemaVersion: 1,
    accountId: cleanString(accountId, 512),
    connectionId: id,
    endpointFingerprint: cleanString(suppliedFingerprint || endpointFingerprint(endpoint), 32),
  };
}

export function readOfflineReadConnectionMarker(storage = globalThis.localStorage) {
  try {
    const parsed = JSON.parse(storage?.getItem(OFFLINE_READ_LAST_CONNECTION_KEY) || 'null');
    return offlineReadConnectionMarker(parsed || {});
  } catch { return null; }
}

export function writeOfflineReadConnectionMarker(marker, storage = globalThis.localStorage) {
  const safe = offlineReadConnectionMarker(marker || {});
  if (!safe) return false;
  try { storage?.setItem(OFFLINE_READ_LAST_CONNECTION_KEY, JSON.stringify(safe)); return true; }
  catch { return false; }
}

export function clearOfflineReadConnectionMarker(storage = globalThis.localStorage) {
  try { storage?.removeItem(OFFLINE_READ_LAST_CONNECTION_KEY); return true; }
  catch { return false; }
}

export function endpointFingerprint(value = '') {
  const text = String(value || '').trim().replace(/\/+$/, '');
  return text ? fingerprintText(text) : '';
}

// Snapshots retain a fingerprint, not a URL. Local clients need the real
// configured URL so they do not hash that fingerprint a second time. Only
// reuse it when it still matches the source of any restored snapshot.
export function offlineDisplayConnectionScope(endpoint = '', snapshotFingerprint = '') {
  const normalized = String(endpoint || '').trim().replace(/\/+$/, '');
  if (!normalized) return '';
  if (snapshotFingerprint && endpointFingerprint(normalized) !== snapshotFingerprint) return '';
  return normalized;
}

export function offlineReadScope({ accountId = '', connectionId = '', endpoint = '', agentId = '', sessionId = '', contextGeneration = null } = {}) {
  if (!connectionId || !agentId || !sessionId) return null;
  return JSON.stringify([String(accountId || ''), String(connectionId), endpointFingerprint(endpoint), String(agentId), String(sessionId), contextGeneration ?? null]);
}

export function sanitizeOfflineMessage(message = {}) {
  const rawContent = typeof message.content === 'string'
    ? message.content
    : (typeof message.text === 'string' ? message.text : '');
  const content = cleanString(rawContent, 200000);
  const contentTruncated = rawContent.length > 200000 || message.offlineContentTruncated === true;
  const originalLength = contentTruncated
    ? (Number.isFinite(Number(message.originalContentLength)) && Number(message.originalContentLength) > content.length
      ? Number(message.originalContentLength)
      : rawContent.length)
    : null;
  if (!content && !message.commandUI && !message.attachments?.length) return null;
  const attachments = Array.isArray(message.attachments) ? message.attachments.map((item) => {
    const image = item?.modality === 'image' || item?.kind === 'image'
      || String(item?.mime_type || item?.mediaType || '').startsWith('image/');
    const messageId = image ? cleanString(item?.message_id || '', 512) : '';
    const attachmentId = image ? cleanString(item?.attachment_id || '', 512) : '';
    return {
    name: cleanString(item?.name || item?.filename || item?.displayName || '', 512),
    filename: cleanString(item?.filename || item?.name || '', 512),
    caption: cleanString(item?.caption || '', 2048),
    semantic_role: cleanString(item?.semantic_role || '', 64),
    mediaType: cleanString(item?.mime_type || item?.media_type || item?.mediaType || item?.type || '', 128),
    ...(messageId && attachmentId ? { message_id: messageId, attachment_id: attachmentId, modality: 'image' } : {}),
    size: item?.size != null && Number.isFinite(Number(item.size)) ? Math.max(0, Number(item.size)) : null,
    offlineUnavailable: !messageId || !attachmentId,
  }; }).filter((item) => item.name || item.attachment_id) : [];
  return {
    role: cleanString(message.role || '', 32),
    content,
    contentFormat: cleanString(message.contentFormat || '', 32),
    channel: cleanString(message.channel || message.activityChannel || '', 64),
    kind: cleanString(message.kind || '', 64),
    createdAt: cleanString(message.createdAt || message.timestamp || '', 64),
    messageRef: cleanString(message.messageRef || message.messageId || message.id || '', 512) || null,
    canonicalMessageRef: cleanString(message.canonicalMessageRef || '', 512) || null,
    requestId: cleanString(message.requestId || message.activityRequestId || '', 512) || null,
    logicalId: cleanString(message.logicalId || message.logicalAnswerId || '', 512) || null,
    revision: message.revision != null && Number.isFinite(Number(message.revision)) ? Number(message.revision) : null,
    sourceSequence: message.sourceSequence != null && Number.isFinite(Number(message.sourceSequence)) ? Number(message.sourceSequence) : null,
    sessionId: cleanString(message.sessionId || '', 512) || null,
    contextGeneration: message.contextGeneration ?? null,
    attachments,
    offlineSnapshot: true,
    ...(contentTruncated ? { offlineContentTruncated: true, originalContentLength: originalLength } : {}),
  };
}

export function sanitizeAgent(agent = {}) {
  const active = agent.active !== false && agent.isActive !== false && agent.is_active !== false;
  const lifecycle = typeof agent.agent_lifecycle_id === 'string' ? agent.agent_lifecycle_id.trim() : '';
  return {
    id: cleanString(agent.id || '', 512),
    name: cleanString(agent.name || '', 512),
    displayName: cleanString(agent.displayName || agent.display_name || '', 512),
    active,
    online: false,
    offlineSnapshot: true,
    // Group membership is keyed by the immutable creation id, not by the
    // reusable route/name. A cache without it turns every cached member into
    // an unverified newcomer, so saved groups lose their members and all of
    // them reappear as ungrouped while HASHI is away.
    ...(lifecycle ? { agent_lifecycle_id: lifecycle } : {}),
  };
}

// A snapshot written before the cache kept creation identities has no
// agent_lifecycle_id, so restoring it turns a saved member into an unverified
// newcomer. The Agent id cannot decide this on its own: it is a reusable route,
// and a rebuilt Agent keeps the route and the name while its conversation is a
// new one. Only the same conversation proves that a stored snapshot belongs to
// the creation the connected Agent list names now, so fill a missing lifecycle
// only when the snapshot's session matches that Agent's current session. A
// snapshot that already names another creation keeps it, and one without
// matching evidence is left unverified instead of adopting a history it never
// had.
// The Agent's current conversation is reported from more than one place, and
// those reports do not arrive together: the Agent list is published before the
// session list is refilled (useWorkbenchController hydrateAgents/hydrateSessions).
// Taking whichever value happens to be present therefore lets a stale session
// list vouch for a conversation the Agent has already replaced, which is the
// same misattribution as matching on the reusable id. A value is evidence only
// when every report that names one names the same conversation; while they
// disagree the caller waits for the next report instead of guessing.
export function resolveConfirmedSessionId(candidates = []) {
  const values = new Set();
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const value = cleanString(candidate, 512).trim();
    if (value) values.add(value);
  }
  return values.size === 1 ? [...values][0] : '';
}

// The snapshot write and the identity repair have to answer the same question
// -- which conversation is this Agent's now -- from the same reports, or they
// disagree about whether a stored conversation is still the Agent's own: the
// write relabels a correct snapshot with a creation that never owned it, while
// the repair refuses to. Both callers resolve it here.
export function resolveAgentSessionId(agent = {}, state = {}, session = {}) {
  return resolveConfirmedSessionId([
    state?.sessionId,
    session?.id, session?.session_id,
    agent?.frontend_session_id, agent?.conversation_session_id,
  ]);
}

export function patchOfflineSnapshotIdentity(row, identityByAgentId = null) {
  const agentId = cleanString(row?.agent?.id || '', 512);
  if (!agentId || !identityByAgentId) return null;
  const resolved = identityByAgentId instanceof Map
    ? identityByAgentId.get(agentId)
    : identityByAgentId[agentId];
  const lifecycle = cleanString(resolved?.lifecycle || '', 512).trim();
  if (!lifecycle) return null;
  const stored = typeof row.agent.agent_lifecycle_id === 'string' ? row.agent.agent_lifecycle_id.trim() : '';
  if (stored) return null;
  const currentSession = cleanString(resolved?.sessionId || '', 512).trim();
  const storedSession = cleanString(row.session?.id || '', 512).trim();
  if (!currentSession || storedSession !== currentSession) return null;
  return { ...row, agent: { ...row.agent, agent_lifecycle_id: lifecycle } };
}

export function makeOfflineSnapshot({ scope, accountId = '', connectionId, endpoint = '', mediaNamespace = '', agent, session = {}, state = {}, refreshedAt = Date.now() } = {}) {
  if (!scope || !connectionId || !agent?.id || !state?.sessionId) return null;
  const eligible = (state.messages || []).filter((message) => !message?.activityTransient && !message?.optimistic);
  const messages = eligible.slice(-OFFLINE_READ_MAX_MESSAGES_PER_AGENT).map(sanitizeOfflineMessage).filter(Boolean);
  const historyTruncated = eligible.length > OFFLINE_READ_MAX_MESSAGES_PER_AGENT || state.olderHistoryComplete !== true;
  const hasTruncatedContent = messages.some((item) => item?.offlineContentTruncated === true);
  return {
    schemaVersion: 1,
    scope,
    mediaNamespace,
    accountId: cleanString(accountId, 512),
    connectionId: cleanString(connectionId, 512),
    endpointFingerprint: endpointFingerprint(endpoint),
    agent: sanitizeAgent(agent),
    session: {
      id: cleanString(state.sessionId, 512),
      contextGeneration: state.contextGeneration ?? null,
      label: cleanString(session?.label || session?.name || '', 512),
    },
    messages,
    historyTruncated,
    retainedMessageCount: messages.length,
    totalMessageCount: eligible.length,
    hasTruncatedContent,
    refreshedAt: Number(refreshedAt) || Date.now(),
    lastAccessedAt: Date.now(),
    byteEstimate: JSON.stringify(messages).length * 2,
  };
}

export function offlineReadSnapshotFingerprint(snapshot = {}) {
  return endpointFingerprint(JSON.stringify({
    scope: snapshot.scope || '',
    mediaNamespace: snapshot.mediaNamespace || '',
    accountId: snapshot.accountId || '',
    connectionId: snapshot.connectionId || '',
    endpointFingerprint: snapshot.endpointFingerprint || '',
    agent: snapshot.agent || {},
    session: snapshot.session || {},
    messages: snapshot.messages || [],
    historyTruncated: snapshot.historyTruncated ?? null,
    retainedMessageCount: snapshot.retainedMessageCount ?? null,
    totalMessageCount: snapshot.totalMessageCount ?? null,
    hasTruncatedContent: snapshot.hasTruncatedContent ?? null,
  }));
}

function offlineAgentFromSnapshot(agent = {}) {
  const id = cleanString(agent.id || '', 512);
  const active = agent.active !== false && agent.isActive !== false && agent.is_active !== false;
  const lifecycle = cleanString(agent.agent_lifecycle_id || '', 512);
  return {
    id,
    name: cleanString(agent.name || id, 512),
    displayName: cleanString(agent.displayName || agent.display_name || agent.name || id, 512),
    active,
    isActive: active,
    is_active: active,
    online: false,
    status: 'offline',
    offlineSnapshot: true,
    ...(lifecycle ? { agent_lifecycle_id: lifecycle } : {}),
  };
}

function offlineMessageFromSnapshot(message = {}, index, sessionId, contextGeneration) {
  const safe = sanitizeOfflineMessage(message);
  if (!safe) return null;
  const messageRef = cleanString(safe.messageRef || '', 512);
  return {
    ...safe,
    id: messageRef || `offline-message-${index}`,
    messageRef: messageRef || `offline-message-${index}`,
    timestamp: safe.createdAt || null,
    sessionId: safe.sessionId || sessionId || null,
    contextGeneration: safe.contextGeneration ?? contextGeneration ?? null,
    source: 'offline-cache',
    offlineSnapshot: true,
  };
}

export function selectOfflineReadRows(rows = [], marker = null) {
  if (!marker?.connectionId) return [];
  const accountId = String(marker.accountId || '');
  const endpoint = String(marker.endpointFingerprint || '');
  return (Array.isArray(rows) ? rows : []).filter((row) => (
    row?.schemaVersion === 1
    && String(row.connectionId || '') === String(marker.connectionId)
    && String(row.endpointFingerprint || '') === endpoint
    && (accountId ? String(row.accountId || '') === accountId : !String(row.accountId || ''))
    && row.agent?.id
    && row.session?.id
  ));
}

export function mergeCommittedOfflineReadRows(rows = [], changes = {}, marker = null) {
  const removed = new Set(Array.isArray(changes?.removedScopes) ? changes.removedScopes : []);
  const byScope = new Map();
  for (const row of selectOfflineReadRows(rows, marker)) {
    if (!removed.has(row.scope)) byScope.set(row.scope, row);
  }
  for (const row of selectOfflineReadRows(changes?.committed, marker)) {
    if (!removed.has(row.scope)) byScope.set(row.scope, row);
  }
  return [...byScope.values()];
}

export function offlineReadMarkerFromRow(row = {}) {
  return offlineReadConnectionMarker({
    accountId: row.accountId,
    connectionId: row.connectionId,
    endpointFingerprint: row.endpointFingerprint,
  });
}

export function inferOfflineReadConnectionMarker(rows = []) {
  const markers = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const marker = offlineReadMarkerFromRow(row);
    if (!marker || !row?.agent?.id || !row?.session?.id) continue;
    const key = JSON.stringify(marker);
    markers.set(key, marker);
  }
  return markers.size === 1 ? [...markers.values()][0] : null;
}

export function offlineReadViewFromRows(rows = []) {
  const latestByAgent = new Map();
  for (const row of rows) {
    const agentId = String(row?.agent?.id || '');
    if (!agentId) continue;
    const current = latestByAgent.get(agentId);
    const sameSession = current && row.session?.id === current.session?.id;
    const rowGeneration = row.session?.contextGeneration;
    const currentGeneration = current?.session?.contextGeneration;
    const canonicalGenerationWins = sameSession
      && Number.isSafeInteger(rowGeneration) && Number.isSafeInteger(currentGeneration)
      && rowGeneration !== currentGeneration;
    if (!current || (canonicalGenerationWins
      ? rowGeneration > currentGeneration
      : Number(row.refreshedAt || 0) >= Number(current.refreshedAt || 0))) {
      latestByAgent.set(agentId, row);
    }
  }
  const ordered = [...latestByAgent.values()].sort((a, b) => (
    Number(b.refreshedAt || 0) - Number(a.refreshedAt || 0)
  ));
  const agents = [];
  const sessions = Object.create(null);
  const stateMap = Object.create(null);
  for (const row of ordered) {
    const agent = offlineAgentFromSnapshot(row.agent);
    const sessionId = cleanString(row.session?.id || '', 512);
    const contextGeneration = row.session?.contextGeneration ?? null;
    const messages = (Array.isArray(row.messages) ? row.messages : [])
      .map((message, index) => offlineMessageFromSnapshot(message, index, sessionId, contextGeneration)).filter(Boolean);
    agents.push(agent);
    sessions[agent.id] = {
      id: sessionId,
      session_id: sessionId,
      contextGeneration,
      label: cleanString(row.session?.label || '', 512),
      offlineSnapshot: true,
    };
    // Old snapshots do not prove that the whole conversation was cached.
    const historyTruncated = row.historyTruncated !== false;
    const hasTruncatedContent = Boolean(row.hasTruncatedContent)
      || messages.some((item) => item?.offlineContentTruncated === true);
    stateMap[agent.id] = {
      sessionId,
      contextGeneration,
      historyStatus: 'offline',
      hasTranscriptSnapshot: true,
      olderHistoryComplete: !historyTruncated,
      olderHistoryStatus: historyTruncated ? 'incomplete' : 'complete',
      historyTruncated,
      offlineSnapshotIncomplete: historyTruncated,
      offlineHasTruncatedContent: hasTruncatedContent,
      retainedMessageCount: messages.length,
      totalMessageCount: Number.isFinite(Number(row.totalMessageCount)) ? Number(row.totalMessageCount) : messages.length,
      messages,
      offlineSnapshot: true,
    };
  }
  const newest = ordered.reduce((max, row) => Math.max(max, Number(row.refreshedAt || 0)), 0);
  return {
    agents,
    sessions,
    stateMap,
    connectionId: ordered[0]?.connectionId || '',
    connectionScope: ordered[0]?.endpointFingerprint || '',
    mediaNamespace: ordered[0]?.mediaNamespace || '',
    lastContentAt: newest || null,
  };
}
