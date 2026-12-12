import test from 'node:test';
import assert from 'node:assert/strict';

import {
  WORKBENCH_DEFAULT_THEME,
  WORKBENCH_THEME_IDS,
  WORKBENCH_THEME_STORAGE_KEY,
  applyUrlThemeOverride,
  normalizeWorkbenchTheme,
  persistWorkbenchTheme,
  readWorkbenchTheme,
  resolveWorkbenchTheme,
} from './themePreference.js';
import {
  canvasColorModeForTheme,
  WORKBENCH_THEME_CATALOG,
} from './themeCatalog.js';

function fixture({ stored = null, readFails = false, writeFails = false } = {}) {
  const values = new Map();
  if (stored !== null) values.set(WORKBENCH_THEME_STORAGE_KEY, stored);
  const logs = [];
  return {
    values,
    logs,
    storage: {
      getItem(key) {
        if (readFails) throw new Error('read failed');
        return values.get(key) ?? null;
      },
      setItem(key, value) {
        if (writeFails) throw new Error('write failed');
        values.set(key, value);
      },
    },
    logger: {
      info(...args) { logs.push(['info', ...args]); },
      warn(...args) { logs.push(['warn', ...args]); },
      error(...args) { logs.push(['error', ...args]); },
    },
  };
}

test('Workbench theme identity and Dark default remain stable', () => {
  assert.deepEqual(WORKBENCH_THEME_IDS, [
    'dark', 'bright', 'cli', 'telegram', 'whatsapp', 'teams', 'wechat', 'jp-green',
    'apple2', 'nintendo', 'win32', 'atm',
  ]);
  assert.equal(WORKBENCH_DEFAULT_THEME, 'dark');
  assert.equal(normalizeWorkbenchTheme('CLI'), 'cli');
  assert.equal(normalizeWorkbenchTheme(' WhatsApp '), 'whatsapp');
  assert.equal(normalizeWorkbenchTheme('WeChat'), 'wechat');
  assert.equal(normalizeWorkbenchTheme('TELEGRAM'), 'telegram');
  assert.equal(normalizeWorkbenchTheme('teams'), 'teams');
  assert.equal(normalizeWorkbenchTheme('JP-GREEN'), 'jp-green');
  assert.equal(normalizeWorkbenchTheme('apple'), 'apple2');
  assert.equal(normalizeWorkbenchTheme('famicom'), 'nintendo');
  assert.equal(normalizeWorkbenchTheme('win'), 'win32');
  assert.equal(normalizeWorkbenchTheme('ATM'), 'atm');
  assert.equal(normalizeWorkbenchTheme('light'), 'bright');
  assert.equal(normalizeWorkbenchTheme('unknown'), 'dark');
  assert.equal(resolveWorkbenchTheme('light'), 'bright');
  assert.equal(resolveWorkbenchTheme('unknown'), null);
});

test('one frozen catalog owns selector order, Canvas mode and browser metadata', () => {
  assert.equal(Object.isFrozen(WORKBENCH_THEME_CATALOG), true);
  assert.deepEqual(WORKBENCH_THEME_CATALOG.map(({ id }) => id), WORKBENCH_THEME_IDS);
  assert.deepEqual(
    WORKBENCH_THEME_CATALOG.map(({ id, labelKey }) => [id, labelKey]),
    [
      ['dark', 'themeDark'],
      ['bright', 'themeBright'],
      ['cli', 'themeCli'],
      ['telegram', 'themeTgTelegraph'],
      ['whatsapp', 'themeWaGlobalGreen'],
      ['teams', 'themeTeamsBigCorp'],
      ['wechat', 'themeChineseHomegrownGreen'],
      ['jp-green', 'themeJpEveryoneGreen'],
      ['apple2', 'themeApple2'],
      ['nintendo', 'themeNintendo'],
      ['win32', 'themeWin32'],
      ['atm', 'themeAtm'],
    ],
  );
  for (const entry of WORKBENCH_THEME_CATALOG) {
    assert.equal(Object.isFrozen(entry), true);
    assert.equal(Object.isFrozen(entry.branding), true);
  }
  for (const id of ['bright', 'telegram', 'whatsapp', 'teams', 'wechat', 'jp-green', 'nintendo', 'win32']) {
    assert.equal(canvasColorModeForTheme(id), 'light', id);
  }
  for (const id of ['dark', 'cli', 'apple2', 'atm']) {
    assert.equal(canvasColorModeForTheme(id), 'dark', id);
  }
  assert.equal(canvasColorModeForTheme('unexpected'), 'dark');
});

