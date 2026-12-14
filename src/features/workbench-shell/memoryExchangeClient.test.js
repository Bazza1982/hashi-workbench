import test from 'node:test';
import assert from 'node:assert/strict';
import { pcmConfirmation, pcmExportText, readPcmFile } from './memoryExchangeClient.js';
import { memoryExchangeText } from './memoryExchangeText.js';

test('copy preserves backend text and can display the version 1.0 message contents', () => {
  assert.equal(pcmExportText({ text: 'Exact text\n' }), 'Exact text\n');
  assert.equal(pcmExportText({ messages: [
    { role: 'user', content: '偏好 🧪' },
    { role: 'user', content: [{ type: 'text', text: '連絡' }, { type: 'text', text: '「引用」' }] },
  ] }), '偏好 🧪\n\n連絡\n「引用」');
});

test('confirmation binds the existing opaque plan to the exact previewed input', () => {
  const input = Object.freeze({ filename: 'sample.zip', data_base64: 'YWJj' });
  assert.deepEqual(pcmConfirmation({ revision: 'revision:1', plan_token: 'opaque_token' }, input), {
    filename: 'sample.zip', data_base64: 'YWJj', expected_revision: 'revision:1', plan_token: 'opaque_token',
  });
});

test('a file above the backend threshold is rejected before encoding', async () => {
  await assert.rejects(readPcmFile({ size: 16 * 1024 * 1024 + 1 }), { code: 'pcm_too_large', status: 413 });
});


test('memory portability provides every setting string in all shipped locales', () => {
  const keys = Object.keys(memoryExchangeText('en')).sort();
  for (const language of ['zh-CN', 'zh-TW', 'ja']) {
    const translations = memoryExchangeText(language);
    assert.deepEqual(Object.keys(translations).sort(), keys);
    assert.ok(translations.title && translations.title !== memoryExchangeText('en').title);
  }
});
