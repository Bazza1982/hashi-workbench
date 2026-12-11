import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

import {
  AgentAvatarStore,
  AgentAvatarError,
  avatarConnectionContext,
  avatarIdentityKey,
  AVATAR_ROBOT_COUNT,
} from './agent_avatar_store.js';

function tempState() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'avatar-store-'));
}

function scopeFor(connection) {
  return avatarConnectionContext(connection, connection.id).scopeId;
}

function makeConnection(id = 'connection-a', remoteUrl = 'https://workbench.example') {
  return { id, remote_url: remoteUrl, enabled: true };
}

test('a saved system and custom avatar follow verified instance identity across addresses', async () => {
  const stateDir = tempState();
  const first = avatarConnectionContext(makeConnection('route-one'), 'HASHI3');
  const store = new AgentAvatarStore({ stateDir });
  store.setSystemAvatar(first.scopeId, 'agent-a', 'robot-02');
  const webp = await sharp({ create: { width: 96, height: 96, channels: 3, background: '#559977' } }).webp().toBuffer();
  store.setCustom(first.scopeId, 'agent-b', webp);
  const restarted = new AgentAvatarStore({ stateDir });
  const changed = avatarConnectionContext(makeConnection('route-two', 'http://127.0.0.1:54321'), 'HASHI3');
  assert.equal(changed.scopeId, first.scopeId);
  assert.equal(restarted.get(changed.scopeId, 'agent-a').system_avatar_id, 'robot-02');
  assert.deepEqual(restarted.readCustom(changed.scopeId, 'agent-b'), webp);
  const other = avatarConnectionContext(makeConnection('route-two', 'http://127.0.0.1:54321'), 'HASHI4');
  assert.equal(restarted.get(other.scopeId, 'agent-a'), null);
});

test('an authenticated current route carries legacy avatars without overwriting newer preferences', async () => {
  const stateDir = tempState(), store = new AgentAvatarStore({ stateDir });
  const context = avatarConnectionContext(makeConnection('old-route'), 'HASHI3');
  store.setSystemAvatar(context.legacyScopeId, 'agent-a', 'robot-02');
  const webp = await sharp({ create: { width: 96, height: 96, channels: 3, background: '#559977' } }).webp().toBuffer();
  store.setCustom(context.legacyScopeId, 'agent-b', webp);
  store.adoptLegacyScope(context);
  const reopened = new AgentAvatarStore({ stateDir });
  assert.equal(reopened.get(context.scopeId, 'agent-a').system_avatar_id, 'robot-02');
  assert.deepEqual(reopened.readCustom(context.scopeId, 'agent-b'), webp);
  reopened.setSystemAvatar(context.scopeId, 'agent-a', 'robot-03');
  reopened.adoptLegacyScope(context);
  assert.equal(reopened.get(context.scopeId, 'agent-a').system_avatar_id, 'robot-03');
  assert.equal(reopened.get(context.legacyScopeId, 'agent-a').system_avatar_id, 'robot-02');
});

test('avatar catalogue follows the packaged Workbench UI directory', (t) => {
  const root = tempState();
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  const avatars = path.join(root, 'ui', 'avatars');
  fs.mkdirSync(avatars, { recursive:true });
  fs.writeFileSync(path.join(avatars, 'manifest.json'), JSON.stringify({
    version:2, default_pack_ids:['local'],
    packs:[{ id:'local', labels:{ en:'Local' }, avatars:[{ id:'packaged-avatar', file:'local/avatar.webp' }] }],
  }));
  const store = new AgentAvatarStore({
    stateDir:path.join(root,'state'),
    env:{ HASHI_WORKBENCH_UI_DIR:path.join(root,'ui') },
  });
  assert.deepEqual(store.catalogue().avatars.map(item => item.id), ['packaged-avatar']);
});

const CONNECTION = makeConnection();
const SCOPE = scopeFor(CONNECTION);

function agent(name, id = name) {
  return { id, name };
}