test('invalid and unreadable preferences recover visibly to Dark', () => {
  const invalid = fixture({ stored: 'purple' });
  assert.equal(readWorkbenchTheme(invalid.storage, invalid.logger), 'dark');
  assert.ok(invalid.logs.some(([level]) => level === 'warn'));
  assert.doesNotMatch(JSON.stringify(invalid.logs), /purple/);

  const unreadable = fixture({ readFails: true });
  assert.equal(readWorkbenchTheme(unreadable.storage, unreadable.logger), 'dark');
  assert.ok(unreadable.logs.some(([level]) => level === 'error'));
});

test('theme persistence reports success and failure without changing identity', () => {
  const writable = fixture();
  assert.deepEqual(
    persistWorkbenchTheme('bright', {
      storage: writable.storage,
      logger: writable.logger,
      source: 'test',
    }),
    { theme: 'bright', persisted: true },
  );
  assert.equal(writable.values.get(WORKBENCH_THEME_STORAGE_KEY), 'bright');
  assert.ok(writable.logs.some(([level]) => level === 'info'));

  const blocked = fixture({ writeFails: true });
  assert.deepEqual(
    persistWorkbenchTheme('cli', {
      storage: blocked.storage,
      logger: blocked.logger,
      source: 'test',
    }),
    { theme: 'cli', persisted: false },
  );
  assert.ok(blocked.logs.some(([level]) => level === 'error'));
});

test('URL ?theme= override updates stored Workbench theme, accepts light alias, ignores invalid values and strips query param', () => {
  const values = new Map([[WORKBENCH_THEME_STORAGE_KEY, 'dark']]);
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  const replaced = [];
  const history = { replaceState: (_state, _title, url) => replaced.push(url) };

  assert.equal(
    applyUrlThemeOverride({
      search: '?theme=telegram&tab=chat',
      storage,
      history,
      location: { pathname: '/', hash: '#panel' },
    }),
    'telegram',
  );
  assert.equal(values.get(WORKBENCH_THEME_STORAGE_KEY), 'telegram');
  assert.deepEqual(replaced, ['/?tab=chat#panel']);

  assert.equal(
    applyUrlThemeOverride({
      search: '?theme=light',
      storage,
      history,
      location: { pathname: '/', hash: '' },
    }),
    'bright',
  );
  assert.equal(values.get(WORKBENCH_THEME_STORAGE_KEY), 'bright');
  assert.equal(replaced.at(-1), '/');

  // Invalid or empty theme param is safely ignored without mutating storage or URL.
  const replacedCount = replaced.length;
  assert.equal(
    applyUrlThemeOverride({
      search: '?theme=nonexistent-theme',
      storage,
      history,
      location: { pathname: '/', hash: '' },
    }),
    null,
  );
  assert.equal(values.get(WORKBENCH_THEME_STORAGE_KEY), 'bright');
  assert.equal(replaced.length, replacedCount);

  assert.equal(
    applyUrlThemeOverride({
      search: '?other=1',
      storage,
      history,
      location: { pathname: '/', hash: '' },
    }),
    null,
  );
  assert.equal(values.get(WORKBENCH_THEME_STORAGE_KEY), 'bright');
  assert.equal(replaced.length, replacedCount);
});
