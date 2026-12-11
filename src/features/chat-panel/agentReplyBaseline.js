// A lost receipt is announced as "sent, result unconfirmed". A command is not
// quiet while it waits: its progress lands in the same transcript the banner
// sits above. So the banner describes one moment (the line left, its receipt did
// not come back) and it may only claim there is no answer while that is still
// true.
//
// The baseline is therefore the assistant lines that existed when the line left,
// kept in order, and a reply is one *appended* after them. Comparing only the
// newest key cannot tell those apart: a temporary line disappearing would look
// like progress, and progress that arrived before the timeout would be missed.
// When none of them survives (a conversation whose only assistant line was that
// temporary row), two kinds of evidence answer: a live row the send itself
// produced (the command proxy projects its progress and receipt as transient
// `channel: 'command'` rows) and a server sequence above the mark the transcript
// had reached at send time. A backfilled history page carries neither kind of
// evidence -- it is older than the send by definition, however late it appears on
// screen -- so it never retires the banner.
// A line present at send time may itself disappear (the command clears its own
// temporary row), so the survivors are matched in order and the newest one that
// is still there is the anchor the receipt has to come after.

export function assistantMessageKey(message, index) {
  return message.messageRef || message.optimisticId
    || `${message.timestamp || message.createdAt || ''}#${index}`;
}

// A live row is one this session's stream produced: the command proxy projects
// its progress and receipt as transient `channel: 'command'` rows carrying a
// delivery receipt id and no server sequence, and commentary/status rows are
// marked transient too. History pages are stamped `isHistorical` where they are
// read, so a backfill arriving later on screen can be told apart from something
// the send actually produced.
function isLiveRow(message) {
  return message?.isHistorical !== true
    && (message?.activityTransient === true || message?.channel === 'command'
      || Boolean(message?.deliveryReceiptId));
}

function assistantEntries(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const entries = [];
  list.forEach((message, index) => {
    if (message?.role !== 'assistant') return;
    entries.push({
      key: assistantMessageKey(message, index),
      sequence: message?.sourceSequence,
      historical: message?.isHistorical === true,
      live: isLiveRow(message),
    });
  });
  return entries;
}

export function assistantKeySequence(messages) {
  return assistantEntries(messages).map((entry) => entry.key);
}

// The highest server sequence the transcript had reached when the send left. A
// line already on screen cannot sit above it, so once nothing from the send time
// survives, this mark is the only ordering evidence left: a sequenced line above
// it arrived afterwards.
export function transcriptSequenceMark(messages) {
  const list = Array.isArray(messages) ? messages : [];
  let mark = null;
  for (const message of list) {
    const sequence = message?.sourceSequence;
    if (!Number.isSafeInteger(sequence) || sequence < 0) continue;
    if (mark === null || sequence > mark) mark = sequence;
  }
  return mark;
}

export function hasNewAssistantReply(baseline, messages, sendSequenceMark = null) {
  if (!Array.isArray(baseline)) return false;
  const entries = assistantEntries(messages);
  const current = entries.map((entry) => entry.key);
  const known = new Set(baseline);
  const mark = Number.isSafeInteger(sendSequenceMark) && sendSequenceMark >= 0
    ? sendSequenceMark
    : null;
  // Walk the baseline forward through the transcript and keep where its last
  // surviving line sits. Requiring the whole baseline to still be a prefix
  // breaks the moment the newest line at send time is itself a temporary row
  // the command removes: the older lines are still there and the real receipt is
  // appended after them, but the vanished key stops the prefix from matching, so
  // the banner would claim there is no answer forever. Matching the survivors in
  // order (rather than by position) also keeps a line vanishing in the middle
  // from shifting the rest into "appended" territory.
  let cursor = 0;
  let anchor = -1;
  for (const key of baseline) {
    const found = current.indexOf(key, cursor);
    // Removed since the send: drop it and keep using the lines that remain.
    if (found < 0) continue;
    anchor = found;
    cursor = found + 1;
  }
  if (anchor >= 0) return current.slice(anchor + 1).some((key) => !known.has(key));
  // Nothing was on screen at send time, so a live line showing up now is the
  // answer. A backfilled history page is not: it was on the server all along and
  // merely finished rendering.
  if (baseline.length === 0) return entries.some((entry) => !entry.historical && !known.has(entry.key));
  // Nothing from the send time survives. In a conversation with no earlier reply
  // the command's own temporary row can be the only line on screen, and it
  // clears itself before it answers, so neither the anchor nor the empty
  // baseline covers this. Two pieces of evidence tied to this send are left:
  //   - the live rows the command projects while it runs (progress, then the
  //     receipt itself). These carry no server sequence, which is exactly why a
  //     sequence-only rule misses the real receipt;
  //   - a server sequence above the mark the transcript had reached at send
  //     time. Only usable when the send had a mark at all: with no mark, a
  //     sequenced line cannot be told apart from an older history page that
  //     merely finished loading, and clearing on it would hide a lost receipt.
  return entries.some((entry) => {
    if (entry.historical || known.has(entry.key)) return false;
    if (entry.live) return true;
    return mark !== null && Number.isSafeInteger(entry.sequence) && entry.sequence > mark;
  });
}
