import {
  CHAT_PIN_SCHEMA_VERSION,
  createChatPinScopeToken,
  validateChatPinScopeToken,
} from '../../../shared/chat_pin_contract.js';
import { draftEndpointFingerprint } from '../chat-panel/composerDraftPolicy.js';
import {
  pinnedChatMessageFromRemote,
  pinnedChatMessageToRemote,
} from './pinnedMessagePolicy.js';
import { createBrowserCorrelationId } from '../../browserId.js';

const SYNC_PATH = '/api/chat/pins/sync';

function syncError(code, status = 0, details = {}) {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  Object.assign(error, details);
  return error;
}

function mutationId() {
  return createBrowserCorrelationId('pin');
}

export function pinnedMessageScope(connectionId, agentId, endpoint = '') {
  try {
    return createChatPinScopeToken({
      connectionId,
      endpointFingerprint: draftEndpointFingerprint(endpoint),
      agentId,
    });
  } catch {
    return null;
  }
}

function responseRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw syncError('chat_pin_sync_response_invalid');
  }
  let scopeToken;
  try { scopeToken = validateChatPinScopeToken(value.scope_token); }
  catch { throw syncError('chat_pin_sync_response_invalid'); }
  if (!Number.isSafeInteger(value.revision) || value.revision < 0
      || typeof value.deleted !== 'boolean'
      || typeof value.conflict !== 'boolean'
      || !(value.updated_at === null || typeof value.updated_at === 'string')) {
    throw syncError('chat_pin_sync_response_invalid');
  }
  const pin = value.pin === null ? null : pinnedChatMessageFromRemote(value.pin);
  if ((value.pin !== null && !pin) || (value.deleted && pin)) {
    throw syncError('chat_pin_sync_response_invalid');
  }
  return {
    scopeToken,
    revision: value.revision,
    updatedAt: value.updated_at,
    deleted: value.deleted,
    pin,
    conflict: value.conflict,
  };
}

export function createPinnedMessageRemoteStorage(environment = globalThis) {
  const revisions = new Map();
  const activeRequests = new Set();
  let closed = false;

  async function request(scopes) {
    if (closed) throw syncError('chat_pin_sync_closed');
    if (typeof environment.fetch !== 'function') throw syncError('chat_pin_sync_unavailable');
    const controller = new AbortController();
    activeRequests.add(controller);
    let response;
    try {
      response = await environment.fetch(SYNC_PATH, {
        method: 'POST',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ schema_version: CHAT_PIN_SCHEMA_VERSION, scopes }),
        signal: controller.signal,
      });
    } catch {
      throw syncError('chat_pin_sync_unavailable');
    } finally {
      activeRequests.delete(controller);
    }
    let body;
    try { body = await response.json(); }
    catch { throw syncError('chat_pin_sync_response_invalid', Number(response?.status) || 0); }
    if (![200, 409].includes(Number(response?.status))
        || !body || body.schema_version !== CHAT_PIN_SCHEMA_VERSION
        || typeof body.ok !== 'boolean'
        || !Number.isSafeInteger(body.revision) || body.revision < 0
        || !Array.isArray(body.scopes)) {
      throw syncError('chat_pin_sync_failed', Number(response?.status) || 0);
    }
    const requested = new Set(scopes.map((scope) => scope.scope_token));
    const records = {};
    for (const value of body.scopes) {
      const record = responseRecord(value);
      if (!requested.has(record.scopeToken) || Object.hasOwn(records, record.scopeToken)) {
        throw syncError('chat_pin_sync_response_invalid', Number(response.status) || 0);
      }
      records[record.scopeToken] = record;
      revisions.set(record.scopeToken, record.revision);
    }
    if (Object.keys(records).length !== requested.size) {
      throw syncError('chat_pin_sync_response_invalid', Number(response.status) || 0);
    }
    return { ok: body.ok, revision: body.revision, records };
  }

  async function pull(scopeTokens = []) {
    const unique = [...new Set(scopeTokens.map(validateChatPinScopeToken))];
    if (!unique.length) return { ok: true, revision: 0, records: {} };
    const mergedRecords = {};
    let maxRevision = 0;
    let allOk = true;
    for (let offset = 0; offset < unique.length; offset += 128) {
      const batch = unique.slice(offset, offset + 128);
      try {
        const res = await request(batch.map((scopeToken) => ({
          scope_token: scopeToken,
          known_revision: revisions.get(scopeToken) || 0,
        })));
        allOk = allOk && Boolean(res.ok);
        if (res.revision > maxRevision) maxRevision = res.revision;
        Object.assign(mergedRecords, res.records);
      } catch (error) {
        if (Object.keys(mergedRecords).length > 0) {
          error.partialResult = {
            ok: false,
            revision: maxRevision,
            records: mergedRecords,
            failedScopes: unique.slice(offset),
          };
        }
        throw error;
      }
    }
    return { ok: allOk, revision: maxRevision, records: mergedRecords };
  }

  async function write(scopeToken, message, {
    adoptIfEmpty = false,
    retryConflict = !adoptIfEmpty,
  } = {}) {
    const canonicalScope = validateChatPinScopeToken(scopeToken);
    const pin = message === null ? null : pinnedChatMessageToRemote(message);
    if (message !== null && !pin) throw syncError('chat_pin_invalid');
    const clientMutationId = mutationId();
    const submit = () => request([{
      scope_token: canonicalScope,
      known_revision: revisions.get(canonicalScope) || 0,
      mutation: {
        base_revision: revisions.get(canonicalScope) || 0,
        client_mutation_id: clientMutationId,
        pin,
        ...(adoptIfEmpty ? { adopt_if_empty: true } : {}),
      },
    }]);
    let result = await submit();
    const record = result.records[canonicalScope];
    if (!result.ok && record?.conflict && retryConflict) result = await submit();
    return result;
  }

  function close() {
    closed = true;
    for (const controller of activeRequests) controller.abort();
    activeRequests.clear();
    revisions.clear();
  }

  return { pull, write, close };
}
