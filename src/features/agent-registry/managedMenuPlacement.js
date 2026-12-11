/**
 * Placement policy for the Agent Registry "Manage" dropdown.
 *
 * The drawer renders the registry inside a scrolling body
 * (`.control-panel-drawer-body`). Measuring only `window.innerHeight` makes the
 * drawer believe there is room below the trigger whenever the drawer is short,
 * so the menu opens downward into the clipped edge of the scroll container and
 * the last rows are unreachable. The only height that matters is the visible
 * band of the container that actually scrolls.
 *
 * Choosing a side is not enough on a short window: two agent cards, a search
 * toolbar and the full menu can leave less room on *both* sides of the trigger
 * than the menu needs. The menu is then capped to the larger side and scrolls
 * inside itself, so every action stays reachable without growing the drawer's
 * own scroll overflow.
 */

export const MANAGED_MENU_HEIGHT_WITH_GAP = 224;
/** Gap between the trigger card and the menu, in CSS pixels (see agent-registry.css). */
export const MANAGED_MENU_GAP = 2;

const SCROLLABLE_OVERFLOW = new Set(['auto', 'scroll', 'overlay']);

function finiteOrNull(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

/**
 * True when a computed style establishes a scroll container on the block axis.
 * Kept separate from DOM traversal so the policy stays testable in Node.
 */
export function isScrollContainerStyle(style) {
  if (!style) return false;
  const overflowY = String(style.overflowY || '').trim().toLowerCase();
  if (SCROLLABLE_OVERFLOW.has(overflowY)) return true;
  const overflow = String(style.overflow || '').trim().toLowerCase();
  return SCROLLABLE_OVERFLOW.has(overflow);
}

/**
 * Visible vertical band for a trigger inside an optional scroll container.
 * Missing/!finite inputs fall back to the viewport so callers without a
 * container behave exactly as before.
 */
export function visibleBand({ cardRect, scrollerRect, viewportHeight, viewportTop = 0 }) {
  const card = cardRect || {};
  const viewportBottom = finiteOrNull(viewportHeight);
  const viewportStart = finiteOrNull(viewportTop) ?? 0;
  const containerBottom = finiteOrNull(scrollerRect?.bottom);
  const containerTop = finiteOrNull(scrollerRect?.top);
  const bottom = Math.min(
    containerBottom ?? Number.POSITIVE_INFINITY,
    viewportBottom ?? Number.POSITIVE_INFINITY,
  );
  const top = Math.max(containerTop ?? Number.NEGATIVE_INFINITY, viewportStart);
  return {
    bottom: Number.isFinite(bottom) ? bottom : finiteOrNull(card.bottom) ?? 0,
    top: Number.isFinite(top) ? top : 0,
  };
}

/**
 * Full placement decision: which side to open on, and — when neither side can
 * hold the whole menu — the height cap that keeps every row inside the band.
 *
 * `maxHeight: null` means "no cap needed". A number means the menu must scroll
 * internally at that pixel height.
 */
export function resolveManagedMenuFit({
  cardRect,
  scrollerRect = null,
  viewportHeight,
  viewportTop = 0,
  menuHeight = MANAGED_MENU_HEIGHT_WITH_GAP,
} = {}) {
  const card = cardRect || {};
  const band = visibleBand({ cardRect: card, scrollerRect, viewportHeight, viewportTop });
  const spaceBelow = band.bottom - (finiteOrNull(card.bottom) ?? band.bottom);
  const spaceAbove = (finiteOrNull(card.top) ?? band.top) - band.top;
  const required = finiteOrNull(menuHeight) ?? MANAGED_MENU_HEIGHT_WITH_GAP;
  if (spaceBelow >= required) return { placement: 'below', maxHeight: null };
  if (spaceAbove >= required) return { placement: 'above', maxHeight: null };
  const placement = spaceBelow >= spaceAbove ? 'below' : 'above';
  const available = Math.max(spaceBelow, spaceAbove);
  // The menu is offset from the card by MANAGED_MENU_GAP, so the room it can
  // actually occupy is the side's space minus that gap.
  const maxHeight = Math.max(0, Math.floor(available - MANAGED_MENU_GAP));
  return { placement, maxHeight: maxHeight > 0 ? maxHeight : null };
}

/**
 * Which side the menu opens on. Kept for callers that only need the direction.
 */
export function resolveManagedMenuPlacement(options = {}) {
  return resolveManagedMenuFit(options).placement;
}

function browserComputedStyle(element) {
  if (typeof window === 'undefined' || !element) return null;
  const view = window.getComputedStyle ? window : null;
  return view ? view.getComputedStyle(element) : null;
}

/**
 * Nearest ancestor that actually scrolls the trigger. `null` means the page
 * itself scrolls, which keeps the viewport-only measurement valid.
 */
export function findScrollContainer(element, getStyle = browserComputedStyle) {
  if (!element || typeof getStyle !== 'function') return null;
  let node = element.parentElement || null;
  while (node) {
    if (isScrollContainerStyle(getStyle(node))) return node;
    node = node.parentElement || null;
  }
  return null;
}

/** Rect of the scroll container, or null when the page is the container. */
export function scrollContainerRect(element, getStyle = browserComputedStyle) {
  const container = findScrollContainer(element, getStyle);
  if (!container || typeof container.getBoundingClientRect !== 'function') return null;
  const rect = container.getBoundingClientRect();
  return rect ? { top: rect.top, bottom: rect.bottom } : null;
}
