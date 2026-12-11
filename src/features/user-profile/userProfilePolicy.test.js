import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeAvatarCatalogue, normalizeUserProfile } from './userProfilePolicy.js';

test('the profile catalogue keeps user packs apart from bundled ones', () => {
  const catalogue = normalizeAvatarCatalogue({
    version: 2,
    packs: [
      { id: 'robots', labels: { en: 'Robots' }, avatars: [{ id: 'robot-01', file: 'robots/robot-01.webp' }] },
      {
        id: 'mine',
        labels: { en: 'My packs' },
        source: 'user',
        avatars: [{ id: 'mine-01', url: '/api/user-avatars/mine/mine-01.webp' }],
      },
    ],
  });
  assert.deepEqual(catalogue.packs.map((pack) => `${pack.id}:${pack.source}`), ['robots:system', 'mine:user']);
  assert.equal(catalogue.packs[1].avatars[0].url, '/api/user-avatars/mine/mine-01.webp');
});

test('an avatar url from anywhere else is not offered', () => {
  const catalogue = normalizeAvatarCatalogue({
    version: 2,
    packs: [{
      id: 'mine',
      source: 'user',
      avatars: [
        { id: 'ok', url: '/api/user-avatars/mine/ok.webp' },
        { id: 'outside', url: '/api/other/thing.webp' },
        { id: 'remote', url: 'https://example.com/a.webp' },
      ],
    }],
  });
  assert.deepEqual(catalogue.packs[0].avatars.map((avatar) => avatar.id), ['ok']);
});

test('a saved user pack avatar keeps its image url after a reload', () => {
  const profile = normalizeUserProfile({
    schema_version: 1,
    revision: 4,
    display_name: 'Yun',
    avatar: {
      mode: 'system',
      system_avatar_id: 'mine-02',
      system_avatar_url: '/api/user-avatars/mine/mine-02.webp',
      custom_revision: null,
    },
  });
  assert.equal(profile.avatar.mode, 'system');
  assert.equal(profile.avatar.system_avatar_url, '/api/user-avatars/mine/mine-02.webp');
});

test('a bundled avatar url still survives normalisation', () => {
  const profile = normalizeUserProfile({
    schema_version: 1,
    revision: 1,
    display_name: '',
    avatar: { mode: 'system', system_avatar_id: 'robot-01', system_avatar_url: '/avatars/robots/robot-01.webp' },
  });
  assert.equal(profile.avatar.system_avatar_url, '/avatars/robots/robot-01.webp');
});

test('a url outside the two known roots is dropped, not rendered', () => {
  const profile = normalizeUserProfile({
    schema_version: 1,
    revision: 1,
    display_name: '',
    avatar: { mode: 'system', system_avatar_id: 'robot-01', system_avatar_url: 'https://example.com/x.webp' },
  });
  assert.equal(profile.avatar.system_avatar_url, null);
});
