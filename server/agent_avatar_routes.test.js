import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

import { AgentAvatarStore, avatarConnectionContext } from './agent_avatar_store.js';
import { createAgentAvatarRouter, createUserAvatarAssetRouter } from './agent_avatar_routes.js';
import { fingerprintText } from '../shared/chat_draft_contract.js';

const CONNECTION = { id: 'connection-a', enabled: true, remote_url: 'https://workbench.example' };
const ENDPOINT_FINGERPRINT = fingerprintText('https://workbench.example');

function connectionHeaders() {
  return {
    'X-Workbench-Connection-Id': CONNECTION.id,
    'X-Workbench-Connection-Scope': ENDPOINT_FINGERPRINT,
  };
}

function tempState() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'avatar-routes-'));
}

async function listen(t, app) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

function router() {
  const store = new AgentAvatarStore({ stateDir: tempState(), now: () => 777777 });
  return { store, router: createAgentAvatarRouter({ store, getConnection: () => CONNECTION,
    getInstanceIdentity: () => 'HASHI3', debugLog: { record: () => {} } }) };
}

async function app(t) {
  const { store, router: avatarRouter } = router();
  const app = express();
  app.use(express.json({ limit: '64mb' }));
  app.use('/api', avatarRouter);
  return { base: await listen(t, app), store };
}

async function makeImage(format) {
  const image = sharp({ create: { width: 200, height: 100, channels: 3, background: { r: 210, g: 60, b: 60 } } });
  if (format === 'png') return image.png().toBuffer();
  if (format === 'jpeg') return image.jpeg().toBuffer();
  return image.webp().toBuffer();
}

function uploadBody(bytes, type, filename) {
  const form = new FormData();
  form.append('avatar', new Blob([bytes], { type }), filename);
  return form;
}

test('GET /api/agent-avatars returns the scoped state map', async (t) => {
  const { base, store } = await app(t);
  const connection = avatarContext();
  store.ensureAgent(connection.scopeId, 'agent-a');
  const res = await fetch(`${base}/api/agent-avatars`, { headers: connectionHeaders() });
  assert.equal(res.status, 200);
  const payload = await res.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.avatars['agent-a'].mode, 'auto');
  assert.match(payload.avatars['agent-a'].system_avatar_id, /^robot-\d+$/u);
});

test('POST ensure auto-assigns and route/store/UI share the same key', async (t) => {
  const { base } = await app(t);
  const res = await fetch(`${base}/api/agents/${encodeURIComponent('agent-a')}/avatar/ensure`, {
    method: 'POST',
    headers: connectionHeaders(),
  });
  assert.equal(res.status, 200);
  const payload = await res.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.avatar.mode, 'auto');
  assert.match(payload.avatar.system_avatar_id, /^robot-\d+$/u);
  assert.equal(payload.avatar.custom_revision, null);
});