function writePackManifest(directory) {
  const manifestPath = path.join(directory, 'avatar-packs-manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify({
    version: 2,
    default_pack_ids: ['robots'],
    packs: [
      {
        id: 'robots',
        labels: { en: 'Robots' },
        avatars: [
          { id: 'robot-01', file: 'robots/robot-01.webp' },
          { id: 'robot-02', file: 'robots/robot-02.webp' },
        ],
      },
      {
        id: 'future-women',
        labels: { en: 'Future women' },
        avatars: [
          { id: 'future-women-01', file: 'future-women/future-women-01.webp' },
          { id: 'future-women-02', file: 'future-women/future-women-02.webp' },
        ],
      },
      {
        id: 'future-men',
        labels: { en: 'Future men' },
        avatars: [
          { id: 'future-men-01', file: 'future-men/future-men-01.webp' },
          { id: 'future-men-02', file: 'future-men/future-men-02.webp' },
        ],
      },
    ],
  }), 'utf8');
  return manifestPath;
}

test('avatarIdentityKey prefers id, falls back to trimmed name, and never uses displayName', () => {
  assert.equal(avatarIdentityKey({ id: 'abc', name: 'whatever' }), 'abc');
  assert.equal(avatarIdentityKey({ name: '  bar  ' }), 'bar');
  assert.equal(avatarIdentityKey({ id: '', name: '  baz ' }), 'baz');
  assert.equal(avatarIdentityKey({ displayName: 'Shown', name: 'key-name' }), 'key-name');
  assert.equal(avatarIdentityKey(null), '');
  assert.equal(avatarIdentityKey({}), '');
});

test('first 20 agents in a scope receive 20 unique robots without reuse', () => {
  const store = new AgentAvatarStore({ stateDir: tempState() });
  const assigned = [];
  for (let i = 0; i < AVATAR_ROBOT_COUNT; i += 1) {
    assigned.push(store.ensureAgent(SCOPE, agent(`agent-${i}`)).system_avatar_id);
  }
  assert.equal(new Set(assigned).size, AVATAR_ROBOT_COUNT, 'each robot appears exactly once');
  for (const id of assigned) assert.match(id, /^robot-\d+$/u);
});

test('agent 21 starts a new cycle and never repeats the previous assignment', () => {
  const store = new AgentAvatarStore({ stateDir: tempState(), random: () => 0.5 });
  const first20 = [];
  for (let i = 0; i < AVATAR_ROBOT_COUNT; i += 1) {
    first20.push(store.ensureAgent(SCOPE, agent(`agent-${i}`)).system_avatar_id);
  }
  const twentyFirst = store.ensureAgent(SCOPE, agent('agent-20')).system_avatar_id;
  assert.match(twentyFirst, /^robot-\d+$/u);
  assert.notEqual(twentyFirst, first20[first20.length - 1], 'new cycle must not start with the previous last robot');
});

test('assignment survives store reload and keeps the same robot', () => {
  const stateDir = tempState();
  const first = new AgentAvatarStore({ stateDir });
  const record = first.ensureAgent(SCOPE, agent('persist-me'));
  const second = new AgentAvatarStore({ stateDir });
  assert.deepEqual(second.ensureAgent(SCOPE, agent('persist-me')), record);
});

test('same agent key in two scopes does not collide', () => {
  const store = new AgentAvatarStore({ stateDir: tempState() });
  const scopeB = scopeFor(makeConnection('connection-b', 'https://other.example'));
  store.ensureAgent(SCOPE, agent('shared-key'));
  store.ensureAgent(scopeB, agent('shared-key'));
  store.setMode(SCOPE, 'shared-key', 'none');
  assert.equal(store.get(SCOPE, 'shared-key').mode, 'none');
  assert.equal(store.get(scopeB, 'shared-key').mode, 'auto');
});

test('display-name changes keep the robot; id keeps it stable across name changes', () => {
  const store = new AgentAvatarStore({ stateDir: tempState() });
  const original = store.ensureAgent(SCOPE, { id: 'stable-id', name: 'Old Name', displayName: 'Old Label' });
  const renamed = store.ensureAgent(SCOPE, { id: 'stable-id', name: 'New Name', displayName: 'New Label' });
  assert.equal(renamed.system_avatar_id, original.system_avatar_id);
});

