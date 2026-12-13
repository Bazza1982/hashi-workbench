import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HUB_PORTAL_URL_STORAGE_KEY,
  HUB_PREFERENCES_PATH,
  createHubPreferencesReporter,
  hubLanguageOf,
  hubPreferenceChange,
  hubPreferencePayload,
  resolveHubPortalUrl,
  sanitizeHubPortalUrl,
} from './hubPreferences.js';

function recorder(status, body = '{}') {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return { status, json: async () => JSON.parse(body) };
  };
  return { calls, fetch };
}

test('a Hub receives only the field that changed', async () => {
  const { calls, fetch } = recorder(200);
  const reporter = createHubPreferencesReporter({ fetchImpl: fetch });
  assert.deepEqual(await reporter.report({ theme: 'teams' }), { sent: true, status: 200 });
  assert.equal(calls[0].url, HUB_PREFERENCES_PATH);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.credentials, 'same-origin');
  assert.deepEqual(JSON.parse(calls[0].init.body), { theme: 'teams' });
});

test('a language change is posted on its own, folded to what Hub keeps', async () => {
  const { calls, fetch } = recorder(200);
  const reporter = createHubPreferencesReporter({ fetchImpl: fetch });
  await reporter.report({ lang: 'zh-CN' });
  await reporter.report({ lang: 'zh-TW' });
  await reporter.report({ lang: 'en-US' });
  assert.deepEqual(calls.map((call) => JSON.parse(call.init.body)), [
    { lang: 'zh' },
    { lang: 'zh' },
    { lang: 'en' },
  ]);
});

test('a language Hub cannot store is never sent, so it cannot fail the theme', async () => {
  const { calls, fetch } = recorder(200);
  const reporter = createHubPreferencesReporter({ fetchImpl: fetch });
  assert.deepEqual(await reporter.report({ lang: 'ja' }), { sent: false, reason: 'nothing-to-send' });
  assert.equal(calls.length, 0);
  assert.deepEqual(await reporter.report({ theme: 'cli', lang: 'ja' }), { sent: true, status: 200 });
  assert.deepEqual(JSON.parse(calls[0].init.body), { theme: 'cli' });
});

test('only one post is in flight, and a change made meanwhile rides the next one', async () => {
  const bodies = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const fetchImpl = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) await gate;
    return { status: 200 };
  };
  const reporter = createHubPreferencesReporter({ fetchImpl });
  const first = reporter.report({ theme: 'cli' });
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  const second = reporter.report({ lang: 'zh-TW' });
  assert.equal(bodies.length, 1, 'a second post must wait for the first');
  assert.deepEqual(bodies[0], { theme: 'cli' });
  assert.deepEqual(await second, { sent: false, reason: 'queued' });
  release();
  assert.deepEqual(await first, { sent: true, status: 200 });
  assert.deepEqual(bodies, [{ theme: 'cli' }, { lang: 'zh' }]);
});

test('changes that land together are coalesced into one post with the latest value', async () => {
  const bodies = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const fetchImpl = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) await gate;
    return { status: 200 };
  };
  const reporter = createHubPreferencesReporter({ fetchImpl });
  const first = reporter.report({ theme: 'cli' });
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  void reporter.report({ theme: 'teams' });
  void reporter.report({ lang: 'zh-CN' });
  release();
  await first;
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[1], { theme: 'teams', lang: 'zh' });
});

test('a standalone build latches on 404 and never posts again', async () => {
  const { calls, fetch } = recorder(404);
  const reporter = createHubPreferencesReporter({ fetchImpl: fetch });
  assert.deepEqual(await reporter.report({ theme: 'dark', lang: 'en' }), {
    sent: false, reason: 'not-a-hub',
  });
  assert.equal(reporter.stopped, true);
  assert.deepEqual(await reporter.report({ theme: 'cli', lang: 'ja' }), {
    sent: false, reason: 'stopped',
  });
  assert.equal(calls.length, 1);
});

