const SUPPORTED_LAYOUTS = new Set(['simple', 'workspace', 'telegram', 'canvas', 'minato', 'remote-desktop', 'fileshare']);
const LEGACY_LAYOUT_ALIASES = new Map([['virtual-desktop', 'remote-desktop']]);
export const WORKBENCH_DEFAULT_LAYOUT = 'telegram';

/**
 * Keep stored layout preferences forwards-compatible with Workbench layouts.
 * The inherited Enterprise surface is intentionally unavailable in this UI;
 * older profiles that selected it return to Chat Mode instead of
 * rendering an empty or unsupported view.
 */
export function normalizeWorkbenchLayout(value) {
  const canonical = LEGACY_LAYOUT_ALIASES.get(value) || value;
  return SUPPORTED_LAYOUTS.has(canonical) ? canonical : WORKBENCH_DEFAULT_LAYOUT;
}

export function isSupportedWorkbenchLayout(value) {
  return SUPPORTED_LAYOUTS.has(value) || LEGACY_LAYOUT_ALIASES.has(value);
}
