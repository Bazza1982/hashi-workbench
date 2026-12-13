import { commandConnectionKey } from './command_ui_proxy.js';
import { operationFailureDetails } from '../shared/operation_failure_contract.js';

const PREFIX = '__hashi_chat_projection_v1__:';
const jsonResponse = (payload, status = 200) => new Response(JSON.stringify(payload), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});
const fail = (code, status) => { throw Object.assign(new Error(code), { code, status }); };

function messageRef(value) {
  return String(value?.message_ref || value?.messageRef || value?.message_id || value?.id || '').trim();
}

function boundCommandUI(value, binding) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return { ...value, connection_key: binding };
}

function projectionCommandUIs(value) {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).map(([ref, command_ui]) => ({ message_ref: ref, command_ui }));
}

/** Projection v2 keeps menu presentation authoritative while Workbench owns the
 * current connection ticket. The ticket is rebound on every read/reconnect. */
export function bindProjectedCommandUIs(projection, binding) {
  if (!projection || !Array.isArray(projection.messages)) return projection;
  const byMessage = new Map();
  const commandUis = projectionCommandUIs(projection.command_uis).flatMap((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const ref = String(entry.message_ref || entry.messageRef || '').trim();
    const raw = entry.command_ui || entry.commandUI || entry;
    const command_ui = boundCommandUI(raw, binding);
    if (!ref || !command_ui) return [];
    byMessage.set(ref, command_ui);
    return [{ ...entry, message_ref: ref, command_ui }];
  });
  const messages = projection.messages.map((message) => {
    const raw = message?.command_ui || message?.commandUI || byMessage.get(messageRef(message));
    const command_ui = boundCommandUI(raw, binding);
    return command_ui ? { ...message, command_ui } : message;
  });
  return {
    ...projection,
    messages,
    ...(projection.command_uis !== undefined ? { command_uis: commandUis } : {}),
  };
}

