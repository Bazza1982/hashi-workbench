import assert from 'node:assert/strict';
import test from 'node:test';
import { legacyPreviewPath } from './conversation_preview_bridge.js';

test('a first page keeps the URL it always had', () => {
  assert.equal(legacyPreviewPath('a1', { limit: 60 }), '/api/transcript/a1?limit=60');
  assert.equal(legacyPreviewPath('a1', { limit: 60, before: 0 }), '/api/transcript/a1?limit=60');
});

test('paging backwards tells the bridge how many rows to skip', () => {
  assert.equal(legacyPreviewPath('a1', { limit: 60, before: 60 }), '/api/transcript/a1?limit=60&before=60');
  assert.equal(legacyPreviewPath('a1', { limit: 60, before: 120 }), '/api/transcript/a1?limit=60&before=120');
});

test('an incremental poll still carries only its cursor', () => {
  assert.equal(legacyPreviewPath('a 1', { before: 60, offset: 4096 }), '/api/transcript/a%201/poll?offset=4096');
  assert.equal(
    legacyPreviewPath('a1', { before: 60, offset: 9, messageCursor: 7 }),
    '/api/transcript/a1/poll?offset=9&message_cursor=7',
  );
});
