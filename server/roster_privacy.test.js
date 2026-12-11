import test from 'node:test';
import assert from 'node:assert/strict';
import { containsPrivateRequestContent } from './request_privacy_policy.js';
test('roster layouts are private and do not opt into HTTP body capture', () => {
  assert.equal(containsPrivateRequestContent('/api/roster/v1/layout'), true);
  assert.equal(containsPrivateRequestContent('/api/chat/drafts/sync'), true);
  assert.equal(containsPrivateRequestContent('/api/system'), false);
});
