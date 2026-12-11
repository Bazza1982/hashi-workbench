import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { BROWSER_BRANDING, browserBrandingForTheme, syncBrowserBranding } from './browserBranding.js';
import { WORKBENCH_THEME_CATALOG, WORKBENCH_THEME_IDS } from '../../themeCatalog.js';
const root = new URL('../../../', import.meta.url);
const text = (p) => readFile(new URL(p, root), 'utf8');

function relativeLuminance(hex) {
  const channels = hex.slice(1).match(/../g).map((channel) => {
    const srgb = Number.parseInt(channel, 16) / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(first, second) {
  const luminances = [relativeLuminance(first), relativeLuminance(second)];
  return (Math.max(...luminances) + 0.05) / (Math.min(...luminances) + 0.05);
}

function fakeDocument() {
  const elements = new Map();
  let writes = 0;
  return {
    elements, writes: () => writes,
    head: { appendChild: (element) => elements.set(element.id, element) },
    getElementById: (id) => elements.get(id) || null,
    createElement: (tag) => ({ tag, attributes: {},
      getAttribute(name) { return this.attributes[name] ?? null; },
      setAttribute(name, value) { this.attributes[name] = value; writes += 1; },
    }),
  };
}

test('browser icon choices follow the explicit Workbench themes', () => {
  assert.deepEqual(Object.keys(BROWSER_BRANDING), WORKBENCH_THEME_IDS);
  for (const theme of WORKBENCH_THEME_IDS) {
    const assets = browserBrandingForTheme(theme);
    assert.equal(assets.theme, theme);
    assert.equal(assets.svg, `/icons/v2/favicon-${theme}.svg`);
    assert.equal(assets.png, `/icons/v2/favicon-${theme}-32.png`);
    assert.equal(assets.color, BROWSER_BRANDING[theme].chrome);
  }
  assert.equal(browserBrandingForTheme(' CLI ').theme, 'cli');
  assert.equal(browserBrandingForTheme('unexpected').theme, 'dark');
  assert.equal(browserBrandingForTheme(null).theme, 'dark');
});

test('asset paths respect the configured Vite base without using the current chat URL', () => {
  assert.equal(browserBrandingForTheme('bright', '/workbench/').svg, '/workbench/icons/v2/favicon-bright.svg');
  assert.equal(browserBrandingForTheme('dark', '/workbench').png, '/workbench/icons/v2/favicon-dark-32.png');
});

test('repeated theme application updates existing metadata without duplicates', () => {
  const doc = fakeDocument();
  assert.equal(syncBrowserBranding('dark', doc), true);
  const initial = [...doc.elements.values()];
  const writes = doc.writes();
  syncBrowserBranding('dark', doc);
  assert.equal(doc.writes(), writes);
  syncBrowserBranding('cli', doc);
  assert.equal(doc.elements.size, 3);
  assert.deepEqual([...doc.elements.values()], initial);
  assert.equal(doc.getElementById('workbench-favicon').getAttribute('href'), '/icons/v2/favicon-cli.svg');
  assert.equal(doc.getElementById('workbench-favicon-png').getAttribute('href'), '/icons/v2/favicon-cli-32.png');
  assert.equal(doc.getElementById('workbench-theme-color').getAttribute('content'), '#061923');
});

test('theme switching never changes installed icon, manifest, or other document links', () => {
  const doc = fakeDocument();
  for (const id of ['workbench-touch-icon', 'workbench-manifest', 'unrelated-link']) {
    const element = doc.createElement('link'); element.id = id;
    element.setAttribute('href', `${id}-fixed`); doc.head.appendChild(element);
  }
  for (const theme of WORKBENCH_THEME_IDS) syncBrowserBranding(theme, doc);
  for (const id of ['workbench-touch-icon', 'workbench-manifest', 'unrelated-link']) {
    assert.equal(doc.getElementById(id).getAttribute('href'), `${id}-fixed`);
  }
});

test('non-browser execution is a harmless no-op', () => {
  assert.equal(syncBrowserBranding('dark', null), false);
  assert.equal(syncBrowserBranding('dark', {}), false);
});

test('catalog-owned icon palette matches theme chrome and core surfaces', async () => {
  const css = [
    await text('src/design-system/tokens.generated.css'),
    await text('src/design-system/theme-tokens.css'),
  ].join('\n');
  for (const { id: theme, branding: palette } of WORKBENCH_THEME_CATALOG) {
    assert.equal(BROWSER_BRANDING[theme], palette);
    const block = css.split(`.app.theme-${theme} {`)[1].split('}')[0];
    assert.ok(block.includes(`--ui-surface-header: ${palette.chrome};`));
    assert.ok(block.includes(`${theme === 'bright' ? '--ui-surface-card' : '--ui-surface-app'}: ${palette.background};`));
  }
  assert.deepEqual(
    Object.fromEntries(['telegram', 'whatsapp', 'teams', 'wechat', 'jp-green'].map((theme) => [
      theme,
      BROWSER_BRANDING[theme],
    ])),
    {
      whatsapp: { background: '#F0F2F5', foreground: '#008069', chrome: '#F0F2F5' },
      wechat: { background: '#EDEDED', foreground: '#059A4C', chrome: '#F7F7F7' },
      telegram: { background: '#F4F7FA', foreground: '#3390EC', chrome: '#FFFFFF' },
      teams: { background: '#F5F5F7', foreground: '#5B5FC7', chrome: '#F0F0FA' },
      'jp-green': { background: '#F5F7F6', foreground: '#047A3D', chrome: '#FFFFFF' },
    },
  );
  for (const theme of ['telegram', 'whatsapp', 'teams', 'wechat', 'jp-green']) {
    const { foreground, background } = BROWSER_BRANDING[theme];
    const ratio = contrastRatio(foreground, background);
    assert.ok(ratio >= 3, `${theme} H artwork contrast ${ratio.toFixed(2)} is below 3:1`);
  }
});

test('manifest has one stable identity and declared Master icons', async () => {
  const manifest = JSON.parse(await readFile(new URL('public/manifest.webmanifest', root), 'utf8'));
  assert.equal(manifest.name, 'HASHI Workbench');
  assert.equal(manifest.short_name, 'HASHI');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.icons.length, 3);
  assert.equal(manifest.icons.filter((icon) => icon.purpose === 'maskable').length, 1);
});
