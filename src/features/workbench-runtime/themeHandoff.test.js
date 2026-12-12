import assert from 'node:assert/strict';
import test from 'node:test';
import { applyUrlThemeOverride } from './runtimePolicy.js';
import {
  clearRuntimeThemeOverride,
  persistWorkbenchTheme,
  readWorkbenchTheme,
  WORKBENCH_THEME_STORAGE_KEY,
  resolveWorkbenchThemeId,
} from '../../themePreference.js';

function harness({ search = '', stored = new Map(), hash = '' } = {}) {
  const writes = [];
  return {
    writes,
    options: {
      search,
      storage: {
        getItem: (key) => stored.get(key) ?? null,
        setItem: (key, value) => stored.set(key, value),
      },
      history: {
        replaceState: (_state, _title, url) => writes.push(url),
      },
      location: { pathname: '/workbench', hash },
    },
  };
}

test('a legal theme is stored and the one-shot parameter leaves the address bar', () => {
  const { options, writes } = harness({ search: '?theme=teams&sharedFile=1', hash: '#chat' });
  assert.equal(applyUrlThemeOverride(options), 'teams');
  assert.equal(writes[0], '/workbench?sharedFile=1#chat');
});

test('the legacy light value lands on bright', () => {
  const { options } = harness({ search: '?theme=light' });
  assert.equal(applyUrlThemeOverride(options), 'bright');
});

test('an unknown theme changes nothing and keeps the parameter visible', () => {
  const { options, writes } = harness({ search: '?theme=klingon' });
  assert.equal(applyUrlThemeOverride(options), null);
  assert.deepEqual(writes, []);
});

test('no parameter, no work', () => {
  const { options, writes } = harness({ search: '?lang=zh-CN' });
  assert.equal(applyUrlThemeOverride(options), null);
  assert.deepEqual(writes, []);
});

test('every catalogued theme resolves and nothing else does', () => {
  for (const id of ['dark', 'bright', 'cli', 'telegram', 'whatsapp', 'teams', 'wechat',
    'jp-green', 'apple2', 'nintendo', 'win32', 'atm']) {
    assert.equal(resolveWorkbenchThemeId(id), id);
    assert.equal(applyUrlThemeOverride(harness({ search: `?theme=${id}` }).options), id);
  }
  assert.equal(resolveWorkbenchThemeId('klingon'), null);
  assert.equal(resolveWorkbenchThemeId(''), null);
  assert.equal(resolveWorkbenchThemeId('fc'), 'nintendo');
});

test('a theme-only URL is rewritten without a stray question mark', () => {
  const { options, writes } = harness({ search: '?theme=atm' });
  applyUrlThemeOverride({ ...options, storage: undefined });
  assert.equal(writes[0], '/workbench');
});

test('the storage key is the product one', () => {
  const stored = new Map();
  applyUrlThemeOverride(harness({ search: '?theme=cli', stored }).options);
  assert.equal(stored.get(WORKBENCH_THEME_STORAGE_KEY), 'cli');
});

test('a blocked storage still applies the theme the URL asked for', () => {
  const blocked = {
    getItem() {
      return null;
    },
    setItem() {
      throw new Error('storage blocked');
    },
  };
  const replaced = [];
  const options = {
    search: '?theme=teams&keep=1',
    storage: blocked,
    history: { replaceState: (_state, _title, url) => replaced.push(url) },
    location: { pathname: '/workbench', search: '?theme=teams&keep=1', hash: '' },
  };
  try {
    assert.equal(applyUrlThemeOverride(options), 'teams');
    assert.deepEqual(replaced, ['/workbench?keep=1']);
    const quiet = { warn() {}, error() {}, info() {} };
    // This is the regression: the controller reads the palette back from the
    // preference layer, so a failed write must not lose the requested theme.
    assert.equal(readWorkbenchTheme(blocked, quiet), 'teams');
  } finally {
    clearRuntimeThemeOverride();
  }
});

test('a launch theme outranks a palette the browser already stored', () => {
  const storage = {
    getItem(key) {
      return key === WORKBENCH_THEME_STORAGE_KEY ? 'bright' : null;
    },
    setItem() {
      throw new Error('storage blocked');
    },
  };
  const options = {
    search: '?theme=cli',
    storage,
    history: { replaceState() {} },
    location: { pathname: '/workbench', search: '?theme=cli', hash: '' },
  };
  try {
    assert.equal(applyUrlThemeOverride(options), 'cli');
    const quiet = { warn() {}, error() {}, info() {} };
    // Regression: a readable legacy value must not shadow the explicit handover,
    // which is exactly the case when writing the new value throws.
    assert.equal(readWorkbenchTheme(storage, quiet), 'cli');
    assert.equal(storage.getItem(WORKBENCH_THEME_STORAGE_KEY), 'bright');
  } finally {
    clearRuntimeThemeOverride();
  }
});

test('a palette chosen in the app ends the launch theme precedence', () => {
  const values = new Map([[WORKBENCH_THEME_STORAGE_KEY, 'dark']]);
  const readable = {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, value),
  };
  const blocked = {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem() {
      throw new Error('quota exceeded');
    },
  };
  const options = {
    search: '?theme=teams',
    storage: blocked,
    history: { replaceState() {} },
    location: { pathname: '/workbench', search: '?theme=teams', hash: '' },
  };
  const quiet = { warn() {}, error() {}, info() {} };
  try {
    assert.equal(applyUrlThemeOverride(options), 'teams');
    // The older value is readable and the new write throws: the URL still wins.
    assert.equal(readWorkbenchTheme(blocked, quiet), 'teams');
    // The controller echoes the starting theme on mount; with storage blocked that
    // echo must not throw the handover away.
    persistWorkbenchTheme('teams', { storage: blocked, logger: quiet, source: 'state' });
    assert.equal(readWorkbenchTheme(blocked, quiet), 'teams');
    persistWorkbenchTheme('cli', { storage: readable, logger: quiet, source: 'state' });
    // Once a person picks a palette, the handover stops shadowing it.
    assert.equal(readWorkbenchTheme(readable, quiet), 'cli');
    assert.equal(readable.getItem(WORKBENCH_THEME_STORAGE_KEY), 'cli');
  } finally {
    clearRuntimeThemeOverride();
  }
});

test('without a launch theme a blocked storage keeps the default', () => {
  const blocked = {
    getItem() {
      return null;
    },
    setItem() {
      throw new Error('storage blocked');
    },
  };
  clearRuntimeThemeOverride();
  const quiet = { warn() {}, error() {}, info() {} };
  assert.equal(readWorkbenchTheme(blocked, quiet), 'dark');
});
