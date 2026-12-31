import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WORKBENCH_THEME_IDS } from './themeCatalog.js';

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const tokenCss = fs.readFileSync(
  path.join(currentDirectory, 'design-system', 'tokens.generated.css'),
  'utf8',
);
const themeTokenCss = fs.readFileSync(
  path.join(currentDirectory, 'design-system', 'theme-tokens.css'),
  'utf8',
);

function cssDeclarationBlocks(source, selector) {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((match) => match[1].split(',').some((value) => value.trim() === selector))
    .map((match) => match[2]);
}

const rootColorBlock = [
  ...cssDeclarationBlocks(tokenCss, ':root'),
  ...cssDeclarationBlocks(themeTokenCss, ':root'),
].join('\n');

const themeTokenBlocks = Object.fromEntries(WORKBENCH_THEME_IDS.map((theme) => [
  theme,
  [
    ...cssDeclarationBlocks(tokenCss, `.app.theme-${theme}`),
    ...cssDeclarationBlocks(themeTokenCss, `.app.theme-${theme}`),
  ].join('\n'),
]));

function tokenDeclaration(block, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const values = [...(block || '').matchAll(new RegExp(`${escaped}:\\s*([^;]+)\\s*;`, 'ig'))];
  const value = values.at(-1)?.[1]?.trim();
  assert.ok(value, `missing ${name}`);
  return value;
}

function resolvedTokenValue(block, name, seen = new Set()) {
  assert.ok(!seen.has(name), `cyclic token alias for ${name}`);
  const nextSeen = new Set(seen).add(name);
  const value = tokenDeclaration(block, name);
  const alias = value.match(/^var\((--[a-z0-9-]+)\)$/i)?.[1];
  if (!alias) return value;
  const source = new RegExp(`${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:`, 'i').test(block)
    ? block
    : rootColorBlock;
  return resolvedTokenValue(source, alias, nextSeen);
}

