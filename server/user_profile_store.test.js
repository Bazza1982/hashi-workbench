import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

import { AgentAvatarStore } from './agent_avatar_store.js';
import { UserProfileStore } from './user_profile_store.js';

const catalogue = {
  avatars: [
    { id: 'robot-01', pack_id: 'robots', url: '/avatars/robots/robot-01.webp' },
    { id: 'future-women-01', pack_id: 'future-women', url: '/avatars/future-women/future-women-01.webp' },
  ],
};

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-user-profile-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return new UserProfileStore({ stateDir: root, avatarStore: { catalogue: () => catalogue } });
}

test('new profile is display-safe and does not write until the first change', (t) => {
  const store = setup(t);
  assert.deepEqual(store.get(), {
    schema_version: 1,
    revision: 0,
    display_name: '',
    avatar: { mode: 'initials', system_avatar_id: null, system_avatar_url: null, custom_revision: null },
  });
  assert.equal(fs.existsSync(store.filePath), false);
});

test('display name and bundled avatar save with compare-and-swap revision', (t) => {
  const store = setup(t);
  const first = store.put({ expected_revision: 0, display_name: '  Barry  ' });
  assert.equal(first.revision, 1);
  const second = store.put({ expected_revision: 1, avatar: { mode: 'system', system_avatar_id: 'future-women-01' } });
  assert.equal(second.revision, 2);
  assert.equal(second.display_name, 'Barry');
  assert.equal(second.avatar.system_avatar_url, '/avatars/future-women/future-women-01.webp');
  assert.throws(() => store.put({ expected_revision: 1, display_name: 'stale' }), { code: 'profile_revision_conflict' });
  assert.deepEqual(new UserProfileStore({ filePath: store.filePath, avatarStore: { catalogue: () => catalogue } }).get(), second);
});

test('invalid bundled avatar and control characters never publish a partial change', (t) => {
  const store = setup(t);
  assert.throws(() => store.put({ expected_revision: 0, avatar: { mode: 'system', system_avatar_id: 'missing' } }), { code: 'profile_avatar_invalid' });
  assert.throws(() => store.put({ expected_revision: 0, display_name: 'bad\nname' }), { code: 'profile_display_name_invalid' });
  assert.equal(fs.existsSync(store.filePath), false);
});

test('custom photo is revision-addressed and old clients cannot read it after a mode change', (t) => {
  const store = setup(t);
  const custom = store.setCustom(Buffer.from('webp-fixture'), 0);
  assert.equal(custom.revision, 1);
  assert.equal(custom.avatar.mode, 'custom');
  assert.deepEqual(store.readCustom(1), Buffer.from('webp-fixture'));
  const initials = store.put({ expected_revision: 1, avatar: { mode: 'initials' } });
  assert.equal(initials.revision, 2);
  assert.equal(store.readCustom(1), null);
});

test('a user pack avatar whose image is missing cannot be saved to the profile', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-user-profile-packs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // A bundled manifest is still required, so the store can build a catalogue.
  const bundled = path.join(root, 'public', 'avatars');
  fs.mkdirSync(bundled, { recursive: true });
  fs.writeFileSync(path.join(bundled, 'manifest.json'), JSON.stringify({
    version: 2,
    packs: [{ id: 'robots', labels: { en: 'Robots' }, avatars: [{ id: 'robot-01', file: 'robots/robot-01.webp' }] }],
    default_pack_ids: ['robots'],
  }), 'utf8');
  // The pack directory and its manifest are complete; only the image is absent.
  const packDir = path.join(root, 'avatars', 'packs', 'my-portraits');
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(path.join(packDir, 'manifest.json'), JSON.stringify({
    version: 2, id: 'my-portraits', labels: { en: 'My portraits' },
    avatars: [{ id: 'my-portrait-01', file: 'portrait-01.webp' }],
  }), 'utf8');

  const avatarStore = new AgentAvatarStore({ stateDir: root, manifestPath: path.join(bundled, 'manifest.json') });
  assert.equal(avatarStore.catalogue().avatars.some((avatar) => avatar.id === 'my-portrait-01'), false);
  const store = new UserProfileStore({ stateDir: root, avatarStore });
  assert.throws(() => store.put({ expected_revision: 0, avatar: { mode: 'system', system_avatar_id: 'my-portrait-01' } }),
    { code: 'profile_avatar_invalid' });
  assert.equal(store.get().revision, 0);

  // With a real image in place the same id is a real choice again.
  const realWebp = await sharp({ create: { width: 96, height: 96, channels: 3, background: '#559977' } })
    .webp().toBuffer();
  fs.writeFileSync(path.join(packDir, 'portrait-01.webp'), realWebp);
  const saved = store.put({ expected_revision: 0, avatar: { mode: 'system', system_avatar_id: 'my-portrait-01' } });
  assert.equal(saved.revision, 1);
  assert.equal(saved.avatar.system_avatar_id, 'my-portrait-01');
});
