/** Export approval presentation tokens; no runtime repository coupling.
 * node scripts/export_approval_theme.mjs <HASHI checkout>/orchestrator/permissions/approval_theme_tokens.css
 */
import fs from 'node:fs';
import { WORKBENCH_THEME_IDS } from '../src/themeCatalog.js';
const root = new URL('../src/design-system/', import.meta.url);
const sources = ['tokens.generated.css', 'theme-tokens.css', 'patterns/simple-mode.css'].map(name => fs.readFileSync(new URL(name, root), 'utf8'));
const needed = new Set(['--simple-send-text', '--ui-surface-app', '--ui-surface-card', '--ui-surface-control', '--ui-text-primary',
  '--ui-text-secondary', '--ui-border-normal', '--ui-brand-primary', '--ui-on-brand', '--ui-radius-panel',
  '--ui-radius-control', '--ui-font-ui', '--ui-shadow-3', '--ui-focus-ring', '--ui-surface-warning',
  '--ui-status-warning', '--ui-space-2', '--ui-space-3', '--ui-space-4', '--ui-space-6']);
const blocks = sources.flatMap(source => [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) =>
  ({ selectors: selectors.replace(/\/\*[\s\S]*?\*\//g, '').trim(),
    declarations: [...body.matchAll(/(--(?:ui|simple)-[\w-]+|color-scheme)\s*:\s*([^;]+);/g)] })))
  .filter(({ selectors }) => selectors === ':root' || selectors.split(',').every(s =>
    [':root', '.simple-mode'].includes(s.trim()) || /^\.simple-theme-(bright|dark|cli)$/.test(s.trim()) || WORKBENCH_THEME_IDS.some(id => s.trim() === '.app.theme-' + id)));
let size;
do { size = needed.size;
  for (const { declarations } of blocks) for (const [, key, value] of declarations)
    if (needed.has(key)) for (const [, dependency] of value.matchAll(/var\((--(?:ui|simple)-[\w-]+)/g)) needed.add(dependency);
} while (needed.size !== size);
const css = '/* Generated approval snapshot from Workbench theme tokens; run scripts/export_approval_theme.mjs. */\n'
  + blocks.map(({ selectors, declarations }) => {
    const rows = declarations.filter(([, key]) => key === 'color-scheme' || needed.has(key));
    return rows.length ? selectors + ' {\n' + rows.map(([, key, value]) => '  ' + key + ': ' + value + ';').join('\n') + '\n}' : '';
  }).filter(Boolean).join('\n') + '\n';
if (!process.argv[2]) process.stdout.write(css);
else fs.writeFileSync(process.argv[2], css);
