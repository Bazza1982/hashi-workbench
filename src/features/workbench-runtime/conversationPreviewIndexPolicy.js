function cleanText(value, maximum = 280) {
  return String(value || '').trim().slice(0, maximum);
}

function safeTime(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 && number <= 8.64e15 ? number : null;
}

function safeGeneration(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

export function normalizeConversationPreviewPayload(payload) {
  if (!payload || payload.ok !== true || !payload.previews || typeof payload.previews !== 'object') return {};
  const previews = {};
  for (const [agentId, value] of Object.entries(payload.previews)) {
    const id = cleanText(agentId, 256);
    if (!id || !value || typeof value !== 'object') continue;
    const time = safeTime(value.time);
    previews[id] = {
      indexed: value.indexed === true,
      preview: cleanText(value.preview),
      receiptOnly: value.receipt_only === true,
      receiptSender: cleanText(value.receipt_sender, 128) || null,
      role: cleanText(value.role, 32) || null,
      timestamp: time === null ? '' : new Date(time).toISOString(),
      time,
      messageRef: cleanText(value.message_ref, 256) || null,
      sessionId: cleanText(value.session_id, 256) || null,
      contextGeneration: safeGeneration(value.context_generation),
      transcriptGeneration: cleanText(value.transcript_generation, 256) || null,
    };
  }
  return previews;
}

export function applyConversationPreviewIndex(stateMap = {}, previews = {}, agentIds = Object.keys(previews)) {
  let next = stateMap;
  for (const agentId of agentIds) {
    const previewSummary = previews[agentId];
    const current = stateMap[agentId] || { messages: [] };
    if (!previewSummary) {
      if (!current.previewSummary) continue;
      if (next === stateMap) next = { ...stateMap };
      const revised = { ...current };
      delete revised.previewSummary;
      next[agentId] = revised;
      continue;
    }
    if (JSON.stringify(current.previewSummary || null) === JSON.stringify(previewSummary)) continue;
    if (next === stateMap) next = { ...stateMap };
    next[agentId] = { ...current, previewSummary };
  }
  return next;
}
