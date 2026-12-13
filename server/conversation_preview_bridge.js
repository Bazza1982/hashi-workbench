// The transcript path this server asks a legacy Bridge for.
//
// `before` only appears when a reader is paging backwards past a first page
// that held nothing but archive receipts, so an ordinary first page keeps the
// exact URL it always had.

export function legacyPreviewPath(agentId, {
  limit,
  offset,
  before = 0,
  messageCursor,
} = {}) {
  const id = encodeURIComponent(agentId);
  if (offset === undefined) {
    const skip = before > 0 ? `&before=${before}` : '';
    return `/api/transcript/${id}?limit=${limit}${skip}`;
  }
  const cursor = messageCursor === undefined ? '' : `&message_cursor=${messageCursor}`;
  return `/api/transcript/${id}/poll?offset=${offset}${cursor}`;
}
