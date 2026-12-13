import { isArchivedHchatReceipt } from '../src/features/chat-panel/messagePolicy.js';

export const COLD_PAGE_SIZE = 60;
export const COLD_MAX_PAGES = 5;

// Same rule the list and the bubble use: a raw transcript carries the receipt on
// presentation_channel, the app on channel. Both go through one predicate.
function carriesDialogue(messages) {
  return messages.some((message) => !isArchivedHchatReceipt(message));
}

// A cold read carries only the newest page of a conversation. When that page is
// nothing but archived HChat receipts, the preview would claim the whole
// conversation is a receipt, so walk back a bounded number of pages until a real
// exchange shows up. readPage(before) skips `before` messages from the end. The
// newest page keeps the poll position (offset, cursor); only the messages grow.
export async function readColdPreviewPayload({ readPage, pageSize = COLD_PAGE_SIZE, maxPages = COLD_MAX_PAGES }) {
  const newest = await readPage(0);
  const newestMessages = Array.isArray(newest?.messages) ? newest.messages : [];
  if (!newest || newestMessages.length === 0 || carriesDialogue(newestMessages)) return newest;
  const bound = Math.max(1, maxPages);
  let merged = newestMessages;
  for (let page = 1; page < bound; page += 1) {
    const earlier = await readPage(page * pageSize);
    const earlierMessages = Array.isArray(earlier?.messages) ? earlier.messages : [];
    if (earlierMessages.length === 0) break;
    merged = earlierMessages.concat(merged);
    if (carriesDialogue(earlierMessages)) break;
    if (earlierMessages.length < pageSize) break;
  }
  return { ...newest, messages: merged };
}