/** Read the current Agent's projection through the existing authenticated Worker lane. */
export function createChatProjectionReader({ registry, gateway, readJson, fetchImpl }) {
  const decode = readJson || ((response) => response.json());
  // Negative capability observations expire and are scoped to the exact Worker.
  const unsupported = new Map();
  return async ({ agent, limit = 50, offset, before = 0, messageCursor, sessionId, signal }) => {
    if ((offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0))
        || (messageCursor !== undefined
          && (!Number.isSafeInteger(messageCursor) || messageCursor < 0))
        || !Number.isSafeInteger(before) || before < 0
        || !Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
      fail('chat_projection_cursor_invalid', 400);
    }
    const connection = registry.active();
    if (!connection?.enabled) fail('chat_projection_connection_unavailable', 503);
    const binding = commandConnectionKey(connection, gateway.fromInstance);
    const key = JSON.stringify([binding, agent.id, agent.generation_id || '']);
    const checkBinding = () => {
      const current = registry.active();
      if (!current?.enabled || commandConnectionKey(current, gateway.fromInstance) !== binding) {
        fail('chat_projection_connection_changed', 409);
      }
    };
    const operation = offset === undefined
      ? { version: 2, capabilities: { command_ui: true }, op: 'recent', limit,
          ...(before > 0 ? { before } : {}) }
      : { version: 2, capabilities: { command_ui: true }, op: 'poll', offset,
          ...(messageCursor === undefined ? {} : { message_cursor: messageCursor }) };
    // Shared PAO projection remains readable while Agent command routes are
    // fenced. Unsupported old releases may use the existing Worker contract.
    const directQuery = new URLSearchParams({ limit: String(limit) });
    if (sessionId) directQuery.set('session_id', String(sessionId));
    if (offset !== undefined) directQuery.set('offset', String(offset));
    if (messageCursor !== undefined) directQuery.set('message_cursor', String(messageCursor));
    if (before > 0) directQuery.set('before', String(before));
    const direct = await gateway.request(`/api/chat-projection/${encodeURIComponent(agent.id)}?${directQuery}`, signal ? { signal } : {}, connection.id, fetchImpl);
    checkBinding();
    if (direct.ok) {
      const payload = await decode(direct);
      if (payload?.ok === true && payload.chat_projection_version === 2 && Array.isArray(payload.projection?.messages)) {
        return jsonResponse(bindProjectedCommandUIs(payload.projection, binding));
      }
      return jsonResponse({ ok: false, error_code: 'chat_projection_response_invalid' }, 502);
    }
    if (direct.status !== 404 && direct.status !== 501) {
      const detail = await decode(direct).catch(() => null);
      return jsonResponse({ ok: false, error_code: 'chat_projection_unavailable', ...operationFailureDetails(detail) }, direct.status);
    }
    // An old Worker projection cannot select a Session without changing the
    // primary binding. Never perform that mutation as a browsing fallback.
    if (sessionId) return jsonResponse({ ok:false,error_code:'session_projection_unsupported' },501);
    if ((unsupported.get(key) || 0) <= Date.now()) {
      const response = await gateway.request('/api/admin/command', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, ...(signal ? { signal } : {}),
        body: JSON.stringify({ agent: agent.id, command: PREFIX + Buffer.from(JSON.stringify(operation)).toString('base64url') }),
      }, connection.id, fetchImpl);
      let currentResult = await decode(response);
      let currentResponse = response;
      checkBinding();
      if (currentResult?.error_code === 'chat_projection_request_invalid' || (currentResponse.status === 400 && currentResult?.chat_projection_version === 1)) {
        const v1Operation = offset === undefined
          ? { version: 1, op: 'recent', limit, ...(before > 0 ? { before } : {}) }
          : { version: 1, op: 'poll', offset,
            ...(messageCursor === undefined ? {} : { message_cursor: messageCursor }) };
        const v1Response = await gateway.request('/api/admin/command', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, ...(signal ? { signal } : {}),
          body: JSON.stringify({ agent: agent.id, command: PREFIX + Buffer.from(JSON.stringify(v1Operation)).toString('base64url') }),
        }, connection.id, fetchImpl);
        currentResponse = v1Response;
        currentResult = await decode(v1Response);
        checkBinding();
      }
      if ([1, 2].includes(currentResult?.chat_projection_version)) {
        if (currentResult.ok === true && currentResponse.ok && Array.isArray(currentResult.projection?.messages)) {
          unsupported.delete(key);
          const projection = currentResult.chat_projection_version === 2
            ? bindProjectedCommandUIs(currentResult.projection, binding)
            : currentResult.projection;
          return jsonResponse(projection);
        }
        const status = Number.isInteger(currentResult.http_status) && currentResult.http_status >= 400 && currentResult.http_status <= 599
          ? currentResult.http_status : currentResponse.ok ? 502 : currentResponse.status;
        return jsonResponse({ ok: false, error_code: currentResult.error_code || 'chat_projection_response_invalid', ...operationFailureDetails(currentResult) }, status);
      }
      // Authentication failures and server errors never turn into a legacy read.
      if (!response.ok && response.status !== 400) {
        return jsonResponse({ ok: false, error_code: 'chat_projection_unavailable', ...operationFailureDetails(currentResult) }, response.status);
      }
      for (const [saved, expires] of unsupported) if (expires <= Date.now()) unsupported.delete(saved);
      if (unsupported.size >= 256) unsupported.delete(unsupported.keys().next().value);
      unsupported.set(key, Date.now() + 30_000);
    }
    const suffix = offset === undefined ? `?limit=${limit}`
      : `/poll?offset=${offset}${messageCursor === undefined ? '' : `&message_cursor=${messageCursor}`}`;
    const response = await gateway.request(`/api/transcript/${encodeURIComponent(agent.id)}${suffix}`, signal ? { signal } : {}, connection.id, fetchImpl);
    const body = readJson ? JSON.stringify(await decode(response)) : await response.text();
    checkBinding();
    return new Response(body, { status: response.status, headers: {
      'content-type': response.headers.get('content-type') || 'application/json', 'cache-control': 'no-store',
    } });
  };
}