test('reset-to-robot returns to the assigned robot and clears custom', () => {
  const store = new AgentAvatarStore({ stateDir: tempState(), now: () => 123456 });
  const key = 'reset-agent';
  const assigned = store.ensureAgent(SCOPE, key);
  store.setCustom(SCOPE, key, Buffer.from([1, 2, 3, 4]));
  const custom = store.get(SCOPE, key);
  assert.equal(custom.mode, 'custom');
  assert.equal(custom.custom_revision, 123456);
  assert.ok(store.customExists(SCOPE, key));
  const reset = store.setMode(SCOPE, key, 'auto');
  assert.equal(reset.mode, 'auto');
  assert.equal(reset.system_avatar_id, assigned.system_avatar_id);
  assert.equal(reset.custom_revision, null);
  assert.equal(store.customExists(SCOPE, key), false);
});

test('four modes round-trip through the store', () => {
  const store = new AgentAvatarStore({ stateDir: tempState() });
  const key = 'modes-agent';
  store.ensureAgent(SCOPE, key);
  assert.equal(store.setMode(SCOPE, key, 'initials').mode, 'initials');
  assert.equal(store.setMode(SCOPE, key, 'none').mode, 'none');
  assert.equal(store.setMode(SCOPE, key, 'auto').mode, 'auto');
  assert.throws(() => store.setMode(SCOPE, key, 'custom'), AgentAvatarError);
  assert.throws(() => store.setMode(SCOPE, key, 'bogus'), AgentAvatarError);
});

test('custom files are stored under a hashed path, not the raw identity', () => {
  const store = new AgentAvatarStore({ stateDir: tempState() });
  const filePath = store.customFilePath(SCOPE, 'tricky-agent');
  assert.ok(filePath.includes(path.join('custom', '')), 'custom path lives under the custom root');
  assert.ok(!filePath.includes('tricky'), 'raw identity never appears in the filesystem path');
});

test('corrupt preference file fails safely without being overwritten', () => {
  const stateDir = tempState();
  const store = new AgentAvatarStore({ stateDir });
  const filePath = store.filePath;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, '{ not valid json', 'utf8');
  assert.throws(() => store.ensureAgent(SCOPE, 'x'), AgentAvatarError);
  assert.equal(fs.readFileSync(filePath, 'utf8'), '{ not valid json', 'corrupt file is preserved read-only');
});

test('manifest is authoritative and contains exactly the robot pool', () => {
  const store = new AgentAvatarStore({ stateDir: tempState() });
  const ids = store.manifestIds();
  assert.equal(ids.length, AVATAR_ROBOT_COUNT);
  assert.equal(new Set(ids).size, AVATAR_ROBOT_COUNT);
});

test('every bundled pack asset listed by the manifest is a 96px WebP file', async () => {
  const assetRoot = path.resolve('public', 'avatars');
  const manifest = JSON.parse(fs.readFileSync(path.join(assetRoot, 'manifest.json'), 'utf8'));
  for (const pack of manifest.packs) {
    for (const avatar of pack.avatars) {
      const filePath = path.join(assetRoot, ...avatar.file.split('/'));
      assert.equal(fs.existsSync(filePath), true, `${avatar.id} must be present`);
      const metadata = await sharp(filePath).metadata();
      assert.equal(metadata.format, 'webp', `${avatar.id} must be WebP`);
      assert.equal(metadata.width, 96, `${avatar.id} must be 96px wide`);
      assert.equal(metadata.height, 96, `${avatar.id} must be 96px high`);
    }
  }
});

test('bundled catalogue retains published compatibility packs and recovered supplied packs', () => {
  const manifest = JSON.parse(fs.readFileSync(path.resolve('public', 'avatars', 'manifest.json'), 'utf8'));
  const counts = Object.fromEntries(manifest.packs.map((pack) => [pack.id, pack.avatars.length]));
  assert.deepEqual(counts, {
    robots: 20,
    'future-women': 25,
    'future-men': 20,
  });
});

test('enabled packs make automatic assignment evenly interleave the selected packs', () => {
  const stateDir = tempState();
  const store = new AgentAvatarStore({ stateDir, manifestPath: writePackManifest(stateDir), random: () => 0.5 });
  const catalogue = store.catalogue();
  assert.deepEqual(catalogue.packs.map((pack) => pack.id), ['robots', 'future-women', 'future-men']);
  assert.deepEqual(store.getEnabledPacks(SCOPE), ['robots']);

  store.setEnabledPacks(SCOPE, ['future-women', 'future-men']);
  const first = store.ensureAgent(SCOPE, 'mix-one');
  const second = store.ensureAgent(SCOPE, 'mix-two');
  const packFor = (id) => catalogue.avatars.find((avatar) => avatar.id === id)?.pack_id;

  assert.notEqual(packFor(first.system_avatar_id), packFor(second.system_avatar_id));
  assert.deepEqual(new Set([packFor(first.system_avatar_id), packFor(second.system_avatar_id)]), new Set(['future-women', 'future-men']));
});