function relativeLuminance(hex) {
  const value = hex.slice(1);
  const expanded = value.length === 3
    ? value.split('').map((channel) => `${channel}${channel}`).join('')
    : value.slice(0, 6);
  const [red, green, blue] = expanded.match(/../g).map((channel) => {
    const srgb = Number.parseInt(channel, 16) / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastRatio(first, second) {
  const firstLuminance = relativeLuminance(first);
  const secondLuminance = relativeLuminance(second);
  return (Math.max(firstLuminance, secondLuminance) + 0.05)
    / (Math.min(firstLuminance, secondLuminance) + 0.05);
}

test('familiar themes meet actual text, bubble, status, focus and control contrast pairs', () => {
  const familiar = ['telegram', 'whatsapp', 'teams', 'wechat', 'jp-green'];
  const textPairs = [
    ['--ui-text-primary', '--ui-surface-app'],
    ['--ui-text-primary', '--ui-surface-header'],
    ['--ui-text-primary', '--ui-surface-sidebar'],
    ['--ui-text-primary', '--ui-surface-panel'],
    ['--ui-text-primary', '--ui-surface-card'],
    ['--ui-text-primary', '--ui-surface-control'],
    ['--ui-text-primary', '--ui-chat-background'],
    ['--ui-text-primary', '--ui-chat-user-bubble'],
    ['--ui-text-primary', '--ui-chat-agent-bubble'],
    ['--ui-text-secondary', '--ui-surface-card'],
    ['--ui-text-secondary', '--ui-surface-control'],
    ['--ui-text-secondary', '--ui-chat-user-bubble'],
    ['--ui-chat-list-selected-foreground', '--ui-chat-list-selected'],
    ['--ui-chat-list-selected-muted', '--ui-chat-list-selected'],
    ['--ui-text-placeholder', '--ui-surface-control'],
    ['--ui-link', '--ui-surface-card'],
    ['--ui-link', '--ui-chat-user-bubble'],
    ['--ui-link', '--ui-chat-background'],
    ...['--ui-surface-app', '--ui-surface-header', '--ui-surface-sidebar',
      '--ui-surface-panel', '--ui-surface-card', '--ui-surface-control',
      '--ui-surface-hover', '--ui-surface-pressed', '--ui-surface-selected',
      '--ui-surface-information', '--ui-chat-agent-bubble', '--ui-chat-user-bubble']
      .map((background) => ['--ui-brand-foreground', background]),
    ['--ui-on-brand', '--ui-brand-primary'],
    ['--ui-on-success', '--ui-status-success'],
    ['--ui-on-warning', '--ui-status-warning'],
    ['--ui-chat-unread-foreground', '--ui-chat-unread-accent'],
    ['--ui-status-success', '--ui-surface-success'],
    ['--ui-status-information', '--ui-surface-information'],
    ['--ui-status-warning', '--ui-surface-warning'],
    ['--ui-status-danger', '--ui-surface-danger'],
  ];
  const nonTextPairs = [
    ...['--ui-surface-control', '--ui-surface-app', '--ui-surface-hover',
      '--ui-surface-pressed', '--ui-chat-background']
      .map((background) => ['--ui-focus-ring', background]),
    ['--ui-chat-list-selected-focus', '--ui-chat-list-selected'],
    ['--ui-border-strong', '--ui-surface-control'],
  ];

  for (const theme of familiar) {
    const block = themeTokenBlocks[theme];
    for (const [foregroundName, backgroundName] of textPairs) {
      const ratio = contrastRatio(
        resolvedTokenValue(block, foregroundName),
        resolvedTokenValue(block, backgroundName),
      );
      assert.ok(
        ratio >= 4.5,
        `${theme} ${foregroundName}/${backgroundName} ${ratio.toFixed(2)} is below 4.5:1`,
      );
    }
    for (const [foregroundName, backgroundName] of nonTextPairs) {
      const ratio = contrastRatio(
        resolvedTokenValue(block, foregroundName),
        resolvedTokenValue(block, backgroundName),
      );
      assert.ok(
        ratio >= 3,
        `${theme} ${foregroundName}/${backgroundName} ${ratio.toFixed(2)} is below 3:1`,
      );
    }
  }
});

test('all themes maintain readable semantic status and warning contrast pairs', () => {
  const themes = [['default', rootColorBlock], ...Object.entries(themeTokenBlocks)];
  assert.ok(themes.length > 1);
  for (const [theme, block] of themes) {
    for (const [fg, bg] of [
      ['--ui-text-primary', '--ui-surface-card'],
      ['--ui-status-information', '--ui-surface-card'],
      ['--ui-status-success', '--ui-surface-success'],
      ['--ui-status-warning', '--ui-surface-warning'],
    ]) {
      const ratio = contrastRatio(resolvedTokenValue(block, fg), resolvedTokenValue(block, bg));
      assert.ok(ratio >= 4.5, `${theme} ${fg}/${bg} ${ratio.toFixed(2)} is below 4.5:1`);
    }
    for (const [fg, bg] of [
      ['--ui-status-information', '--ui-surface-information'],
      ['--ui-on-success', '--ui-status-success'],
    ]) {
      const ratio = contrastRatio(resolvedTokenValue(block, fg), resolvedTokenValue(block, bg));
      assert.ok(ratio >= 3, `${theme} ${fg}/${bg} ${ratio.toFixed(2)} is below 3:1`);
    }
  }
});

// A `var(--name, #fff)` whose name nothing defines silently renders the
// fallback in every theme: that is exactly how the Remote diagnostics selected
// target ended up white-on-white in Dark (`var(--panel-muted, #f4f4f4)` under a
// `color: buttontext` label). Runtime-owned properties are the one exception:
// script sets them before first paint, so they never appear in a stylesheet.
test('no stylesheet reads a custom property nothing defines', () => {
  const runtimeOwnedProperties = new Set([
    '--canvas-group-layout-height', '--canvas-group-layout-width',
    '--canvas-handle-hit-scale', '--canvas-side-panel-width',
    '--demo-height', '--minato-progress',
    '--mobile-viewport-height', '--mobile-viewport-top', '--total-scale-factor',
    '--viewer-height', '--viewer-left', '--viewer-top', '--viewer-width',
    '--wb-chat-panel-left-track', '--wb-chat-panel-right-track',
    '--played', '--voice-width',
  ]);
  const stylesheets = [];
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.css')) stylesheets.push(full);
    }
  };
  walk(currentDirectory);
  const defined = new Set();
  const reads = new Map();
  for (const file of stylesheets) {
    const source = fs.readFileSync(file, 'utf8');
    for (const [, name] of source.matchAll(/(?<![\w-])(--[\w-]+)\s*:/g)) defined.add(name);
    for (const [, name] of source.matchAll(/var\(\s*(--[\w-]+)/g)) {
      if (!reads.has(name)) reads.set(name, new Set());
      reads.get(name).add(path.relative(currentDirectory, file));
    }
  }
  assert.ok(stylesheets.length > 20, 'the walk reached the app stylesheets');
  const undefinedReads = [...reads.keys()]
    .filter((name) => !defined.has(name) && !runtimeOwnedProperties.has(name))
    .sort()
    .map((name) => `${name} <- ${[...reads.get(name)].sort().join(', ')}`);
  assert.deepEqual(undefinedReads, []);
});

// A marquee on a phone that is just sitting on the chat screen keeps the
// compositor awake for no new information. Phones get a static clipped line;
// the desktop footer keeps its scroll.
test('the operational footer stops its endless animation on phones and keeps it on desktop', () => {
  const source = fs.readFileSync(
    path.join(currentDirectory, 'design-system', 'patterns', 'operational-footer.css'), 'utf8',
  );
  const mobileQuery = '@media (max-width: 768px), (pointer: coarse)';
  const start = source.indexOf(mobileQuery);
  assert.ok(start > 0, 'narrow screens and coarse pointers get their own footer rules');
  const desktop = source.slice(0, start);
  assert.match(desktop, /\.ticker-track\s*\{[^}]*animation:\s*ticker-scroll[^;]*infinite/,
    'the desktop marquee still scrolls');
  const nextQuery = source.indexOf('@media', start + mobileQuery.length);
  const mobile = source.slice(start, nextQuery === -1 ? undefined : nextQuery);
  for (const rule of ['.ticker-track', '.ticker-group']) {
    assert.ok(mobile.includes(rule), `${rule} is handled for phones: ${mobile}`);
  }
  assert.match(mobile, /\.ticker-track\s*\{[^}]*animation:\s*none/,
    'no infinite animation runs on a phone');
  assert.match(mobile, /\.ticker-track\s*\{[^}]*will-change:\s*auto/,
    'the phone keeps no permanent transform layer');
  assert.match(mobile, /\.ticker-group\s*\{[^}]*overflow:\s*hidden/,
    'the single line is clipped instead of scrolled');
  assert.match(source, /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation:\s*none/,
    'reduced motion still stops the marquee on every device');
});

// Muted text is painted on the accent surfaces too (a selected chat row, a
// pressed control), not only on the page background, so those pairs have to
// clear 4.5:1 as well. The retro palettes measured 3.7-4.2:1 there while every
// page-background pair looked fine.
test('muted text stays readable on selected, hovered and pressed surfaces in every theme', () => {
  const themes = [['default', rootColorBlock], ...Object.entries(themeTokenBlocks)];
  for (const [theme, block] of themes) {
    for (const surface of ['--ui-surface-selected', '--ui-surface-hover', '--ui-surface-pressed']) {
      const ratio = contrastRatio(
        resolvedTokenValue(block, '--ui-text-muted'),
        resolvedTokenValue(block, surface),
      );
      assert.ok(ratio >= 4.5, `${theme} --ui-text-muted/${surface} ${ratio.toFixed(2)} is below 4.5:1`);
    }
  }
});

// The contrast fixtures mount a single panel, so they bundle only that panel's
// CSS. A review round caught them painting all three themes with the same
// fallback colours because the theme tokens were never loaded: the fixtures now
// serve the product entry's stylesheets, and this guard keeps that list equal to
// src/main.jsx - same files, same order - so the fixtures cannot drift away from
// the cascade the app shell uses.
test('the theme fixtures load the product entry stylesheets in the product order', () => {
  const cssImports = (source, resolve) => [...source.matchAll(/^import '([^']+\.css)';$/gm)]
    .map((match) => resolve(match[1]));
  const productEntry = fs.readFileSync(path.join(currentDirectory, 'main.jsx'), 'utf8');
  const fixtureEntry = fs.readFileSync(
    path.join(currentDirectory, '..', 'tests', 'fixtures', 'productThemeStyles.js'),
    'utf8',
  );
  const fromEntry = cssImports(productEntry, (specifier) => (specifier.startsWith('.')
    ? path.posix.normalize(path.posix.join('src', specifier))
    : specifier));
  const fromFixture = cssImports(fixtureEntry, (specifier) => (specifier.startsWith('.')
    ? path.posix.normalize(path.posix.join('tests/fixtures', specifier))
    : specifier));
  assert.ok(fromEntry.length >= 20, `src/main.jsx declares ${fromEntry.length} stylesheets`);
  assert.deepEqual(fromFixture, fromEntry);
});
