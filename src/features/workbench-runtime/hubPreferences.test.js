import assert from 'node:assert/strict';
import test from 'node:test';
import { HUB_PREFERENCES_PATH, createHubPreferencesReporter } from './hubPreferences.js';

function recorder(status, body = '{}') {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return { status, json: async () => JSON.parse(body) };
  };
  return { calls, fetch };
}

test('a Hub answers 200 and receives the whole preference pair', async () => {
  const { calls, fetch } = recorder(200);
  const reporter = createHubPreferencesReporter({ fetchImpl: fetch });
  const result = await reporter.report({ theme: 'teams', lang: 'zh-CN' });
  assert.deepEqual(result, { sent: true, status: 200 });
  assert.equal(calls[0].url, HUB_PREFERENCES_PATH);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.credentials, 'same-origin');
  assert.deepEqual(JSON.parse(calls[0].init.body), { theme: 'teams', lang: 'zh-CN' });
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
  await reporter.report({ theme: 'atm', lang: 'en' });
  assert.equal(attempts, 2);
  assert.equal(reporter.stopped, false);
});

test('a runtime without fetch is a no-op', async () => {
  const reporter = createHubPreferencesReporter({ fetchImpl: null });
  assert.deepEqual(await reporter.report({ theme: 'dark', lang: 'en' }), {
    sent: false, reason: 'no-fetch',
  });
});
