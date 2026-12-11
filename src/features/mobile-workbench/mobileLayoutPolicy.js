// Layout is a presentation choice, never a provider or API capability.
// Window width normally controls presentation. A phone-sized screen can also
// retain compact presentation in landscape; touch capability alone is not a
// device identity and must not turn a touch-enabled desktop into a phone.
export const COMPACT_MAX_WIDTH = 759;
export const REGULAR_MAX_WIDTH = 1099;
export const PHONE_LANDSCAPE_MAX_WIDTH = 959;
export const PHONE_LANDSCAPE_MAX_HEIGHT = 500;
export const MOBILE_MEDIA_QUERY = `(max-width: ${COMPACT_MAX_WIDTH}px)`;
export const SHORT_SURFACE_MEDIA_QUERY = `(max-width: ${PHONE_LANDSCAPE_MAX_WIDTH}px) and (max-height: ${PHONE_LANDSCAPE_MAX_HEIGHT}px)`;
export const ADAPTIVE_MEDIA_QUERY = `(max-width: ${REGULAR_MAX_WIDTH}px)`;
export const REGULAR_MEDIA_QUERY = `(min-width: ${COMPACT_MAX_WIDTH + 1}px) and (max-width: ${REGULAR_MAX_WIDTH}px)`;

export function workbenchLayoutMode(
  width, height = Number.POSITIVE_INFINITY,
  screenWidth = Number.POSITIVE_INFINITY, screenHeight = Number.POSITIVE_INFINITY,
) {
  const value = Number(width);
  const heightValue = Number(height);
  const screenValues = [Number(screenWidth), Number(screenHeight)];
  if (!Number.isFinite(value) || value < 0) return 'wide';
  const phoneScreen = screenValues.every(size => Number.isFinite(size) && size > 0)
    && Math.min(...screenValues) <= PHONE_LANDSCAPE_MAX_HEIGHT
    && Math.max(...screenValues) <= PHONE_LANDSCAPE_MAX_WIDTH;
  if (
    value <= COMPACT_MAX_WIDTH
    || (phoneScreen && value <= PHONE_LANDSCAPE_MAX_WIDTH
      && heightValue >= 0 && heightValue <= PHONE_LANDSCAPE_MAX_HEIGHT)
  ) {
    return 'compact';
  }
  if (value <= REGULAR_MAX_WIDTH) return 'regular';
  return 'wide';
}
export const MOBILE_TABS = Object.freeze(['chats', 'canvas', 'console', 'settings']);
const PAGES = [...MOBILE_TABS, 'workspace', 'remote-desktop', 'desktop', 'fileshare'];
const PANES = ['chat', 'details', 'controls'];

function canonicalTab(tab) {
  return tab === 'desktop' ? 'remote-desktop' : tab;
}

export function readMobileRoute(hash = '') {
  const fallback = { tab: 'chats', agentId: null, pane: 'chat' };
  const match = /^#wb\/([^/]+)(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(hash);
  if (!match || !PAGES.includes(match[1])) return fallback;
  const [, rawTab, encodedId, pane] = match;
  const tab = canonicalTab(rawTab);
  if (tab !== 'chats') return encodedId ? fallback : { ...fallback, tab };
  if (!encodedId) return fallback;
  try {
    const agentId = decodeURIComponent(encodedId);
    if (!agentId || /[\u0000-\u001f\u007f]/.test(agentId) || agentId.length > 256) return fallback;
    if (pane && !PANES.includes(pane)) return fallback;
    return { tab, agentId, pane: pane || 'chat' };
  } catch {
    return fallback;
  }
}

export function mobileRouteHash({ tab = 'chats', agentId = null, pane = 'chat' } = {}) {
  if (!PAGES.includes(tab)) return '#wb/chats';
  tab = canonicalTab(tab);
  if (tab !== 'chats' || !agentId) return `#wb/${tab}`;
  const suffix = PANES.includes(pane) && pane !== 'chat' ? `/${pane}` : '';
  return `#wb/chats/${encodeURIComponent(agentId)}${suffix}`;
}

export function mobileChatBackRoute(route = {}) {
  if (
    route.tab === 'chats'
    && route.agentId
    && (route.pane === 'details' || route.pane === 'controls')
  ) {
    return { tab: 'chats', agentId: route.agentId, pane: 'chat' };
  }
  return { tab: 'chats', agentId: null, pane: 'chat' };
}

export function mobileView(route, layout = 'telegram') {
  if (route.tab === 'chats' && !route.agentId && layout === 'simple') return 'simple';
  return { chats: 'telegram', canvas: 'canvas', console: 'minato', settings: 'settings', workspace: 'workspace', 'remote-desktop': 'remote-desktop', desktop: 'remote-desktop', fileshare:'fileshare' }[route.tab] || 'telegram';
}

/**
 * Reverse of `mobileView`: the mobile route tab that shows a layout, or null
 * when the adaptive shell has no tab for it. Minato lives under the console tab.
 * Without this the layout changed while the URL stayed on #wb/chats, so a phone
 * stayed on the conversation after tapping Canvas or Minato.
 */
const MOBILE_TAB_FOR_LAYOUT = {
  'remote-desktop': 'remote-desktop',
  fileshare: 'fileshare',
  canvas: 'canvas',
  minato: 'console',
  // The conversation layouts live under the chats tab. Without these, leaving
  // #wb/console with "Open full workbench" changed the layout but kept the
  // console tab, so the phone stayed on Minato.
  telegram: 'chats',
  workbench: 'chats',
};

export function layoutMobileTab(layout) {
  return MOBILE_TAB_FOR_LAYOUT[layout] || null;
}

export function mobileMessageTime(timestamp, language = 'en') {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(language, date.toDateString() === new Date().toDateString()
      ? { hour: '2-digit', minute: '2-digit' }
      : { month: 'short', day: 'numeric' }).format(date);
  } catch {
    return '';
  }
}

// Mobile Enter inserts a newline, including IME candidate confirmation. The
// existing Send button remains the only submission action in this layout.
export function isMobileComposerEnter(event) {
  return event.key === 'Enter' && event.target?.tagName === 'TEXTAREA'
    && Boolean(event.target.closest?.('.panel'))
    && !event.target.closest?.('.panel-header');
}
