/** Literal search rules shared by the HTTP boundary, snippets and the renderer.
 * No model calls, regular-expression syntax, HTML injection or locale guessing.
 */
export const SEARCH_QUERY_LIMIT = 256;
export const SEARCH_PAGE_SIZE = 40;

export function literalPattern(query, global = false) {
  if (typeof query !== 'string' || !query.trim() || query.length > SEARCH_QUERY_LIMIT) return null;
  const escaped = query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(escaped, global ? 'giu' : 'iu');
}

export function matchingRanges(text, query, maximum = 100) {
  const pattern = literalPattern(query, true);
  if (!pattern || typeof text !== 'string') return [];
  const ranges = [];
  for (const match of text.matchAll(pattern)) {
    ranges.push([match.index, match.index + match[0].length]);
    if (ranges.length >= maximum) break;
  }
  return ranges;
}

export function searchSnippet(text, query) {
  const value = String(text || '');
  const range = matchingRanges(value, query, 1)[0];
  let start = Math.max(0, (range?.[0] || 0) - 70);
  let end = Math.min(value.length, Math.max(start + 240, (range?.[1] || 0) + 90));
  // Do not split a surrogate pair at either excerpt boundary.
  if (start && /[\uDC00-\uDFFF]/u.test(value[start])) start -= 1;
  if (end < value.length && /[\uDC00-\uDFFF]/u.test(value[end])) end += 1;
  return `${start ? '…' : ''}${value.slice(start, end)}${end < value.length ? '…' : ''}`;
}

export function compareSearchResults(a, b) {
  const at = Date.parse(a.timestamp) || 0, bt = Date.parse(b.timestamp) || 0;
  return bt - at || String(a.result_id).localeCompare(String(b.result_id), 'en');
}

export function searchDateBounds(from = '', to = '') {
  const parseDay = (value, next = false) => {
    if (!value) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
    const [y, m, d] = value.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return NaN;
    // Calendar arithmetic, not a 24-hour addition, across DST boundaries.
    if (next) date.setDate(date.getDate() + 1);
    return date.getTime();
  };
  return { from_ms: parseDay(from), to_ms: parseDay(to, true) };
}