test('a manual system-avatar choice survives until the agent explicitly returns to its automatic avatar', () => {
  const stateDir = tempState();
  const store = new AgentAvatarStore({ stateDir, manifestPath: writePackManifest(stateDir) });
  const automatic = store.ensureAgent(SCOPE, 'manual-choice');

  const selected = store.setSystemAvatar(SCOPE, 'manual-choice', 'future-women-01');
  assert.equal(selected.mode, 'system');
  assert.equal(selected.system_avatar_id, 'future-women-01');

  const restored = store.setMode(SCOPE, 'manual-choice', 'auto');
  assert.equal(restored.mode, 'auto');
  assert.equal(restored.system_avatar_id, automatic.system_avatar_id);
});

test('a v1 robot preference migrates to v2 without changing its visible avatar or default pool', () => {
  const stateDir = tempState();
  const manifestPath = writePackManifest(stateDir);
  const filePath = path.join(stateDir, 'avatars', 'preferences.json');
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify({
    version: 1,
    scopes: {
      [SCOPE]: {
        cycle: { order: ['robot-01', 'robot-02'], cursor: 1, last_assigned: 'robot-01' },
        agents: {
          legacy: { mode: 'auto', system_avatar_id: 'robot-01', custom_revision: null },
        },
      },
    },
  }), 'utf8');

  const store = new AgentAvatarStore({ stateDir, filePath, manifestPath });
  const legacy = store.get(SCOPE, 'legacy');
  assert.equal(legacy.mode, 'auto');
  assert.equal(legacy.system_avatar_id, 'robot-01');
  assert.deepEqual(store.getEnabledPacks(SCOPE), ['robots']);
  assert.equal(JSON.parse(fs.readFileSync(filePath, 'utf8')).version, 2);
});

test('retired catalogue entries are repaired without poisoning valid scopes or display modes', () => {
  const stateDir = tempState();
  const manifestPath = writePackManifest(stateDir);
  const filePath = path.join(stateDir, 'avatars', 'preferences.json');
  const retiredScope = scopeFor(makeConnection('retired-connection', 'https://retired.example'));
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify({
    version: 2,
    scopes: {
      [SCOPE]: {
        cycle: { order: ['robot-01', 'robot-02'], cursor: 1, last_assigned: 'robot-01' },
        enabled_pack_ids: ['robots'],
        agents: {
          kept: { mode: 'auto', automatic_avatar_id: 'robot-02', selected_avatar_id: null, custom_revision: null },
        },
      },
      [retiredScope]: {
        cycle: { order: ['retired-01', 'retired-02'], cursor: 2, last_assigned: 'retired-02' },
        enabled_pack_ids: ['retired-pack'],
        agents: {
          automatic: { mode: 'auto', automatic_avatar_id: 'retired-01', selected_avatar_id: null, custom_revision: null },
          hidden: { mode: 'none', automatic_avatar_id: 'retired-02', selected_avatar_id: null, custom_revision: null },
          manual: { mode: 'system', automatic_avatar_id: 'retired-01', selected_avatar_id: 'retired-02', custom_revision: null },
          custom: { mode: 'custom', automatic_avatar_id: 'retired-02', selected_avatar_id: null, custom_revision: 42 },
        },
      },
    },
  }), 'utf8');

  const store = new AgentAvatarStore({ stateDir, filePath, manifestPath });
  assert.equal(store.get(SCOPE, 'kept').system_avatar_id, 'robot-02', 'a separate valid scope remains unchanged');
  assert.deepEqual(store.getEnabledPacks(retiredScope), ['robots']);
  assert.match(store.get(retiredScope, 'automatic').system_avatar_id, /^robot-0[12]$/u);
  assert.equal(store.get(retiredScope, 'hidden').mode, 'none', 'a hidden preference remains hidden');
  assert.equal(store.get(retiredScope, 'manual').mode, 'system', 'an explicit bundled-avatar mode remains explicit');
  assert.deepEqual(
    { mode: store.get(retiredScope, 'custom').mode, revision: store.get(retiredScope, 'custom').custom_revision },
    { mode: 'custom', revision: 42 },
    'a custom-photo preference and its revision remain intact',
  );

  const repaired = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  assert.doesNotMatch(JSON.stringify(repaired.scopes[retiredScope]), /retired-/u);
});

