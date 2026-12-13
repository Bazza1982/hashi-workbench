import { conversationSummary } from '../src/features/chat-mode/conversationPolicy.js';
import { normalizeMessages } from '../src/features/chat-panel/messagePolicy.js';
import { agentHistoryAnchor } from '../src/features/workbench-runtime/agentHistoryPolicy.js';

export const COLD_PAGE_SIZE = 60;
export const COLD_MAX_PAGES = 5;

function dialogueOnPage(messages) {
  const summary = conversationSummary(normalizeMessages(messages));
  return Boolean(summary.message && !summary.receiptOnly);
}

// Use local page offsets only for a local file. Online readers use HASHI's
// owner-scoped history anchor and its opaque cursors, leaving polling cursors
// on the live snapshot. Only an exhausted source can prove a receipt-only row.
export async function readColdPreviewPayload({
  readPage, readHistory, pageSize = COLD_PAGE_SIZE, maxPages = COLD_MAX_PAGES,
}) {
  let newest = await readPage(0, pageSize);
  if (!Array.isArray(newest?.messages)) return newest;
  const result = (complete, earlier = []) => ({
    ...newest, messages: earlier.concat(newest.messages), preview_history_complete: complete,
  });
  if (newest.history_complete === true) return result(true);
  if (dialogueOnPage(newest.messages)) return result(false);

  if (!readHistory) {
    if (newest.history_complete !== false && newest.messages.length < pageSize) return result(true);
    let prior = [];
    for (let page = 1; page < maxPages; page += 1) {
      const earlier = await readPage(page * pageSize, pageSize);
      if (!Array.isArray(earlier?.messages)) break;
      prior = earlier.messages.concat(prior);
      const complete = earlier.history_complete ?? (earlier.messages.length < pageSize);
      if (complete || dialogueOnPage(earlier.messages)) return result(complete, prior);
    }
    return result(false, prior);
  }

  const sessionId = newest.session_id;
  const generation = newest.context_generation;
  const anchor = agentHistoryAnchor(normalizeMessages(newest.messages), sessionId);
  // Old Bridges may lack canonical history. Widen once using their supported
  // recent limit, without joining rows across two changing live snapshots.
  const widen = async () => {
    const wider = await readPage(0, 200);
    if (Array.isArray(wider?.messages)) newest = wider;
    return result(newest.history_complete === true);
  };
  if (!sessionId || !Number.isSafeInteger(generation)) return maxPages > 1 ? widen() : result(false);

  let request = anchor ? { beforeSessionId: anchor.sessionId, beforeOrdinal: anchor.ordinal } : {};
  const seen = new Set();
  for (let page = 1; page < maxPages; page += 1) {
    const earlier = await readHistory({ limit: pageSize, ...request });
    if (!earlier) return page + 1 < maxPages ? widen() : result(false);
    const messages = earlier.messages.filter(message => message.session_id === sessionId
      && message.context_generation === generation);
    if (dialogueOnPage(messages)) return result(false, messages);
    // Canonical exhaustion cannot vouch for the legacy transcript behind a
    // partial snapshot. Ask the live projection whether its full tail fits.
    if (earlier.history_complete) return page + 1 < maxPages ? widen() : result(false);
    if (!earlier.next_cursor || seen.has(earlier.next_cursor)) break;
    seen.add(earlier.next_cursor);
    request = { cursor: earlier.next_cursor };
  }
  return result(false);
}
