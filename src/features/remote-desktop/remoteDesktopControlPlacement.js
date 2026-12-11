const PLACEMENT_PREFIX = 'hashi-workbench.desktop-controls:v1';
const DEFAULT_PLACEMENT = Object.freeze({ x: 1, y: 0.94 });

export function desktopControlPlacementKey(connectionId, connectionScope, binding = {}) {
  return PLACEMENT_PREFIX + ':' + JSON.stringify([
    connectionId || '', connectionScope || '', binding.instance_id || '',
    binding.physical_host_id || binding.device_id || '',
    binding.interactive_session_id || binding.user_session_id || '',
  ]);
}

export function defaultControlPlacement() {
  return { ...DEFAULT_PLACEMENT };
}

function validPoint(value) {
  return value && Number.isFinite(value.x) && Number.isFinite(value.y)
    && value.x >= 0 && value.x <= 1 && value.y >= 0 && value.y <= 1;
}

export function readControlPlacement(storage, key) {
  if (!storage || !key) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw);
    return validPoint(value) ? { x: value.x, y: value.y } : null;
  } catch {
    return null;
  }
}

const rounded = value => Math.round(Math.min(1, Math.max(0, value)) * 10000) / 10000;

export function writeControlPlacement(storage, key, point) {
  if (!storage || !key || !validPoint(point)) return false;
  try {
    storage.setItem(key, JSON.stringify({ x: rounded(point.x), y: rounded(point.y) }));
    return true;
  } catch {
    return false;
  }
}

export function clearControlPlacement(storage, key) {
  if (!storage || !key) return false;
  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/** Pixel top-left for a stored centre point, always kept inside the viewport. */
export function controlPosition(point, viewport, width, height, margin = 8) {
  const vw = Number(viewport?.width) || 0;
  const vh = Number(viewport?.height) || 0;
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  const maxLeft = Math.max(margin, vw - w - margin);
  const maxTop = Math.max(margin, vh - h - margin);
  const cx = Number.isFinite(point?.x) ? Math.min(1, Math.max(0, point.x)) : DEFAULT_PLACEMENT.x;
  const cy = Number.isFinite(point?.y) ? Math.min(1, Math.max(0, point.y)) : DEFAULT_PLACEMENT.y;
  return {
    left: Math.min(Math.max(cx * vw - w / 2, margin), maxLeft),
    top: Math.min(Math.max(cy * vh - h / 2, margin), maxTop),
  };
}

/** Centre point for a pixel top-left, used while dragging. */
export function controlPoint(left, top, width, height, viewport) {
  const vw = Number(viewport?.width) || 0;
  const vh = Number(viewport?.height) || 0;
  if (!(vw > 0) || !(vh > 0)) return { ...DEFAULT_PLACEMENT };
  return {
    x: rounded((left + width / 2) / vw),
    y: rounded((top + height / 2) / vh),
  };
}

/** Snap a free position to the nearest edge once it is close enough to dock. */
export function snapControlPosition(left, top, viewport, width, height, margin = 8, threshold = 24) {
  const vw = Number(viewport?.width) || 0;
  const vh = Number(viewport?.height) || 0;
  const maxLeft = Math.max(margin, vw - width - margin);
  const maxTop = Math.max(margin, vh - height - margin);
  let x = Math.min(Math.max(left, margin), maxLeft);
  let y = Math.min(Math.max(top, margin), maxTop);
  if (x <= margin + threshold) x = margin;
  else if (x >= maxLeft - threshold) x = maxLeft;
  if (y <= margin + threshold) y = margin;
  else if (y >= maxTop - threshold) y = maxTop;
  return { left: x, top: y };
}

/**
 * Offset for the panel relative to the pill. The pill never moves when the panel
 * opens; the panel grows down/right, flips up/left when needed, then clamps.
 */
export function controlPanelOffset(pill, panel, viewport, margin = 8, gap = 6) {
  const vw = Number(viewport?.width) || 0;
  const vh = Number(viewport?.height) || 0;
  const pw = Number(panel?.width) || 0;
  const ph = Number(panel?.height) || 0;
  const pillLeft = Number(pill?.left) || 0;
  const pillTop = Number(pill?.top) || 0;
  const pillWidth = Number(pill?.width) || 0;
  const pillHeight = Number(pill?.height) || 0;
  const maxLeft = Math.max(margin, vw - pw - margin);
  const maxTop = Math.max(margin, vh - ph - margin);
  const preferredLeft = pillLeft + pw > vw - margin ? pillWidth - pw : 0;
  const preferredTop = pillTop + pillHeight + gap + ph > vh - margin
    ? -gap - ph : pillHeight + gap;
  const absoluteLeft = Math.min(Math.max(pillLeft + preferredLeft, margin), maxLeft);
  const absoluteTop = Math.min(Math.max(pillTop + preferredTop, margin), maxTop);
  const verticalOverlap = absoluteTop < pillTop + pillHeight && absoluteTop + ph > pillTop;
  const horizontalOverlap = absoluteLeft < pillLeft + pillWidth && absoluteLeft + pw > pillLeft;
  if (verticalOverlap && horizontalOverlap) {
    // A tall panel squeezed into a short edge would sit on its own pill; use the free side instead.
    const beside = pillLeft + pillWidth + gap;
    if (beside + pw <= vw - margin) return { left: beside - pillLeft, top: absoluteTop - pillTop };
    const other = pillLeft - gap - pw;
    if (other >= margin) return { left: other - pillLeft, top: absoluteTop - pillTop };
  }
  return { left: absoluteLeft - pillLeft, top: absoluteTop - pillTop };
}