test('catalogue repair preserves every still-valid pool and avatar choice', () => {
  const stateDir = tempState();
  const manifestPath = writePackManifest(stateDir);
  const filePath = path.join(stateDir, 'avatars', 'preferences.json');
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify({
    version: 2,
    scopes: {
      [SCOPE]: {
        cycle: { order: ['future-women-01', 'retired-01'], cursor: 1, last_assigned: 'retired-01' },
        enabled_pack_ids: ['future-women', 'retired-pack'],
        agents: {
          automatic: { mode: 'auto', automatic_avatar_id: 'future-women-01', selected_avatar_id: null, custom_revision: null },
          manual: { mode: 'system', automatic_avatar_id: 'robot-01', selected_avatar_id: 'future-men-02', custom_revision: null },
        },
      },
    },
  }), 'utf8');

  const store = new AgentAvatarStore({ stateDir, filePath, manifestPath });
  assert.deepEqual(store.getEnabledPacks(SCOPE), ['future-women']);
  assert.equal(store.get(SCOPE, 'automatic').system_avatar_id, 'future-women-01');
  assert.equal(store.get(SCOPE, 'manual').system_avatar_id, 'future-men-02');
});

test('reshuffling automatic avatars leaves a manually selected system avatar untouched', () => {
  const stateDir = tempState();
  const store = new AgentAvatarStore({ stateDir, manifestPath: writePackManifest(stateDir), random: () => 0.5 });
  store.setEnabledPacks(SCOPE, ['future-women', 'future-men']);
  store.ensureAgent(SCOPE, 'automatic-one');
  store.setSystemAvatar(SCOPE, 'manual-one', 'future-women-01');

  const updated = store.reshuffleAutomatic(SCOPE);
  assert.ok(updated['automatic-one']);
  assert.equal(updated['manual-one'], undefined);
  assert.equal(store.get(SCOPE, 'manual-one').system_avatar_id, 'future-women-01');
});

// --- user (non-bundled) avatar packs -----------------------------------------
// Two homes: bundled packs live in public/avatars, user packs in the state
// directory. Listing is "file exists + .webp name" on purpose: no decoder, no
// cache, nothing extra to scan.

function writeUserPack(stateDir, id, avatars, { labels = { en: 'Mine' }, files = [] } = {}) {
  const directory = path.join(stateDir, 'avatars', 'packs', id);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({
    version: 2,
    id,
    labels,
    avatars,
  }));
  for (const file of files) fs.writeFileSync(path.join(directory, file), Buffer.from('RIFF0000WEBP'));
  return directory;
}

test('a user pack is a separate catalogue source and never shadows a bundled pack', () => {
  const stateDir = tempState();
  const manifestPath = writePackManifest(stateDir);
  writeUserPack(stateDir, 'mine', [
    { id: 'mine-01', file: 'mine-01.webp' },
    { id: 'robot-01', file: 'robot-02.webp' },
  ], { files: ['mine-01.webp', 'robot-02.webp'] });
  // A user directory may not take a bundled pack id either.
  writeUserPack(stateDir, 'robots', [{ id: 'mine-02', file: 'mine-02.webp' }], { files: ['mine-02.webp'] });
  const store = new AgentAvatarStore({ stateDir, manifestPath });
  const catalogue = store.catalogue();
  assert.deepEqual(catalogue.packs.map((pack) => pack.id), ['robots', 'future-women', 'future-men', 'mine']);
  const mine = catalogue.packs.find((pack) => pack.id === 'mine');
  assert.equal(mine.source, 'user');
  assert.deepEqual(mine.avatars.map((avatar) => avatar.id), ['mine-01']);
  assert.equal(mine.avatars[0].url, '/api/user-avatars/mine/mine-01.webp');
  // Bundled packs keep their own source and their own avatars untouched.
  assert.equal(catalogue.packs[0].source, 'system');
  assert.equal(catalogue.packs[0].avatars[0].source, 'system');
});

