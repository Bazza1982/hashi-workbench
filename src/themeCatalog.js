const theme = (id, labelKey, canvasColorMode, branding) => Object.freeze({
  id,
  labelKey,
  canvasColorMode,
  branding: Object.freeze(branding),
});

/**
 * The small, static owner for Workbench theme identity and presentation metadata.
 * Theme tokens remain CSS-owned; this catalog only prevents selector, Canvas and
 * browser-branding enumerations from drifting apart.
 */
export const WORKBENCH_THEME_CATALOG = Object.freeze([
  theme('dark', 'themeDark', 'dark', {
    background: '#0E141D', foreground: '#FF5968', chrome: '#111923',
  }),
  theme('bright', 'themeBright', 'light', {
    background: '#FFFFFF', foreground: '#C9363E', chrome: '#FBFCFE',
  }),
  theme('cli', 'themeCli', 'dark', {
    background: '#04131E', foreground: '#58F4D4', chrome: '#061923',
  }),
  theme('telegram', 'themeTgTelegraph', 'light', {
    background: '#F4F7FA', foreground: '#3390EC', chrome: '#FFFFFF',
  }),
  theme('whatsapp', 'themeWaGlobalGreen', 'light', {
    background: '#F0F2F5', foreground: '#008069', chrome: '#F0F2F5',
  }),
  theme('teams', 'themeTeamsBigCorp', 'light', {
    background: '#F5F5F7', foreground: '#5B5FC7', chrome: '#F0F0FA',
  }),
  theme('wechat', 'themeChineseHomegrownGreen', 'light', {
    background: '#EDEDED', foreground: '#059A4C', chrome: '#F7F7F7',
  }),
  theme('jp-green', 'themeJpEveryoneGreen', 'light', {
    background: '#F5F7F6', foreground: '#047A3D', chrome: '#FFFFFF',
  }),
  theme('apple2', 'themeApple2', 'dark', {
    background: '#001006', foreground: '#51FF88', chrome: '#001508',
  }),
  theme('nintendo', 'themeNintendo', 'light', {
    background: '#FFF1D1', foreground: '#9A201B', chrome: '#FFF8E8',
  }),
  theme('win32', 'themeWin32', 'light', {
    background: '#C0C0C0', foreground: '#000080', chrome: '#D4D4D4',
  }),
  theme('atm', 'themeAtm', 'dark', {
    background: '#031A32', foreground: '#A7CFF1', chrome: '#072541',
  }),
]);

export const WORKBENCH_THEME_IDS = Object.freeze(
  WORKBENCH_THEME_CATALOG.map(({ id }) => id),
);

const WORKBENCH_THEME_BY_ID = Object.freeze(Object.fromEntries(
  WORKBENCH_THEME_CATALOG.map((entry) => [entry.id, entry]),
));

export function workbenchThemeMetadata(value) {
  return WORKBENCH_THEME_BY_ID[String(value || '').trim().toLowerCase()]
    || WORKBENCH_THEME_BY_ID.dark;
}

export function canvasColorModeForTheme(value) {
  return workbenchThemeMetadata(value).canvasColorMode;
}
