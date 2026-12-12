// The page half of the handoff probe: applies ?theme= exactly the way
// src/main.jsx does (before any UI mounts) and exposes the outcome so the
// browser test can assert on the real computed colours, not on a mock.
import { applyUrlThemeOverride } from '../../src/features/workbench-runtime/runtimePolicy.js';
import { readWorkbenchTheme } from '../../src/themePreference.js';
import { createHubPreferencesReporter } from '../../src/features/workbench-runtime/hubPreferences.js';

const override = applyUrlThemeOverride();
// main.jsx ignores the return value and the controller reads the preference
// back; mirror that so a blocked storage write actually shows up here.
const applied = readWorkbenchTheme();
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
