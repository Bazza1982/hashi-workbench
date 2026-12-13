import assert from 'node:assert/strict';
import test from 'node:test';
import { legacyPreviewPath } from './conversation_preview_bridge.js';

test('a first page keeps the URL it always had', () => {
  assert.equal(legacyPreviewPath('a1', { limit: 60 }), '/api/transcript/a1?limit=60');
  assert.equal(legacyPreviewPath('a1', { limit: 200 }), '/api/transcript/a1?limit=200');
});

test('an incremental poll still carries only its cursor', () => {
  assert.equal(legacyPreviewPath('a 1', { offset: 4096 }), '/api/transcript/a%201/poll?offset=4096');
  assert.equal(
    legacyPreviewPath('a1', { offset: 9, messageCursor: 7 }),
    '/api/transcript/a1/poll?offset=9&message_cursor=7',
  );
});
