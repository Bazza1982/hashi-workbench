// API snapshots contain JSON values. Preserve identity when their content did
// not change, so polling metadata does not invalidate message-derived caches.
export function sameJsonValue(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object'
      || Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length
    && keys.every(key => Object.hasOwn(right, key) && sameJsonValue(left[key], right[key]));
}

export function retainEqualJson(previous, incoming) {
  return sameJsonValue(previous, incoming) ? previous : incoming;
}

export function retainEqualEntries(previous, incoming) {
  const keys = Object.keys(incoming);
  return previous && keys.length === Object.keys(previous).length
    && keys.every(key => incoming[key] === previous[key]) ? previous : incoming;
}
