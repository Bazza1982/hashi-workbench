import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_HUB_REFRESH_SECONDS, HUB_ANNOUNCEMENTS_PATH, fetchHubAnnouncements,
  hubAnnouncementsUrl, parseHubAnnouncements,
} from './hubAnnouncements.js';

test('the hub contract renders item.text and ignores extensions it does not know', () => {
  const parsed = parseHubAnnouncements({
    messages: [{ text: '  Angie has 42 min left  ', action: { use: 'workbench.feature', feature: 'top_up' } }, 'Plain string', { action: { use: 'x' } }, { text: '   ' }],
    refresh_seconds: 15,
  });
  assert.deepEqual(parsed.messages, ['Angie has 42 min left', 'Plain string']);
  assert.equal(parsed.refreshSeconds, 15);
});

test('a missing or unusable refresh_seconds falls back to sixty seconds', () => {
  for (const payload of [{ messages: [] }, { messages: [], refresh_seconds: 'soon' }, { messages: [], refresh_seconds: 0 }, { messages: [], refresh_seconds: 86400 }]) {
    assert.equal(parseHubAnnouncements(payload).refreshSeconds, DEFAULT_HUB_REFRESH_SECONDS);
  }
});

test('a payload without a messages array is empty, not a crash', () => {
  for (const payload of [null, undefined, {}, { messages: 'nope' }]) {
    assert.deepEqual(parseHubAnnouncements(payload), { messages: [], refreshSeconds: DEFAULT_HUB_REFRESH_SECONDS });
  }
});

test('control characters, empty items and oversized copy never reach the ticker', () => {
  const parsed = parseHubAnnouncements({ messages: ['ok', 'bad\u0007bell', '', 'x'.repeat(2001)] });
  assert.deepEqual(parsed.messages, ['ok']);
});

test('the request asks the hub in the language the reader chose', () => {
  assert.equal(hubAnnouncementsUrl('zh-CN'), HUB_ANNOUNCEMENTS_PATH + '?lang=zh-CN');
  assert.equal(hubAnnouncementsUrl('  '), HUB_ANNOUNCEMENTS_PATH);
  assert.equal(hubAnnouncementsUrl(undefined), HUB_ANNOUNCEMENTS_PATH);
});

test('a hub answer replaces the ticker and a standalone 404 returns nothing', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, json: async () => ({ messages: [{ text: 'Hub copy' }], refresh_seconds: 30 }) };
  };
  const live = await fetchHubAnnouncements({ language: 'ja', fetchImpl });
  assert.deepEqual(live, { messages: ['Hub copy'], refreshSeconds: 30 });
  assert.equal(calls[0].url, HUB_ANNOUNCEMENTS_PATH + '?lang=ja');
  assert.equal(calls[0].init.credentials, 'same-origin');

  const missing = await fetchHubAnnouncements({ language: 'en', fetchImpl: async () => ({ ok: false, status: 404 }) });
  assert.equal(missing, null);
});

test('network failures and unreadable bodies are silent, not thrown', async () => {
  const boom = async () => { throw new TypeError('offline'); };
  assert.equal(await fetchHubAnnouncements({ language: 'en', fetchImpl: boom }), null);
  const badJson = async () => ({ ok: true, json: async () => { throw new SyntaxError('html'); } });
  assert.equal(await fetchHubAnnouncements({ language: 'en', fetchImpl: badJson }), null);
});