import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SpeechReadingStore, SPEECH_READING_TTL_MS } from './speech_reading_store.js';

const DAY = 86_400_000;
const OLD_ID = '11111111-1111-4111-8111-111111111111';
const NEW_ID = '22222222-2222-4222-8222-222222222222';

const exists = async (directory) => {
  try { await stat(directory); return true; } catch { return false; }
};

async function withStore(run) {
  const root = await mkdtemp(path.join(tmpdir(), 'speech-ttl-'));
  try {
    return await run(new SpeechReadingStore({ root }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('a reading older than 24h is swept while a fresh one survives', async () => {
  await withStore(async (store) => {
    const expired = await store.create('conn', 'agent', { id: OLD_ID, text: 'old' });
    const fresh = await store.create('conn', 'agent', { id: NEW_ID, text: 'new' });
    const twoDaysAgo = new Date(Date.now() - (DAY * 2));
    await utimes(expired, twoDaysAgo, twoDaysAgo);

    const removed = await store.sweepExpired(Date.now(), SPEECH_READING_TTL_MS);

    assert.equal(removed, 1);
    assert.equal(await exists(expired), false, 'the expired reading directory is gone');
    assert.equal(await exists(fresh), true, 'the reading inside the 24h window survives');
  });
});

test('a reading inside the 24h window is kept', async () => {
  await withStore(async (store) => {
    const recent = await store.create('conn', 'agent', { id: NEW_ID, text: 'fresh' });
    const almostADay = new Date(Date.now() - (DAY - 60_000));
    await utimes(recent, almostADay, almostADay);

    assert.equal(await store.sweepExpired(Date.now(), SPEECH_READING_TTL_MS), 0);
    assert.equal(await exists(recent), true);
  });
});

test('sweeping a store with no readings is a no-op', async () => {
  await withStore(async (store) => {
    assert.equal(await store.sweepExpired(Date.now(), SPEECH_READING_TTL_MS), 0);
  });
});

test('a non-positive ttl never deletes anything', async () => {
  await withStore(async (store) => {
    const expired = await store.create('conn', 'agent', { id: OLD_ID, text: 'old' });
    const longAgo = new Date(Date.now() - (DAY * 30));
    await utimes(expired, longAgo, longAgo);
    assert.equal(await store.sweepExpired(Date.now(), 0), 0);
    assert.equal(await exists(expired), true);
  });
});
