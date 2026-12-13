// Legacy transcript reads support a recent limit and forward polling.
export function legacyPreviewPath(agentId, {
  limit,
  offset,
  messageCursor,
} = {}) {
  const id = encodeURIComponent(agentId);
  if (offset === undefined) return `/api/transcript/${id}?limit=${limit}`;
  const cursor = messageCursor === undefined ? '' : `&message_cursor=${messageCursor}`;
  return `/api/transcript/${id}/poll?offset=${offset}${cursor}`;
}
