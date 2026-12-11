/**
 * Desktop chat-mode panel layout policy.
 *
 * Chat Mode is a three-track grid: chat list, conversation, Agent overview.
 * People on desktop want to spend that space their own way, so both side panels
 * can be collapsed and resized. Everything here is pure policy: the component
 * layer only reads widths from it and writes user choices back through it, so
 * the constraints (minimums, maximums, "the conversation stays usable") are
 * testable without a browser.
 *
 * Defaults deliberately mirror the approved design tokens today:
 *   --ui-layout-width-activity         320px  (both side panels)
 *   --ui-layout-width-activity-minimum 304px  (right panel floor)
 *   --ui-space-2                         8px  (grid gap)
 * An untouched profile therefore renders exactly the layout it rendered before
 * this module existed; a stored preference is the only thing that changes it.
 */

export const CHAT_PANEL_LAYOUT_STORAGE_KEY = 'workbench-chat-panel-layout';

/** Matches --ui-layout-width-activity. */
export const CHAT_PANEL_DEFAULT_WIDTH = 320;
/** Narrow enough to be worth collapsing, wide enough for an avatar + preview. */
export const CHAT_PANEL_MIN_WIDTH = 240;
/** Past this the conversation column pays for the side panel. */
export const CHAT_PANEL_MAX_WIDTH = 420;
/** The conversation column never drops below this, whatever the user asks for. */
export const CHAT_CONVERSATION_MIN_WIDTH = 360;
/** Matches --ui-space-2: the grid keeps two gaps even when a track is 0. */
export const CHAT_PANEL_GAP = 8;
/**
 * Matches --ui-space-4: a collapsed panel does not vanish without trace — it
 * leaves a slim lane at its edge for the expand handle, so the way back never
 * overlaps the conversation column.
 */
export const CHAT_PANEL_RAIL_WIDTH = 16;

export const CHAT_PANEL_SIDES = Object.freeze(['left', 'right']);

export function emptyChatPanelLayout() {
  return {
    leftWidth: null,
    rightWidth: null,
    leftCollapsed: false,
    rightCollapsed: false,
  };
}

function normalizeStoredWidth(value) {
  if (value === null || value === undefined || value === '') return null;
  const width = Number(value);
  if (!Number.isFinite(width)) return null;
  const rounded = Math.round(width);
  if (rounded < CHAT_PANEL_MIN_WIDTH || rounded > CHAT_PANEL_MAX_WIDTH) return null;
  return rounded;
}

/** Decode a stored preference; anything unfamiliar falls back to the default. */
export function decodeChatPanelLayout(raw) {
  const layout = emptyChatPanelLayout();
  if (raw === null || raw === undefined || raw === '') return layout;
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return layout;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return layout;
  layout.leftWidth = normalizeStoredWidth(parsed.leftWidth);
  layout.rightWidth = normalizeStoredWidth(parsed.rightWidth);
  layout.leftCollapsed = parsed.leftCollapsed === true;
  layout.rightCollapsed = parsed.rightCollapsed === true;
  return layout;
}

export function readChatPanelLayout(storage = globalThis.localStorage) {
  try {
    return decodeChatPanelLayout(storage?.getItem?.(CHAT_PANEL_LAYOUT_STORAGE_KEY));
  } catch {
    return emptyChatPanelLayout();
  }
}

export function encodeChatPanelLayout(layout) {
  const normalized = decodeChatPanelLayout(layout);
  return JSON.stringify(normalized);
}

export function writeChatPanelLayout(layout, storage = globalThis.localStorage) {
  const normalized = decodeChatPanelLayout(layout);
  try {
    storage?.setItem?.(CHAT_PANEL_LAYOUT_STORAGE_KEY, encodeChatPanelLayout(normalized));
  } catch {
    // A blocked storage backend must not make Chat Mode unusable.
  }
  return normalized;
}

/** Space the two side panels may occupy before the conversation column suffers. */
export function chatPanelWidthBudget(available) {
  const total = Number(available);
  if (!Number.isFinite(total) || total <= 0) return 0;
  return Math.max(0, Math.floor(total) - CHAT_CONVERSATION_MIN_WIDTH - (CHAT_PANEL_GAP * 2));
}

