import { createCompactBrowserId } from '../../browserId.js';
import { parseQuotedReply } from '../../../shared/quoted_reply.js';

let clientId;
function newId() {
  return createCompactBrowserId();
}
export function commandUIBody(operation, { connectionId, language, sessionId, contextGeneration }) {
  clientId ||= newId();
  // `panelScope` is the panel's own declaration and travels as the backend's
  // `panel_scope`: a command typed in chat declares nothing, a command pressed
  // in a panel says which panel it came from.
  const { command: rawCommand = '', panelScope, ...data } = operation;
  const { quote, body: command } = parseQuotedReply(rawCommand);
  return { command, command_ui: {
    ...data, ...(quote ? { reply_reference: quote } : {}),
    ...(panelScope ? { panel_scope: panelScope } : {}),
    version: 1, client_id: clientId, request_id: newId(),
    ui_locale: language, connection_id: connectionId,
    ...(sessionId && Number.isSafeInteger(contextGeneration) && contextGeneration > 0
      ? { session_id: sessionId, context_generation: contextGeneration } : {}),
  } };
}
export async function requestCommandUI(agentId, operation, context, { fetchImpl = fetch, signal } = {}) {
  const response = await fetchImpl(`/api/agents/${encodeURIComponent(agentId)}/command`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hashi-Command-UI': '1' },
    body: JSON.stringify(commandUIBody(operation, context)), signal,
  });
  let payload;
  try { payload = await response.json(); }
  catch { throw Object.assign(new Error('command_menu_outcome_unknown'), { code: 'command_menu_outcome_unknown' }); }
  if (!payload || typeof payload !== 'object') throw new Error('command_menu_response_invalid');
  if (payload.command_ui_connection && Array.isArray(payload.messages)) {
    payload = { ...payload, messages: payload.messages.map((message) => ({
      ...message, ...(message.command_ui ? {
        command_ui: { ...message.command_ui, connection_key: payload.command_ui_connection },
      } : {}),
    })) };
  }
  return { payload, ok: response.ok && payload.ok !== false, status: response.status };
}
