// The page half of the handoff probe: applies ?theme= exactly the way
// src/main.jsx does (before any UI mounts) and exposes the outcome so the
// browser test can assert on the real computed colours, not on a mock.
import { applyUrlThemeOverride } from '../../src/features/workbench-runtime/runtimePolicy.js';
import { readWorkbenchTheme } from '../../src/themePreference.js';
import { createHubPreferencesReporter } from '../../src/features/workbench-runtime/hubPreferences.js';

const override = applyUrlThemeOverride();
const applied = override || readWorkbenchTheme();
const app = document.getElementById('app');
for (const name of [...app.classList]) {
  if (name.startsWith('theme-')) app.classList.remove(name);
}
app.classList.add(`theme-${applied}`);

globalThis.__probe = {
  override,
  applied,
  search: location.search,
  stored: localStorage.getItem('workbench-theme'),
  reporter: createHubPreferencesReporter(),
};
