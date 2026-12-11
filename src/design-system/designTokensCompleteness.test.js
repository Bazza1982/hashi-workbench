import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function walk(directory, extensions, out = []) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full, extensions, out);
    else if (extensions.some((extension) => full.endsWith(extension))) out.push(full);
  }
  return out;
}

const styleFiles = walk(sourceRoot, ['.css']);
// Test files are not shipped, and their fixtures mention token names as strings.
const scriptFiles = walk(sourceRoot, ['.js', '.jsx', '.ts', '.tsx', '.mjs'])
  .filter((file) => !/\.test\.(?:js|jsx|ts|tsx|mjs|cjs)$/.test(file));
const relative = (file) => path.relative(sourceRoot, file).replaceAll('\\', '/');

const definitionSource = styleFiles.map((file) => fs.readFileSync(file, 'utf8')).join('\n');
const definedInCss = new Set([...definitionSource.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map((match) => match[1]));

// Custom properties that JavaScript writes onto elements at runtime (zoom
// factor, measured viewer rect, canvas hit target scale, progress ratio).
const setByScript = new Set();
for (const file of scriptFiles) {
  const source = fs.readFileSync(file, 'utf8');
  for (const match of source.matchAll(/setProperty\(\s*['"](--[a-zA-Z0-9_-]+)['"]/g)) setByScript.add(match[1]);
  for (const match of source.matchAll(/['"](--[a-zA-Z0-9_-]+)['"]\s*:/g)) setByScript.add(match[1]);
}

function usages() {
  const found = [];
  for (const file of [...styleFiles, ...scriptFiles]) {
    const source = fs.readFileSync(file, 'utf8');
    source.split('\n').forEach((line, index) => {
      for (const match of line.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(,)?/g)) {
        found.push({
          name: match[1],
          hasFallback: Boolean(match[2]),
          where: `${relative(file)}:${index + 1}`,
        });
      }
    });
  }
  return found;
}

const allUsages = usages();

test('every custom property usage resolves to a declaration, a fallback or a runtime value', () => {
  const unresolved = allUsages
    .filter((usage) => !usage.hasFallback && !definedInCss.has(usage.name) && !setByScript.has(usage.name))
    .map((usage) => `${usage.where} ${usage.name}`);
  assert.deepEqual(
    [...new Set(unresolved)],
    [],
    'An undefined custom property without a fallback invalidates the whole declaration at runtime',
  );
});

test('the legacy names reported by the audit are now declared', () => {
  const reported = [
    '--ui-border',
    '--ui-accent',
    '--ui-status-error',
    '--ui-space-5',
    '--ui-surface-elevated',
    '--ui-surface-raised',
    '--ui-surface-subtle',
    '--ui-surface-inset',
    '--ui-surface-input',
    '--ui-border-width-thin',
    '--ui-shadow-overlay',
    '--ui-font-size-title',
    '--ui-line-height-title',
    '--ui-font-weight-normal',
    '--ui-font-weight-medium',
    '--ui-font-weight-semibold',
    '--ui-status-warning-text',
    '--ui-status-warning-border',
    '--ui-text-tertiary',
    '--ui-text-warning',
    '--ui-status-ok',
    '--ui-error',
    '--ui-link-hover',
  ];
  const missing = reported.filter((name) => !definedInCss.has(name));
  assert.deepEqual(missing, []);
});

test('compatibility aliases only point at tokens that exist', () => {
  const source = fs.readFileSync(path.join(sourceRoot, 'design-system/theme-tokens.css'), 'utf8');
  const aliasBlock = /Compatibility aliases[\s\S]*?\{\n([\s\S]*?)\n\}/.exec(source);
  assert.ok(aliasBlock, 'compatibility alias block is missing');
  const targets = new Set();
  for (const match of aliasBlock[1].matchAll(/--[a-zA-Z0-9_-]+\s*:\s*var\(\s*(--[a-zA-Z0-9_-]+)\s*\)/g)) {
    targets.add(match[1]);
  }
  assert.ok(targets.size > 0, 'expected aliases to point at canonical tokens');
  const dangling = [...targets].filter((name) => !definedInCss.has(name));
  assert.deepEqual(dangling, []);
});

function aliasSelector() {
  const source = fs.readFileSync(path.join(sourceRoot, 'design-system/theme-tokens.css'), 'utf8');
  const aliasStart = source.indexOf('Compatibility aliases');
  assert.ok(aliasStart > 0);
  const tail = source.slice(source.lastIndexOf('}', aliasStart) + 1, source.indexOf('{', aliasStart));
  return tail.replace(/\/\*[\s\S]*?\*\//g, '');
}

test('aliases are declared on the app scope so every theme resolves them', () => {
  const selector = aliasSelector();
  const scopes = selector.split(',').map((part) => part.trim()).filter(Boolean);
  assert.ok(scopes.includes(':root'), 'content outside the app shell still needs the aliases');
  assert.ok(scopes.includes('.app'),
    'the aliases must ride the .app scope, which every theme overrides, so the themed value wins');
  assert.equal(scopes.some((scope) => scope.startsWith('.app.theme-')), false,
    'hand-listing theme scopes is what silently dropped Telegram, WhatsApp, WeChat, Teams and Japanese green');
});

test('every declared theme scope exists, including the chat-derived palettes', () => {
  const source = fs.readFileSync(path.join(sourceRoot, 'design-system/theme-tokens.css'), 'utf8');
  const themes = new Set([...source.matchAll(/\.app\.theme-([\w-]+)\s*\{/g)].map((match) => match[1]));
  for (const theme of ['whatsapp', 'wechat', 'telegram', 'teams', 'jp-green']) {
    assert.ok(themes.has(theme), theme + ' must stay a first-class theme');
  }
  const selector = aliasSelector();
  assert.equal(selector.includes('.app'), true,
    'a single .app alias scope covers all ' + themes.size + ' themes without drift');
});
