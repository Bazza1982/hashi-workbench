import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_DEMO_PROFILE, getDemoText, normalizeDemoProfile } from './demoText.js';
import { loadDemoProfile } from './demoProfileClient.js';

test('a Site Profile keeps HASHI Demo as the default and overlays presentation copy', () => {
  assert.equal(DEFAULT_DEMO_PROFILE.id, 'hashi-demo');
  assert.equal(getDemoText('zh-CN', DEFAULT_DEMO_PROFILE).welcome, '您好，想了解些什么？');

  const profile = normalizeDemoProfile({
    version: 1,
    id: 'barry-li-q-and-a',
    brand: { primary: 'Barry Li', accent: 'Q&A' },
    copy: {
      en: { title: 'Barry Li Q&A', welcome: 'How can I help?', assistant: 'Barry Li Q&A' },
      'zh-CN': { welcome: '想了解 Barry 的研究吗？' },
    },
  });

  assert.deepEqual(profile.brand, { primary: 'Barry Li', accent: 'Q&A' });
  assert.equal(getDemoText('en', profile).title, 'Barry Li Q&A');
  assert.equal(getDemoText('zh-CN', profile).welcome, '想了解 Barry 的研究吗？');
  assert.equal(getDemoText('ja', profile).title, 'Barry Li Q&A');
  assert.equal(getDemoText('zh-CN', profile).send, '发送');
});

test('invalid Site Profile fields fail closed', () => {
  assert.throws(() => normalizeDemoProfile({ version: 2 }), /Invalid Demo Profile/);
  assert.throws(() => normalizeDemoProfile({ version: 1, id: '../private' }), /Invalid Demo Profile/);
  assert.throws(() => normalizeDemoProfile({ version: 1, unknown: true }), /Invalid Demo Profile/);
  assert.throws(() => normalizeDemoProfile({
    version: 1,
    copy: { en: { unknown_copy_key: 'private' } },
  }), /Invalid Demo Profile/);
});

test('an unavailable or invalid Profile response safely uses the default Profile', async () => {
  assert.equal(await loadDemoProfile(async () => new Response('', { status: 404 })), DEFAULT_DEMO_PROFILE);
  assert.equal(await loadDemoProfile(async () => Response.json({ version: 2 })), DEFAULT_DEMO_PROFILE);
  assert.equal(await loadDemoProfile(async () => { throw new Error('offline'); }), DEFAULT_DEMO_PROFILE);
});
