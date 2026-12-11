/** Public, bounded projection for independent monitor previews. No input receipts. */
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const invalid = () => { throw new Error('desktop_invalid_preview'); };
export function monitorPreviewOptions(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !['display_ids', 'display_revision'].includes(key))) invalid();
  const ids = value.display_ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 4
    || ids.some(id => typeof id !== 'string' || !id.length || id.length > 128)
    || new Set(ids).size !== ids.length || !ID.test(value.display_revision || '')) invalid();
  return { display_ids: [...ids], display_revision: value.display_revision };
}
export function monitorPreviewResult(value, options) {
  const expected = monitorPreviewOptions(options);
  if (value?.display_revision !== expected.display_revision
    || !Number.isInteger(value?.ttl_ms) || value.ttl_ms < 1000 || value.ttl_ms > 4000
    || !Array.isArray(value?.previews) || value.previews.length > 4) invalid();
  const seen = new Set();
  const previews = value.previews.map(item => {
    if (!item || !expected.display_ids.includes(item.display_id) || seen.has(item.display_id)
      || !Number.isInteger(item.width) || item.width < 1 || item.width > 320
      || !Number.isInteger(item.height) || item.height < 1 || item.height > 180
      || typeof item.jpeg !== 'string' || item.jpeg.length > 54616
      || !/^[A-Za-z0-9+/]+={0,2}$/.test(item.jpeg) || item.jpeg.length % 4) invalid();
    let decoded;
    try { decoded = atob(item.jpeg); } catch { invalid(); }
    if (decoded.length > 40960 || !decoded.startsWith('\xff\xd8')) invalid();
    seen.add(item.display_id);
    return { display_id: item.display_id, width: item.width, height: item.height, jpeg: item.jpeg };
  });
  if (previews.length !== expected.display_ids.length) invalid();
  return { display_revision: expected.display_revision, ttl_ms: value.ttl_ms, previews };
}