test('mode endpoint supports initials, none and reset-to-robot (auto)', async (t) => {
  const { base } = await app(t);
  const key = 'mode-agent';
  const ensure = await (await fetch(`${base}/api/agents/${key}/avatar/ensure`, { method: 'POST', headers: connectionHeaders() })).json();
  const robot = ensure.avatar.system_avatar_id;
  for (const mode of ['initials', 'none', 'auto']) {
    const res = await fetch(`${base}/api/agents/${key}/avatar/mode`, {
      method: 'POST',
      headers: { ...connectionHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    });
    assert.equal(res.status, 200);
    const payload = await res.json();
    assert.equal(payload.avatar.mode, mode);
    assert.equal(payload.avatar.system_avatar_id, robot, 'reset keeps the assigned robot');
  }
});

test('upload decodes, centre-covers, strips metadata and emits 96x96 WebP', async (t) => {
  const { base } = await app(t);
  const key = 'upload-agent';
  const png = await makeImage('png');
  const res = await fetch(`${base}/api/agents/${key}/avatar`, {
    method: 'POST',
    headers: connectionHeaders(),
    body: uploadBody(png, 'image/png', 'photo.png'),
  });
  assert.equal(res.status, 201);
  const payload = await res.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.avatar.mode, 'custom');
  assert.ok(Number.isSafeInteger(payload.avatar.custom_revision));

  const customRes = await fetch(`${base}/api/agents/${key}/avatar/custom`, { headers: connectionHeaders() });
  assert.equal(customRes.status, 200);
  assert.equal(customRes.headers.get('content-type'), 'image/webp');
  const bytes = Buffer.from(await customRes.arrayBuffer());
  const metadata = await sharp(bytes).metadata();
  assert.equal(metadata.format, 'webp');
  assert.equal(metadata.width, 96);
  assert.equal(metadata.height, 96);
  assert.equal(metadata.exif, undefined, 'metadata is stripped');
  const imageUrl=`${base}/api/agents/${key}/avatar/custom?connection_id=${encodeURIComponent(CONNECTION.id)}&connection_scope=${ENDPOINT_FINGERPRINT}`;
  const browserImage=await fetch(imageUrl);
  assert.equal(browserImage.status,200, 'a same-origin image element can load its scoped custom image');
  const wrongImage=await fetch(imageUrl.replace(ENDPOINT_FINGERPRINT, fingerprintText('https://wrong.example')));
  assert.equal(wrongImage.status,409, 'an image cannot be loaded from a different source scope');
});

test('JPEG and WebP uploads are accepted', async (t) => {
  const { base } = await app(t);
  for (const format of ['jpeg', 'webp']) {
    const bytes = await makeImage(format);
    const res = await fetch(`${base}/api/agents/${format}-agent/avatar`, {
      method: 'POST',
      headers: connectionHeaders(),
      body: uploadBody(bytes, `image/${format}`, `photo.${format === 'jpeg' ? 'jpg' : 'webp'}`),
    });
    assert.equal(res.status, 201, `${format} should be accepted`);
  }
});

test('invalid image bytes are rejected by the decoder', async (t) => {
  const { base } = await app(t);
  const res = await fetch(`${base}/api/agents/bad-agent/avatar`, {
    method: 'POST',
    headers: connectionHeaders(),
    body: uploadBody(Buffer.from('definitely not an image'), 'image/png', 'bad.png'),
  });
  assert.equal(res.status, 400);
  const payload = await res.json();
  assert.equal(payload.error_code, 'avatar_image_invalid');
});

test('oversized uploads are rejected with 413', async (t) => {
  const { base } = await app(t);
  const res = await fetch(`${base}/api/agents/big-agent/avatar`, {
    method: 'POST',
    headers: connectionHeaders(),
    body: uploadBody(Buffer.alloc(6 * 1024 * 1024, 7), 'image/png', 'big.png'),
  });
  assert.equal(res.status, 413);
  const payload = await res.json();
  assert.equal(payload.error_code, 'avatar_size_invalid');
});

test('reset clears custom image so the custom route returns 404', async (t) => {
  const { base } = await app(t);
  const key = 'reset-custom';
  await fetch(`${base}/api/agents/${key}/avatar`, {
    method: 'POST',
    headers: connectionHeaders(),
    body: uploadBody(await makeImage('png'), 'image/png', 'photo.png'),
  });
  await fetch(`${base}/api/agents/${key}/avatar/mode`, {
    method: 'POST',
    headers: { ...connectionHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'auto' }),
  });
  const customRes = await fetch(`${base}/api/agents/${key}/avatar/custom`, { headers: connectionHeaders() });
  assert.equal(customRes.status, 404);
});

test('connection scope mismatch is rejected', async (t) => {
  const { base } = await app(t);
  const res = await fetch(`${base}/api/agent-avatars`, {
    headers: {
      'X-Workbench-Connection-Id': 'connection-a',
      'X-Workbench-Connection-Scope': fingerprintText('https://other.example'),
    },
  });
  assert.equal(res.status, 409);
  const payload = await res.json();
  assert.equal(payload.error_code, 'avatar_connection_changed');
});

