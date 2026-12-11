// Persist only an observation handle. Outcomes always come from HASHI.
const KEY = 'hashi.pendingLifecycle.v1';
// Prefer the window's session storage: browsers keep both names equal, but
// Node runtimes with Web Storage enabled (>=25) expose their own global
// sessionStorage that would otherwise shadow the rendered window (jsdom /
// Electron) and split reads from writes.
const store = () => globalThis.window?.sessionStorage ?? globalThis.sessionStorage;
const scoped = scope => ['connectionId', 'endpoint', 'namespace', 'instance']
  .every(key => typeof scope?.[key] === 'string' && scope[key].length > 0);
const same = (a, b) => ['connectionId', 'endpoint', 'namespace', 'instance'].every(key => a[key] === b[key]);
function rows() {
  try {
    const value = JSON.parse(store()?.getItem(KEY) || '[]');
    return Array.isArray(value) ? value.filter(row => scoped(row)
      && typeof row.operationId === 'string' && typeof row.sourceAgentId === 'string').slice(-16) : [];
  } catch { return []; }
}
export function hasRestartReference() { return rows().length > 0; }
export function readRestartReference(scope) {
  if (!scoped(scope)) return null;
  return rows().find(row => same(row, scope)) || null;
}
export function saveRestartReference(scope, operation, sourceAgentId) {
  if (!scoped(scope) || !operation?.operation_id || !sourceAgentId) return;
  const next = rows().filter(row => !same(row, scope));
  next.push({ ...scope, operationId: operation.operation_id, sourceAgentId,
    mode: operation.mode, action: operation.action, kind: operation.kind });
  try { store()?.setItem(KEY, JSON.stringify(next.slice(-16))); } catch { /* Optional recovery hint. */ }
}
export function clearRestartReference(scope, operationId) {
  if (!scoped(scope)) return;
  try { store()?.setItem(KEY, JSON.stringify(rows().filter(row =>
    !same(row, scope) || row.operationId !== operationId))); } catch { /* No outcome changes. */ }
}
