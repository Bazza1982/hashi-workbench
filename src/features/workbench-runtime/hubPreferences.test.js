import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HUB_PREFERENCES_PATH,
  createHubPreferencesReporter,
  hubLanguageFor,
  hubPreferencePatchFrom,
} from './hubPreferences.js';

function recorder(status) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return { status };
  };
  return { calls, fetchImpl };
}

test('a theme-only change reports the theme alone', () => {
  assert.deepEqual(
    hubPreferencePatchFrom({ theme: 'teams', language: 'en' }, { theme: 'win32', language: 'en' }),
    { theme: 'win32' },
  );
});

test('a language-only change reports the hub language alone', () => {
  assert.deepEqual(
    hubPreferencePatchFrom({ theme: 'teams', language: 'en' }, { theme: 'teams', language: 'zh-CN' }),
    { lang: 'zh' },
  );
});

test('both fields changing reports both', () => {
  assert.deepEqual(
    hubPreferencePatchFrom({ theme: 'teams', language: 'en' }, { theme: 'nintendo', language: 'zh-CN' }),
    { theme: 'nintendo', lang: 'zh' },
  );
});

test('an unchanged pair reports nothing at all', () => {
  assert.equal(
    hubPreferencePatchFrom({ theme: 'teams', language: 'en' }, { theme: 'teams', language: 'en' }),
    null,
  );
});

test('a language the hub cannot express never rides along with a theme change', () => {
  assert.deepEqual(
    hubPreferencePatchFrom({ theme: 'teams', language: 'en' }, { theme: 'win32', language: 'ja' }),
    { theme: 'win32' },
  );
  assert.equal(
    hubPreferencePatchFrom({ theme: 'teams', language: 'en' }, { theme: 'teams', language: 'ja' }),
    null,
  );
});

test('the hub language domain is zh and en only', () => {
  assert.equal(hubLanguageFor('en'), 'en');
  assert.equal(hubLanguageFor('zh-CN'), 'zh');
  assert.equal(hubLanguageFor('zh-TW'), 'zh');
  for (const language of ['ja', 'ko', 'ru', 'ar', 'de', 'fr', '', null]) {
    assert.equal(hubLanguageFor(language), null, String(language));
  }
});

test('the reporter posts only the changed fields to the hub path', async () => {
  const { calls, fetchImpl } = recorder(200);
  const reporter = createHubPreferencesReporter({ fetchImpl });
  const result = await reporter.report(hubPreferencePatchFrom(
    { theme: 'teams', language: 'en' },
    { theme: 'win32', language: 'en' },
  ));
  assert.equal(result.sent, true);
  assert.equal(result.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, HUB_PREFERENCES_PATH);
  assert.deepEqual(calls[0].body, { theme: 'win32' });
});

test('reporting nothing sends nothing', async () => {
  const { calls, fetchImpl } = recorder(200);
  const reporter = createHubPreferencesReporter({ fetchImpl });
  const result = await reporter.report(hubPreferencePatchFrom(
    { theme: 'teams', language: 'en' },
    { theme: 'teams', language: 'en' },
  ));
  assert.deepEqual(result, { sent: false, reason: 'no-change' });
  assert.equal(calls.length, 0);
});

test('a hub answering 404 stops the reporter for the rest of the session', async () => {
  const { calls, fetchImpl } = recorder(404);
  const reporter = createHubPreferencesReporter({ fetchImpl });
  assert.deepEqual(await reporter.report({ theme: 'win32' }), { sent: false, reason: 'not-a-hub' });
  assert.equal(reporter.stopped, true);
  assert.deepEqual(await reporter.report({ theme: 'teams' }), { sent: false, reason: 'stopped' });
  assert.equal(calls.length, 1);
});

test('an unreachable hub stays silent and retries on the next change', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    throw new Error('offline');
  };
  const reporter = createHubPreferencesReporter({ fetchImpl });
  assert.deepEqual(await reporter.report({ theme: 'win32' }), { sent: false, reason: 'unreachable' });
  assert.equal(reporter.stopped, false);
  await reporter.report({ theme: 'teams' });
  assert.equal(calls, 2);
});

test('a runtime without fetch is a no-op', async () => {
  const reporter = createHubPreferencesReporter({ fetchImpl: null });
  assert.deepEqual(await reporter.report({ theme: 'dark', lang: 'en' }), {
    sent: false, reason: 'no-fetch',
  });
});

test('the controller reports a delta, never the whole pair', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('./useWorkbenchController.js', import.meta.url), 'utf8');
  assert.match(source, /hubPreferencePatchFrom\(previous, \{ theme, language \}\)/,
    'the change is diffed against the previous pair');
  assert.match(source, /report\(patch\)/, 'the delta is what travels');
  assert.ok(!/report\(\{ theme, lang: language \}\)/.test(source),
    'the whole pair is never shipped again');
});
