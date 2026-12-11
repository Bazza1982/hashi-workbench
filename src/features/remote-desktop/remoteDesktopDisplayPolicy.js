const validId = value => typeof value === 'string' && value.length > 0;
const displayIds = new Intl.Collator('en', { numeric:true, sensitivity:'variant' });
export function stableDisplayOrder(displays) {
  return displays.filter(row => row && validId(row.id)).sort((a,b) => displayIds.compare(a.id,b.id));
}

export function normalizeDisplaySelection(displays = [], preferred = []) {
  const available = displays.map(display => display?.id).filter(validId);
  const wanted = new Set(Array.isArray(preferred) ? preferred.filter(validId) : []);
  const selected = available.filter(displayId => wanted.has(displayId));
  return selected.length ? selected : available;
}

export function viewOptionsForDisplayIds(displayIds) {
  const ids = [...new Set((displayIds || []).filter(validId))];
  if (!ids.length) throw new Error('desktop_invalid_display');
  return ids.length === 1 ? { display_id:ids[0] } : { display_ids:ids };
}

export function frameDisplayIds(meta, displays = [], fallback = []) {
  const announced = Array.isArray(meta?.display_ids) ? meta.display_ids
    : meta?.display_id ? [meta.display_id] : fallback;
  return normalizeDisplaySelection(displays, announced);
}

export function readDisplaySelection(storage, key, displays) {
  const primary = displays.find(row => row.primary) || displays[0];
  const fallback = primary ? [primary.id] : [];
  try {
    const parsed = JSON.parse(storage?.getItem(key) || 'null');
    if (!Array.isArray(parsed)) return fallback;
    const selected = displays.filter(row => parsed.includes(row.id)).map(row => row.id);
    return selected.length ? selected : fallback;
  } catch {
    return fallback;
  }
}

export function writeDisplaySelection(storage, key, displayIds) {
  try { storage?.setItem(key, JSON.stringify(displayIds)); } catch {}
}

export function desktopDisplayPreferenceKey(connectionId, connectionScope, binding = {}) {
  return 'hashi-workbench.desktop-displays:v2:' + JSON.stringify([
    connectionId || '', connectionScope || '', binding.instance_id || '',
    binding.physical_host_id || binding.device_id || '',
    binding.interactive_session_id || binding.user_session_id || '',
  ]);
}

const validAlias = value => typeof value === 'string' && value.trim().length <= 40
  && !/[\u0000-\u001f\u007f]/u.test(value);

function storedDisplayAliases(storage, key) {
  try {
    const parsed = JSON.parse(storage?.getItem(key + ':aliases') || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).slice(0, 64)
      .filter(([id, label]) => validId(id) && validAlias(label) && label.trim())
      .map(([id, label]) => [id, label.trim()]));
  } catch { return {}; }
}

export function readDisplayAliases(storage, key, displays) {
  const known = new Set(displays.map(row => row.id));
  return Object.fromEntries(Object.entries(storedDisplayAliases(storage, key)).filter(([id]) => known.has(id)));
}

export function writeDisplayAlias(storage, key, displayId, label, displays) {
  if (!displays.some(row => row.id === displayId) || !validAlias(label)) throw new Error('desktop_invalid_display_name');
  const aliases = storedDisplayAliases(storage, key);
  if (label.trim()) aliases[displayId] = label.trim();
  else delete aliases[displayId];
  if (!storage) throw new Error('desktop_preference_unavailable');
  storage.setItem(key + ':aliases', JSON.stringify(aliases));
}

function absolutePoint(point, meta) {
  const rect = meta?.rect;
  if (!point || !rect || !(rect.width > 0 && rect.height > 0)) return null;
  return {
    x:rect.x + Math.round(point.x * Math.max(0, rect.width - 1)),
    y:rect.y + Math.round(point.y * Math.max(0, rect.height - 1)),
  };
}

export function pointInSelectedDisplays(point, meta) {
  const regions = meta?.display_regions;
  if (!Array.isArray(regions) || !regions.length) return point;
  const absolute = absolutePoint(point, meta);
  if (!absolute) return null;
  return regions.some(region => absolute.x >= region.x && absolute.x < region.x + region.width
    && absolute.y >= region.y && absolute.y < region.y + region.height) ? point : null;
}

export function cursorInSelectedDisplays(cursor, meta) {
  const regions = meta?.display_regions;
  if (!cursor?.visible || !Array.isArray(regions) || !regions.length) return Boolean(cursor?.visible);
  return regions.some(region => cursor.x >= region.x && cursor.x < region.x + region.width
    && cursor.y >= region.y && cursor.y < region.y + region.height);
}