test('pack settings, manual system selection and automatic reshuffle stay inside the current Workbench connection', async (t) => {
  const { base } = await app(t);

  const catalogueResponse = await fetch(`${base}/api/avatar-catalogue`, { headers: connectionHeaders() });
  assert.equal(catalogueResponse.status, 200);
  const catalogue = await catalogueResponse.json();
  assert.equal(catalogue.ok, true);
  assert.ok(catalogue.catalogue.packs.length >= 2);

  const enabled = catalogue.catalogue.packs.slice(0, 2).map((pack) => pack.id);
  const setPacks = await fetch(`${base}/api/avatar-packs`, {
    method: 'POST',
    headers: { ...connectionHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled_pack_ids: enabled }),
  });
  assert.equal(setPacks.status, 200);
  assert.deepEqual((await setPacks.json()).enabled_pack_ids, enabled);

  const systemAvatar = catalogue.catalogue.avatars.find((avatar) => avatar.pack_id === enabled[1]);
  const choose = await fetch(`${base}/api/agents/pack-agent/avatar/system`, {
    method: 'POST',
    headers: { ...connectionHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ system_avatar_id: systemAvatar.id }),
  });
  assert.equal(choose.status, 200);
  const selected = await choose.json();
  assert.equal(selected.avatar.mode, 'system');
  assert.equal(selected.avatar.system_avatar_id, systemAvatar.id);
  assert.equal(selected.avatar.system_avatar_url, systemAvatar.url);

  const shuffle = await fetch(`${base}/api/avatar-packs/shuffle`, {
    method: 'POST',
    headers: connectionHeaders(),
  });
  assert.equal(shuffle.status, 200);
  const reshuffled = await shuffle.json();
  assert.equal(reshuffled.avatars['pack-agent'], undefined, 'manual choice is never overwritten by a pool reshuffle');
});

test('offline avatar choices persist and merge without overwriting previously saved avatars', async (t) => {
  const store = new AgentAvatarStore({ stateDir: tempState(), now: () => 777777 });
  const old = avatarContext().scopeId;
  store.setMode(old, 'edited-offline', 'initials');
  store.setCustom(old, 'untouched', Buffer.from('original-webp'));
  store.setCustom(old, 'changed-image', Buffer.from('previous-custom'));
  let online = false, credential = 'credential-a', instance = 'HASHI3';
  const expressApp = express();
  expressApp.use(express.json());
  expressApp.use('/api', createAgentAvatarRouter({ store, getConnection: () => CONNECTION,
    getCredentialFingerprint: () => credential,
    getInstanceIdentity: async () => { if (!online) throw new Error('unreachable'); return instance; },
  }));
  const base = await listen(t, expressApp);
  const ensure = agent => fetch(`${base}/api/agents/${agent}/avatar/ensure`, { method:'POST', headers:connectionHeaders() });
  assert.equal((await ensure('untouched')).status, 200);
  const mode = await fetch(`${base}/api/agents/edited-offline/avatar/mode`, {
    method:'POST', headers:{...connectionHeaders(),'Content-Type':'application/json'}, body:JSON.stringify({mode:'none'}),
  });
  assert.equal(mode.status,200, 'locally saved choice must work before HASHI was verified');
  const upload = await fetch(`${base}/api/agents/changed-image/avatar`, { method:'POST', headers:connectionHeaders(),
    body:uploadBody(await makeImage('png'), 'image/png', 'offline.png') });
  assert.equal(upload.status,201);
  const offlineImage=Buffer.from(await (await fetch(`${base}/api/agents/changed-image/avatar/custom`, {headers:connectionHeaders()})).arrayBuffer());
  online=true;
  assert.equal((await (await ensure('edited-offline')).json()).avatar.mode,'none');
  assert.equal((await (await ensure('untouched')).json()).avatar.mode,'custom', 'automatic placeholder must not replace a previous custom avatar');
  assert.deepEqual(Buffer.from(await (await fetch(`${base}/api/agents/changed-image/avatar/custom`, {headers:connectionHeaders()})).arrayBuffer()),offlineImage,
    'explicit offline custom image wins without copying over the prior file');
  assert.deepEqual(fs.readFileSync(store.customFilePath(old,'changed-image')),Buffer.from('previous-custom'));
  await fetch(`${base}/api/agents/edited-offline/avatar/mode`,{method:'POST',headers:{...connectionHeaders(),'Content-Type':'application/json'},body:JSON.stringify({mode:'initials'})});
  assert.equal((await (await ensure('edited-offline')).json()).avatar.mode,'initials', 'a completed migration never overwrites newer edits');
  assert.deepEqual(Buffer.from(await (await fetch(`${base}/api/agents/untouched/avatar/custom`, {headers:connectionHeaders()})).arrayBuffer()),
    Buffer.from('original-webp'));
  online=false;
  assert.equal((await (await ensure('untouched')).json()).avatar.mode,'custom', 'trusted mapping survives subsequent offline use');
  online=true; instance='HASHI4';
  assert.equal((await (await ensure('untouched')).json()).avatar.mode,'auto', 'a different verified instance is not merged with the original');
  instance='HASHI3';
  assert.equal((await (await ensure('untouched')).json()).avatar.mode,'custom');
  online=false; credential='credential-b';
  assert.equal((await (await ensure('untouched')).json()).avatar.mode,'auto', 'a different credential cannot inherit the last authenticated source');
});

