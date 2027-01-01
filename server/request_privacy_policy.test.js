import test from 'node:test';
import assert from 'node:assert/strict';
import { containsPrivateRequestContent, containsPrivateUpstreamContent } from './request_privacy_policy.js';

test('draft sync request bodies are always private debug content', () => {
  assert.equal(containsPrivateRequestContent('/api/chat/drafts/sync'), true);
  assert.equal(containsPrivateRequestContent('/api/chat/drafts'), true);
  assert.equal(containsPrivateRequestContent('/api/chat/draft-preview'), false);
});

test('auto draft reply bodies (recent conversation, key) are always private debug content', () => {
  assert.equal(containsPrivateRequestContent('/api/chat/auto-draft-reply/suggest'), true);
  assert.equal(containsPrivateRequestContent('/api/chat/auto-draft-reply/settings'), true);
  assert.equal(containsPrivateRequestContent('/api/chat/auto-draft-reply/test'), true);
  assert.equal(containsPrivateRequestContent('/api/chat/auto-draft-reply-other'), true);
  assert.equal(containsPrivateRequestContent('/api/chat/auto-draft'), false);
});

test('existing private request routes remain private', () => {
  assert.equal(containsPrivateRequestContent('/api/canvases/abc'), true);
  assert.equal(containsPrivateRequestContent('/api/chat/search'), true);
  assert.equal(containsPrivateRequestContent('/api/chat/notepad/scoped-note'), true);
  assert.equal(containsPrivateRequestContent('/api/agents/mimi/speech'), true);
  assert.equal(containsPrivateRequestContent('/api/capabilities'), false);
});

test('live voice SDP and transcript routes are always private', () => {
  assert.equal(containsPrivateRequestContent('/api/live-voice/operation'), true);
  assert.equal(containsPrivateUpstreamContent('https://hashi.test/api/v1/live-voice/calls/c1/events'), true);
  assert.equal(containsPrivateUpstreamContent('https://hashi.test/api/v1/status'), false);
});

test('voice confirmation recovery and native transcript events never opt into debug body capture', () => {
  assert.equal(containsPrivateRequestContent('/api/chat/voice-status'), true);
  assert.equal(containsPrivateUpstreamContent('https://hashi.test/workbench/v1/proxy/api/v1/sessions/s1/events?run_id=r1'), true);
  assert.equal(containsPrivateUpstreamContent('https://hashi.test/api/v1/sessions/s1/voice-transcripts/t1'), true);
  assert.equal(containsPrivateUpstreamContent('https://hashi.test/api/v1/sessions/s1/runs/r1'), false);
});

test('self-update routes (especially the token body) never opt into debug body capture', () => {
  assert.equal(containsPrivateRequestContent('/api/self-update/token'), true);
  assert.equal(containsPrivateRequestContent('/api/self-update/start'), true);
  assert.equal(containsPrivateRequestContent('/api/self-update/status'), true);
  assert.equal(containsPrivateRequestContent('/api/self-update/cancel'), true);
  assert.equal(containsPrivateRequestContent('/api/self-other'), false);
});
