const REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;

export function normalizeChatRequestId(value) {
  const candidate = String(value || '').trim();
  return REQUEST_ID.test(candidate) ? candidate : null;
}

export function requestIdFromChatDelivery(payload) {
  return requestIdsFromChatDelivery(payload)[0] || null;
}

export function requestIdsFromChatDelivery(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  const direct = normalizeChatRequestId(
    payload.request_id
    || payload.requestId
    || payload.result?.request_id
    || payload.result?.requestId,
  );
  return [...new Set([direct, ...(Array.isArray(payload.request_ids) ? payload.request_ids.map(normalizeChatRequestId) : []), ...(Array.isArray(payload.results) ? payload.results : [])
    .map(result => normalizeChatRequestId(result?.request_id || result?.result?.request_id))].filter(Boolean))];
}

export function activeChatRequestId(state) {
  if (!state?.isTyping) return null;
  return normalizeChatRequestId(state.activeRequestId);
}

export function chatRequestIsTerminal(payload, requestIdValue) {
  const requestId = normalizeChatRequestId(requestIdValue);
  if (!requestId || !payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  return normalizeChatRequestId(payload.request_id || payload.requestId) === requestId
    && payload.terminal === true;
}

export function chatCancelResponseDisposition(response, payload = {}) {
  if (response?.ok && payload?.ok !== false) return 'accepted';
  if (Number(response?.status) === 409 && payload?.error_code === 'final_result_committed') {
    return 'finalizing';
  }
  return 'failed';
}
