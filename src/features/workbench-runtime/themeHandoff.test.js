import assert from 'node:assert/strict';
import test from 'node:test';
import { applyUrlThemeOverride } from './runtimePolicy.js';
import {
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
