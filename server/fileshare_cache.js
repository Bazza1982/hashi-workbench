import crypto from 'node:crypto';

// Only File Share bytes use this policy. Revalidation still goes through the
// existing access boundary and a live index/open check on every request.
export function fileShareValidator(record, stat, variant = 'content') {
  return '"' + crypto.createHash('sha256').update(JSON.stringify([
    record.file_id, record.content_revision??record.revision, stat.size, stat.mtimeMs, stat.ctimeMs,
    String(stat.ino), String(stat.dev), variant,
  ])).digest('hex') + '"';
}
export function fileShareCacheHeaders(res, etag, modified) {
  res.set({'Cache-Control':'private, no-cache, max-age=0, must-revalidate',
    ETag:etag, 'Last-Modified':modified.toUTCString()});
  res.removeHeader('Pragma');
  res.removeHeader('Expires');
}
export function fileShareNotModified(req, etag) {
  const tags = req.get('if-none-match');
  // If-None-Match takes precedence, even when none of its validators match.
  if (tags !== undefined) return tags.split(',').some(tag => {
    const value = tag.trim();
    return value === '*' || value.replace(/^W\//, '') === etag;
  });
  // HTTP dates cannot distinguish multiple edits/renames within one second.
  // Revalidate these mutable references with the representation ETag instead.
  return false;
}