function avatarContext() {
  return avatarConnectionContext(CONNECTION, 'HASHI3');
}

test('GET /api/user-avatars serves a listed user pack image and nothing else', async (t) => {
  const stateDir = tempState();
  const packDir = path.join(stateDir, 'avatars', 'packs', 'mine');
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(path.join(packDir, 'manifest.json'), JSON.stringify({
    version: 2, id: 'mine', labels: { en: 'Mine' }, avatars: [{ id: 'mine-01', file: 'mine-01.webp' }],
  }));
  fs.writeFileSync(path.join(packDir, 'mine-01.webp'), Buffer.from('RIFF0000WEBP'));
  fs.writeFileSync(path.join(packDir, 'notes.txt'), 'private');
  const store = new AgentAvatarStore({ stateDir });
  const server = express();
  server.use('/api/user-avatars', createUserAvatarAssetRouter({ store }));
  const base = await listen(t, server);

  const image = await fetch(`${base}/api/user-avatars/mine/mine-01.webp`);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/webp');
  assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), Buffer.from('RIFF0000WEBP'));

  for (const url of ['/api/user-avatars/mine/notes.txt', '/api/user-avatars/mine/..%2F..%2Fetc%2Fpasswd',
    '/api/user-avatars/mine/missing.webp', '/api/user-avatars/robots/mine-01.webp']) {
    const response = await fetch(`${base}${url}`);
    assert.equal(response.status, 404, url);
  }
});

test('GET /api/user-avatars lists the user packs, and only what is displayed', async (t) => {
  const stateDir = tempState();
  const packDir = path.join(stateDir, 'avatars', 'packs', 'mine');
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(path.join(packDir, 'manifest.json'), JSON.stringify({
    version: 2, id: 'mine', labels: { en: 'My packs' }, avatars: [
      { id: 'mine-01', file: 'mine-01.webp' },
      { id: 'mine-02', file: 'gone.webp' },
    ],
  }));
  fs.writeFileSync(path.join(packDir, 'mine-01.webp'), Buffer.from('RIFF0000WEBP'));
  const store = new AgentAvatarStore({ stateDir });
  const server = express();
  server.use('/api/user-avatars', createUserAvatarAssetRouter({ store }));
  const base = await listen(t, server);

  const response = await fetch(`${base}/api/user-avatars`);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(payload.packs.map((pack) => pack.id), ['mine']);
  assert.equal(payload.packs[0].source, 'user');
  assert.deepEqual(payload.packs[0].avatars.map((avatar) => avatar.id), ['mine-01']);
  assert.equal(payload.packs[0].avatars[0].url, '/api/user-avatars/mine/mine-01.webp');
  assert.equal(JSON.stringify(payload).includes(stateDir), false, 'no local path is published');
});