test('without user packs the catalogue is exactly the bundled one', () => {
  const stateDir = tempState();
  const manifestPath = writePackManifest(stateDir);
  const catalogue = new AgentAvatarStore({ stateDir, manifestPath }).catalogue();
  assert.ok(catalogue.packs.every((pack) => pack.source === 'system'));
  assert.equal(catalogue.packs.length, 3);
});

test('a listed image that is not on disk never becomes a selectable avatar', () => {
  const stateDir = tempState();
  const manifestPath = writePackManifest(stateDir);
  writeUserPack(stateDir, 'mine', [
    { id: 'mine-01', file: 'mine-01.webp' },
    { id: 'mine-02', file: 'missing.webp' },
  ], { files: ['mine-01.webp'] });
  const store = new AgentAvatarStore({ stateDir, manifestPath });
  const ids = store.catalogue().avatars.map((avatar) => avatar.id);
  assert.ok(ids.includes('mine-01'));
  assert.ok(!ids.includes('mine-02'));
});

test('a broken user pack is skipped and never takes the bundled catalogue down', () => {
  const stateDir = tempState();
  const manifestPath = writePackManifest(stateDir);
  const broken = path.join(stateDir, 'avatars', 'packs', 'broken');
  fs.mkdirSync(broken, { recursive: true });
  fs.writeFileSync(path.join(broken, 'manifest.json'), '{not json');
  writeUserPack(stateDir, 'mine', [{ id: 'mine-01', file: 'mine-01.webp' }], { files: ['mine-01.webp'] });
  const catalogue = new AgentAvatarStore({ stateDir, manifestPath }).catalogue();
  assert.deepEqual(catalogue.packs.map((pack) => pack.id).slice(-1), ['mine']);
  assert.equal(catalogue.packs.length, 4);
});

test('a removed user pack repairs the saved choice instead of leaving a dead avatar', () => {
  const stateDir = tempState();
  const manifestPath = writePackManifest(stateDir);
  const packDir = writeUserPack(stateDir, 'mine', [{ id: 'mine-01', file: 'mine-01.webp' }], { files: ['mine-01.webp'] });
  const store = new AgentAvatarStore({ stateDir, manifestPath });
  const scope = avatarConnectionContext(makeConnection(), 'HASHI3').scopeId;
  store.setEnabledPacks(scope, ['robots', 'mine']);
  store.setSystemAvatar(scope, 'agent-a', 'mine-01');
  assert.equal(store.get(scope, 'agent-a').system_avatar_id, 'mine-01');
  fs.rmSync(packDir, { recursive: true, force: true });
  const reopened = new AgentAvatarStore({ stateDir, manifestPath });
  const record = reopened.get(scope, 'agent-a');
  assert.notEqual(record.system_avatar_id, 'mine-01');
  assert.ok(reopened.catalogue().avatars.some((avatar) => avatar.id === record.system_avatar_id));
});

test('user pack files are served one catalogue entry at a time, never the folder', () => {
  const stateDir = tempState();
  const manifestPath = writePackManifest(stateDir);
  const packDir = writeUserPack(stateDir, 'mine', [{ id: 'mine-01', file: 'mine-01.webp' }], { files: ['mine-01.webp'] });
  fs.writeFileSync(path.join(packDir, 'notes.txt'), 'private');
  const store = new AgentAvatarStore({ stateDir, manifestPath });
  assert.deepEqual(store.userAvatarAsset('mine', 'mine-01.webp'), Buffer.from('RIFF0000WEBP'));
  assert.equal(store.userAvatarAsset('mine', 'notes.txt'), null);
  assert.equal(store.userAvatarAsset('mine', '..%2Frobots%2Frobot-01.webp'), null);
  assert.equal(store.userAvatarAsset('robots', 'robots/robot-01.webp'), null);
  assert.equal(store.userAvatarAsset('nope', 'mine-01.webp'), null);
});

test('a link inside a user pack is not a plain image file', (t) => {
  const stateDir = tempState();
  const manifestPath = writePackManifest(stateDir);
  const packDir = writeUserPack(stateDir, 'mine', [{ id: 'mine-01', file: 'mine-01.webp' }]);
  const outside = path.join(stateDir, 'outside');
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'secret.webp'), Buffer.from('RIFF0000WEBP'));
  try {
    fs.symlinkSync(path.join(outside, 'secret.webp'), path.join(packDir, 'mine-01.webp'));
  } catch (error) {
    if (error.code === 'EPERM' || error.code === 'EACCES' || error.code === 'ENOSYS') {
      t.skip('this machine does not allow a link inside a test directory');
      return;
    }
    throw error;
  }
  const store = new AgentAvatarStore({ stateDir, manifestPath });
  assert.equal(store.catalogue().packs.some((pack) => pack.id === 'mine'), false);
  assert.equal(store.userAvatarAsset('mine', 'mine-01.webp'), null);
});

