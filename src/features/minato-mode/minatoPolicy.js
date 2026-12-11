
export function minatoStatusGroup(viewKind, status) {
  if (viewKind === 'agent_party') {
    return ['online', 'offline', 'inactive'].includes(status) ? status : 'offline';
  }
  if (viewKind === 'approval_queue') return 'waiting';
  if (viewKind === 'canvas_library' && status === 'recovered') return 'recovered';
  if (viewKind === 'shimanto_chapters') return 'current';
  if (viewKind === 'workflow_library') return 'linked';
  if (viewKind === 'workflow_runs') {
    return ['running', 'paused', 'completed', 'failed', 'aborted'].includes(status)
      ? status
      : 'waiting';
  }
  return '';
}

export function projectMinatoViews(manifest) {
  const views = Array.isArray(manifest?.views) ? manifest.views : [];
  const profile = manifest?.profile || {};
  const hidden = new Set(profile.hidden_views || []);
  const order = new Map((profile.view_order || []).map((kind, index) => [kind, index]));
  const emphasis = new Set(profile.emphasis || []);
  return views
    .filter((view) => !hidden.has(view.kind))
    .map((view) => ({ ...view, emphasized: emphasis.has(view.kind) }))
    .sort((left, right) => (
      (order.get(left.kind) ?? 1000) - (order.get(right.kind) ?? 1000)
      || left.priority - right.priority
      || left.id.localeCompare(right.id)
    ));
}

function firstSelectorIndex(selectors, module) {
  const byId = selectors.indexOf(module.id);
  if (byId >= 0) return byId;
  return selectors.indexOf(module.semantic_role);
}

function selectorMatches(selectors, module) {
  return selectors.has(module.id) || selectors.has(module.semantic_role);
}

export function projectMinatoModules(manifest) {
  const modules = Array.isArray(manifest?.modules) ? manifest.modules : [];
  const profile = manifest?.profile || {};
  const configuredOrder = profile.module_order?.length
    ? profile.module_order
    : profile.view_order || [];
  const order = [...configuredOrder];
  const hidden = new Set([
    ...(profile.hidden_views || []),
    ...(profile.hidden_modules || []),
  ]);
  const emphasis = new Set([
    ...(profile.emphasis || []),
    ...(profile.module_emphasis || []),
  ]);
  return modules
    .filter((module) => !selectorMatches(hidden, module))
    .map((module) => ({ ...module, emphasized: selectorMatches(emphasis, module) }))
    .sort((left, right) => {
      const leftOrder = firstSelectorIndex(order, left);
      const rightOrder = firstSelectorIndex(order, right);
      return (leftOrder < 0 ? 1000 : leftOrder) - (rightOrder < 0 ? 1000 : rightOrder)
        || left.priority - right.priority
        || left.id.localeCompare(right.id);
    });
}

export function resolveMinatoOperationEffect(payload) {
  const effect = payload?.result?.effect;
  const kind = String(payload?.result?.kind || '');
  const resourceId = String(payload?.result?.resource_id || '').trim();
  if (effect === 'refresh') return { kind: 'refresh', resourceId: '' };
  if (effect !== 'navigate' || !['open_canvas', 'open_chat', 'open_workbench'].includes(kind)) {
    return null;
  }
  if (kind !== 'open_workbench' && (!resourceId || resourceId.length > 160)) return null;
  return { kind, resourceId: resourceId.slice(0, 160) };
}