test('a network failure stays silent and does not latch', async () => {
  let attempts = 0;
  const reporter = createHubPreferencesReporter({
    fetchImpl: async () => {
      attempts += 1;
      throw new TypeError('offline');
    },
  });
  assert.deepEqual(await reporter.report({ theme: 'atm', lang: 'en' }), {
    sent: false, reason: 'unreachable',
  });
  assert.equal(reporter.stopped, false);
  assert.deepEqual(await reporter.report({ theme: 'cli' }), {
    sent: false, reason: 'unreachable',
  });
  assert.equal(attempts, 2);
});

test('a runtime without fetch is a no-op', async () => {
  const reporter = createHubPreferencesReporter({ fetchImpl: null });
  assert.deepEqual(await reporter.report({ theme: 'dark', lang: 'en' }), {
    sent: false, reason: 'no-fetch',
  });
});

test('the language fold keeps exactly the pair Hub persists', () => {
  assert.equal(hubLanguageOf('zh-CN'), 'zh');
  assert.equal(hubLanguageOf('ZH-TW'), 'zh');
  assert.equal(hubLanguageOf('en'), 'en');
  assert.equal(hubLanguageOf('EN-AU'), 'en');
  for (const other of ['ja', 'ko', 'de', 'fr', 'ru', 'ar', '', null, undefined, 42]) {
    assert.equal(hubLanguageOf(other), null);
  }
  assert.deepEqual(hubPreferencePayload({}), {});
  assert.deepEqual(hubPreferencePayload({ theme: '  ', lang: 'ja' }), {});
});
test('only the field that moved is selected for the post', () => {
  const start = { theme: 'dark', language: 'en' };
  assert.deepEqual(hubPreferenceChange(start, { theme: 'teams', language: 'en' }), { theme: 'teams' });
  assert.deepEqual(hubPreferenceChange(start, { theme: 'dark', language: 'zh-CN' }), { lang: 'zh-CN' });
  assert.deepEqual(hubPreferenceChange(start, { theme: 'dark', language: 'en' }), {});
  assert.deepEqual(hubPreferenceChange(null, { theme: 'cli', language: 'ja' }), { theme: 'cli', lang: 'ja' });
});

test('sanitizeHubPortalUrl allows only http/https URLs and rejects javascript or invalid values', () => {
  assert.equal(sanitizeHubPortalUrl('https://hub.example.com/'), 'https://hub.example.com/');
  assert.equal(sanitizeHubPortalUrl('http://localhost:8080/hub?tab=home'), 'http://localhost:8080/hub?tab=home');
  assert.equal(sanitizeHubPortalUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeHubPortalUrl('JAVASCRIPT:void(0)'), null);
  assert.equal(sanitizeHubPortalUrl('data:text/plain,hi'), null);
  assert.equal(sanitizeHubPortalUrl('not-a-url'), null);
  assert.equal(sanitizeHubPortalUrl(''), null);
  assert.equal(sanitizeHubPortalUrl(undefined), null);
});

test('resolveHubPortalUrl returns null in standalone mode and validates server or localStorage fallback when hub-managed', () => {
  const storageWithValid = { getItem: (k) => (k === HUB_PORTAL_URL_STORAGE_KEY ? 'https://stored.hub.local/' : null) };
  const storageWithUnsafe = { getItem: () => 'javascript:alert(1)' };

  assert.equal(
    resolveHubPortalUrl({ hubManaged: false, serverUrl: 'https://hub.example.com/', storage: storageWithValid }),
    null,
  );
  assert.equal(
    resolveHubPortalUrl({ hubManaged: true, serverUrl: 'https://hub.example.com/', storage: storageWithValid }),
    'https://hub.example.com/',
  );
  assert.equal(
    resolveHubPortalUrl({ hubManaged: true, serverUrl: null, storage: storageWithValid }),
    'https://stored.hub.local/',
  );
  assert.equal(
    resolveHubPortalUrl({ hubManaged: true, serverUrl: 'javascript:alert(1)', storage: storageWithValid }),
    'https://stored.hub.local/',
  );
  assert.equal(
    resolveHubPortalUrl({ hubManaged: true, serverUrl: 'javascript:alert(1)', storage: storageWithUnsafe }),
    null,
  );
});