test('GET /api/user-avatars offers only what the save path can also store', async (t) => {
  const stateDir = tempState();
  const packDir = path.join(stateDir, 'avatars', 'packs', 'mine');
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(path.join(packDir, 'manifest.json'), JSON.stringify({
    version: 2, id: 'mine', labels: { en: 'Mine' }, avatars: [
      { id: 'robot-01', file: 'robot-01.webp' },
      { id: 'mine-01', file: 'mine-01.webp' },
    ],
  }));
  fs.writeFileSync(path.join(packDir, 'robot-01.webp'), Buffer.from('RIFF0000WEBP'));
  fs.writeFileSync(path.join(packDir, 'mine-01.webp'), Buffer.from('RIFF0000WEBP'));
  const store = new AgentAvatarStore({ stateDir });
  const server = express();
  server.use('/api/user-avatars', createUserAvatarAssetRouter({ store }));
  const base = await listen(t, server);

  const payload = await (await fetch(`${base}/api/user-avatars`)).json();
  const mine = payload.packs.find((pack) => pack.id === 'mine');
  assert.deepEqual(mine.avatars.map((avatar) => avatar.id), ['mine-01'], 'a bundled id is never offered by a user pack');
  assert.equal((await fetch(`${base}/api/user-avatars/mine/robot-01.webp`)).status, 404);
});

test('avatar pack writes live under /api/avatar-packs so the picker reaches them', async (t) => {
  const { base } = await app(t);
  const image = await makeImage('webp');
  const form = new FormData();
  form.append('name', 'Studio crew');
  form.append('image', new Blob([image], { type: 'image/webp' }), 'one.webp');
  const created = await fetch(`${base}/api/avatar-packs/packs`, { method: 'POST', body: form, headers: connectionHeaders() });
  assert.equal(created.status, 201, 'the create path the picker calls must exist');
  const pack = (await created.json()).pack;
  assert.equal(pack.source, 'user');

  const append = new FormData();
  append.append('image', new Blob([image], { type: 'image/webp' }), 'two.webp');
  const appended = await fetch(`${base}/api/avatar-packs/packs/${pack.id}/avatars`, { method: 'POST', body: append, headers: connectionHeaders() });
  assert.equal(appended.status, 201);
  const added = (await appended.json()).avatar;
  const catalogue = await (await fetch(`${base}/api/avatar-catalogue`, { headers: connectionHeaders() })).json();
  assert.equal(catalogue.catalogue.packs.find((entry) => entry.id === pack.id).avatars.length, 2);

  const removedImage = await fetch(`${base}/api/avatar-packs/packs/${pack.id}/avatars/${added.id}`, { method: 'DELETE', headers: connectionHeaders() });
  assert.equal(removedImage.status, 200);
  const removedPack = await fetch(`${base}/api/avatar-packs/packs/${pack.id}`, { method: 'DELETE', headers: connectionHeaders() });
  assert.equal(removedPack.status, 200);
  const after = await (await fetch(`${base}/api/avatar-catalogue`, { headers: connectionHeaders() })).json();
  assert.equal(after.catalogue.packs.some((entry) => entry.id === pack.id), false);
});

test('the 64 pack read cap is enforced before a 65th pack is written', async (t) => {
  const { base, store } = await app(t);
  const image = await makeImage('webp');
  for (let index = 0; index < 64; index += 1) store.createUserPack(`Pack ${index}`, image);
  const count = () => { try { return fs.readdirSync(store.userPacksRoot).length; } catch { return 0; } };
  const before = count();
  const form = new FormData();
  form.append('name', 'Overflow');
  form.append('image', new Blob([image], { type: 'image/webp' }), 'over.webp');
  const response = await fetch(`${base}/api/avatar-packs/packs`, { method: 'POST', body: form, headers: connectionHeaders() });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error_code, 'avatar_pack_limit');
  assert.equal(count(), before, 'a refused pack leaves no directory behind');
});