/**
 * Shrink side panels until the conversation column fits, honouring the per
 * panel floor and taking space from the wider panel first so one drag cannot
 * quietly suffocate the conversation.
 */
function fitWithinBudget(left, right, leftFloor, rightFloor, budget) {
  let nextLeft = left;
  let nextRight = right;
  let overflow = nextLeft + nextRight - budget;
  if (overflow <= 0) return { left: nextLeft, right: nextRight };
  const rooms = [
    { side: 'left', room: Math.max(0, nextLeft - leftFloor) },
    { side: 'right', room: Math.max(0, nextRight - rightFloor) },
  ].sort((a, b) => b.room - a.room);
  for (const entry of rooms) {
    if (overflow <= 0) break;
    const take = Math.min(entry.room, overflow);
    if (take <= 0) continue;
    if (entry.side === 'left') nextLeft -= take;
    else nextRight -= take;
    overflow -= take;
  }
  return { left: nextLeft, right: nextRight };
}

/**
 * Resolve the layout that is actually painted for the current window width.
 * Collapsed panels leave only their rail lane; a stored width is a *wish*, and
 * the window still decides whether that wish is affordable.
 */
export function resolveChatPanelLayout(layout, available) {
  const state = layout || emptyChatPanelLayout();
  const leftCollapsed = state.leftCollapsed === true;
  const rightCollapsed = state.rightCollapsed === true;
  // A collapsed panel still paints its rail lane, and the conversation budget
  // has to pay for it: 0 here would promise 16px the layout never has.
  let left = leftCollapsed ? CHAT_PANEL_RAIL_WIDTH : (state.leftWidth ?? CHAT_PANEL_DEFAULT_WIDTH);
  let right = rightCollapsed ? CHAT_PANEL_RAIL_WIDTH : (state.rightWidth ?? CHAT_PANEL_DEFAULT_WIDTH);
  const total = Number(available);
  if (Number.isFinite(total) && total > 0) {
    const fitted = fitWithinBudget(
      left, right,
      leftCollapsed ? 0 : CHAT_PANEL_MIN_WIDTH,
      rightCollapsed ? 0 : CHAT_PANEL_MIN_WIDTH,
      chatPanelWidthBudget(total),
    );
    left = fitted.left;
    right = fitted.right;
  }
  const usable = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
  return {
    leftCollapsed,
    rightCollapsed,
    leftWidth: left,
    rightWidth: right,
    conversationWidth: usable > 0
      ? Math.max(0, usable - left - right - (CHAT_PANEL_GAP * 2))
      : 0,
  };
}

/**
 * Clamp a width a user is dragging. `otherWidth` is the opposite panel's
 * painted width, so dragging one panel can never starve the conversation.
 */
export function clampChatPanelWidth(value, { available, otherWidth = 0 } = {}) {
  const width = Number(value);
  const fallback = CHAT_PANEL_DEFAULT_WIDTH;
  const requested = Number.isFinite(width) ? Math.round(width) : fallback;
  const ceiling = Number.isFinite(Number(available)) && Number(available) > 0
    ? Math.min(CHAT_PANEL_MAX_WIDTH, chatPanelWidthBudget(available) - Math.max(0, otherWidth))
    : CHAT_PANEL_MAX_WIDTH;
  const upper = Math.max(CHAT_PANEL_MIN_WIDTH, ceiling);
  return Math.min(upper, Math.max(CHAT_PANEL_MIN_WIDTH, requested));
}

/** Grid track values handed to CSS; `null` means "keep the design default". */
export function chatPanelTrackStyles(layout, available) {
  const state = layout || emptyChatPanelLayout();
  const resolved = resolveChatPanelLayout(state, available);
  const styles = {};
  if (resolved.leftCollapsed) styles['--wb-chat-panel-left-track'] = `${CHAT_PANEL_RAIL_WIDTH}px`;
  else if (state.leftWidth !== null && state.leftWidth !== undefined) {
    styles['--wb-chat-panel-left-track'] = `${resolved.leftWidth}px`;
  }
  if (resolved.rightCollapsed) styles['--wb-chat-panel-right-track'] = `${CHAT_PANEL_RAIL_WIDTH}px`;
  else if (state.rightWidth !== null && state.rightWidth !== undefined) {
    styles['--wb-chat-panel-right-track'] = `${resolved.rightWidth}px`;
  }
  return styles;
}
