import assert from 'node:assert/strict';
import test from 'node:test';

import { parseTranscriptText } from './transcript_policy.js';
import { composeChatPathTurn } from './chat_path_attachments.js';

test('transcript message references remain stable across snapshots and byte-offset polls', () => {
  const firstLine = `${JSON.stringify({ role: 'user', text: '你好 🌷' })}\n`;
  const secondLine = `${JSON.stringify({ role: 'assistant', text: 'Ready' })}\n`;
  const snapshot = parseTranscriptText(`${firstLine}${secondLine}`);
  const poll = parseTranscriptText(secondLine, Buffer.byteLength(firstLine, 'utf8'));
  assert.equal(snapshot.length, 2);
  assert.equal(poll.length, 1);
  assert.equal(snapshot[1].message_ref, poll[0].message_ref);
  assert.match(snapshot[0].message_ref, /^transcript:0:[a-f0-9]{20}$/);
});

test('transcript parsing ignores malformed and unsupported records', () => {
  const parsed = parseTranscriptText([
    '{broken}',
    JSON.stringify({ role: 'system', text: 'hidden' }),
    JSON.stringify({ role: 'assistant', text: 'visible' }),
  ].join('\n'));
  assert.deepEqual(parsed.map((message) => message.content), ['visible']);
});

test('transcript parsing preserves meter and herv2 presentation channel facts', () => {
  const parsed = parseTranscriptText([
    JSON.stringify({
      role: 'assistant',
      text: 'meter channel fixture',
      presentation_channel: 'meter',
      presentation_enabled: true,
    }),
    JSON.stringify({
      role: 'assistant',
      text: 'herv2 channel fixture',
      presentation_channel: 'herv2',
      presentation_enabled: true,
    }),
  ].join('\n'));

  assert.deepEqual(parsed.map((message) => ({
    content: message.content,
    channel: message.presentation_channel,
    enabled: message.presentation_enabled,
  })), [
    { content: 'meter channel fixture', channel: 'meter', enabled: true },
    { content: 'herv2 channel fixture', channel: 'herv2', enabled: true },
  ]);
});

test('transcript display strips private local path metadata but keeps visible text', () => {
  const text = composeChatPathTurn('Please inspect this folder.', [{
    attachment_id: '846f5472-69af-4db4-9a4d-028b1e991de3',
    path: 'C:\\Private\\Research',
    kind: 'folder',
  }]);
  const parsed = parseTranscriptText(`${JSON.stringify({ role: 'user', text })}\n`);
  assert.equal(parsed[0].content, 'Please inspect this folder.');
  assert.doesNotMatch(parsed[0].content, /C:\\Private/u);
});
