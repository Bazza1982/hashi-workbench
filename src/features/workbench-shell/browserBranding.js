import { normalizeWorkbenchTheme } from '../../themePreference.js';
import { WORKBENCH_THEME_CATALOG } from '../../themeCatalog.js';

// Theme artwork metadata is catalog-owned so selectors, assets and chrome cannot drift.
export const BROWSER_BRANDING = Object.freeze(Object.fromEntries(
  WORKBENCH_THEME_CATALOG.map(({ id, branding }) => [id, branding]),
));

export function browserBrandingForTheme(value, baseUrl = '/') {
  const theme = normalizeWorkbenchTheme(value);
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return {
    theme,
    svg: `${base}icons/v2/favicon-${theme}.svg`,
    png: `${base}icons/v2/favicon-${theme}-32.png`,
    color: BROWSER_BRANDING[theme].chrome,
  };
}

/** Update only tab/chrome metadata. Installed app identity deliberately stays fixed. */
export function syncBrowserBranding(value, doc = globalThis.document, baseUrl = '/') {
  if (!doc?.head) return false;
  const assets = browserBrandingForTheme(value, baseUrl);
  const entries = [
    ['workbench-favicon-png', 'link', { rel: 'icon', type: 'image/png', sizes: '32x32', href: assets.png }],
    ['workbench-favicon', 'link', { rel: 'icon', type: 'image/svg+xml', sizes: 'any', href: assets.svg }],
    ['workbench-theme-color', 'meta', { name: 'theme-color', content: assets.color }],
  ];
  for (const [id, tag, attributes] of entries) {
    const existing = doc.getElementById(id);
    const element = existing || doc.createElement(tag);
    if (!existing) element.id = id;
    for (const [name, content] of Object.entries(attributes)) {
      if (element.getAttribute(name) !== content) element.setAttribute(name, content);
    }
    if (!existing) doc.head.appendChild(element);
  }
  return true;
}