test('a read that resolves outside the pack folder is refused', () => {
  const stateDir = tempState();
  const manifestPath = writePackManifest(stateDir);
  const packDir = writeUserPack(stateDir, 'mine', [{ id: 'mine-01', file: 'mine-01.webp' }], { files: ['mine-01.webp'] });
  const outside = path.join(stateDir, 'outside');
  fs.mkdirSync(outside, { recursive: true });
  const secret = path.join(outside, 'secret.webp');
  fs.writeFileSync(secret, Buffer.from('SECRET-SHOULD-NOT-LEAVE'));
  const assetPath = path.resolve(path.join(packDir, 'mine-01.webp'));
  // Same name, same folder, and the plain-file check still says "file": only
  // the resolved path shows that the bytes live somewhere else.
  const io = {
    ...fs,
    realpathSync: (target) => (path.resolve(String(target)) === assetPath ? secret : fs.realpathSync(target)),
  };
  const store = new AgentAvatarStore({ stateDir, manifestPath, io });
  assert.equal(store.userAvatarAsset('mine', 'mine-01.webp'), null);
});

test('a new install offers exactly the three bundled packs', () => {
  const stateDir = tempState();
  const store = new AgentAvatarStore({ stateDir });
  const catalogue = store.catalogue();
  const bundled = catalogue.packs.filter((pack) => pack.source === 'system').map((pack) => pack.id);
  assert.deepEqual(bundled, ['robots', 'future-women', 'future-men']);
  assert.deepEqual(store.manifest().defaultPackIds, ['robots']);
});

test('stale pack ids in saved state fall back to robots instead of failing', () => {
  const stateDir = tempState();
  const store = new AgentAvatarStore({ stateDir });
  store.setEnabledPacks(SCOPE, ['robots']);
  const statePath = store.filePath;
  const saved = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const scope = saved.scopes[Object.keys(saved.scopes)[0]];
  scope.enabled_pack_ids = ['anime-women', 'robots'];
  fs.writeFileSync(statePath, JSON.stringify(saved));
  store.ensureAgent(SCOPE, 'stale-check');
  const rewritten = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const rewrittenScope = rewritten.scopes[Object.keys(rewritten.scopes)[0]];
  assert.deepEqual(rewrittenScope.enabled_pack_ids, ['robots']);
});

test('user avatar packs are created, extended and deleted', () => {
  const stateDir = tempState();
  const store = new AgentAvatarStore({ stateDir });
  const webp = Buffer.from('RIFFxxxxWEBPVP8 ', 'binary');
  const pack = store.createUserPack('Office crew', webp);
  assert.match(pack.id, /^user-office-crew/);
  assert.equal(pack.source, 'user');
  assert.equal(pack.avatars.length, 1);

  const avatar = store.addUserPackAvatar(pack.id, webp);
  assert.equal(avatar.pack_id, pack.id);
  const grown = store.manifest().packById.get(pack.id);
  assert.equal(grown.avatars.length, 2);

  store.deleteUserPackAvatar(pack.id, avatar.id);
  assert.equal(store.manifest().packById.get(pack.id).avatars.length, 1);
  store.deleteUserPack(pack.id);
  assert.equal(store.manifest().packById.get(pack.id), undefined);
});

test('bundled packs are read-only and the last image takes the pack with it', () => {
  const stateDir = tempState();
  const store = new AgentAvatarStore({ stateDir });
  const webp = Buffer.from('RIFFxxxxWEBPVP8 ', 'binary');
  assert.throws(() => store.deleteUserPack('robots'), (error) => error.code === 'avatar_pack_readonly');
  const pack = store.createUserPack('Solo', webp);
  const only = store.manifest().packById.get(pack.id).avatars[0];
  store.deleteUserPackAvatar(pack.id, only.id);
  assert.equal(store.manifest().packById.get(pack.id), undefined);
});
