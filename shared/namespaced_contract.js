const NAMESPACE = /^[A-Za-z][A-Za-z0-9]{0,63}$/u;

/**
 * Accept the current contract identifier or an earlier product namespace
 * carrying the same immutable contract tail. Callers still validate the full
 * payload and always write the canonical identifier.
 */
export function matchesNamespacedContract(value, canonical) {
  const candidate = String(value || '');
  const current = String(canonical || '');
  if (!candidate || !current) return false;
  if (candidate === current) return true;
  const boundary = current.search(/[_.:-]/u);
  if (boundary < 1) return false;
  const tail = current.slice(boundary);
  if (!candidate.endsWith(tail)) return false;
  const namespace = candidate.slice(0, -tail.length);
  return NAMESPACE.test(namespace);
}

export function canonicalizeNamespacedContract(value, canonical) {
  return matchesNamespacedContract(value, canonical) ? canonical : null;
}
