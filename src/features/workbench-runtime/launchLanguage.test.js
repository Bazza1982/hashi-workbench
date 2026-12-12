import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LANGUAGE_STORAGE_KEY,
  applyLaunchLanguage,
  languageFromLaunchQuery,
  withoutLanguageParam,
} from './launchLanguage.js';

test('a launch query resolves every spelling the Hub may hand over', () => {
  assert.equal(languageFromLaunchQuery('?lang=zh-CN'), 'zh-CN');
  assert.equal(languageFromLaunchQuery('?lang=zh'), 'zh-CN');
  assert.equal(languageFromLaunchQuery('?lang=zh_TW'), 'zh-TW');
  assert.equal(languageFromLaunchQuery('?lang=zh_hk'), 'zh-CN');
  assert.equal(languageFromLaunchQuery('?lang=en'), 'en');
  assert.equal(languageFromLaunchQuery('?lang=en-US'), 'en');
  assert.equal(languageFromLaunchQuery('?lang=ja'), 'ja');
  assert.equal(languageFromLaunchQuery('?lang=ko'), 'ko');
  assert.equal(languageFromLaunchQuery('?lang=ZH-cn'), 'zh-CN');
});

test('an unknown or empty launch query is not a language', () => {
  assert.equal(languageFromLaunchQuery('?lang=xx'), null);
  assert.equal(languageFromLaunchQuery('?lang='), null);
  assert.equal(languageFromLaunchQuery('?lang=%20'), null);
  assert.equal(languageFromLaunchQuery('?sharedFile=1'), null);
  assert.equal(languageFromLaunchQuery(''), null);
  assert.equal(languageFromLaunchQuery(undefined), null);
});

test('the cleaned address keeps every other parameter and the hash', () => {
  assert.equal(
    withoutLanguageParam('http://127.0.0.1:5176/?lang=zh-CN&sharedFile=1#wb/fileshare'),
    '/?sharedFile=1#wb/fileshare',
  );
  assert.equal(withoutLanguageParam('http://127.0.0.1:5176/?lang=en'), '/');
  assert.equal(withoutLanguageParam('http://127.0.0.1:5176/path/?a=1&lang=zh&b=2'), '/path/?a=1&b=2');
  assert.equal(withoutLanguageParam('not a url'), null);
});

test('a launch language is saved and the address is tidied', () => {
  const storage = { saved: [], setItem(key, value) { this.saved.push([key, value]); } };
  const history = { state: { marker: 1 }, replaced: [], replaceState(state, title, url) { this.replaced.push([state, title, url]); } };
  const language = applyLaunchLanguage({
    search: '?lang=zh-CN',
    href: 'http://127.0.0.1:5176/?lang=zh-CN#wb/fileshare',
    history,
    storage,
  });
  assert.equal(language, 'zh-CN');
  assert.deepEqual(storage.saved, [[LANGUAGE_STORAGE_KEY, 'zh-CN']]);
  assert.deepEqual(history.replaced, [[{ marker: 1 }, '', '/#wb/fileshare']]);
});

test('no launch language means nothing is written at all', () => {
  const storage = { saved: [], setItem(key, value) { this.saved.push([key, value]); } };
  const history = { replaced: [], replaceState(state, title, url) { this.replaced.push([state, title, url]); } };
  assert.equal(applyLaunchLanguage({ search: '?lang=xx', href: 'http://127.0.0.1:5176/?lang=xx', history, storage }), null);
  assert.deepEqual(storage.saved, []);
  assert.deepEqual(history.replaced, []);
});

test('blocked storage or history still applies the language for this boot', () => {
  const storage = { setItem() { throw new Error('blocked'); } };
  const history = { replaceState() { throw new Error('blocked'); } };
  assert.equal(
    applyLaunchLanguage({ search: '?lang=en', href: 'http://127.0.0.1:5176/?lang=en', history, storage }),
    'en',
  );
});
