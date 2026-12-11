import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeSpeechPayload } from './speechPresentation.js';

const ogg = Buffer.from('OggS\u0000\u0002payload');
const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(24, 0x20)]);
const audio = (mediaType, bytes) => ({ ok: true, media_type: mediaType,
  content_b64: bytes.toString('base64'), size_bytes: bytes.length });

test('a joined MP3 reply decodes instead of being refused as invalid', () => {
  const out = decodeSpeechPayload(audio('audio/mpeg', mp3));
  assert.equal(out.dataUrl.startsWith('data:audio/mpeg;base64,'), true);
  assert.equal(out.dataUrl.endsWith(mp3.toString('base64')), true);
});

test('an Ogg reply still decodes unchanged', () => {
  const out = decodeSpeechPayload(audio('audio/ogg', ogg));
  assert.equal(out.dataUrl.startsWith('data:audio/ogg;base64,'), true);
});

test('bytes that do not match the declared container are refused', () => {
  assert.throws(() => decodeSpeechPayload(audio('audio/mpeg', ogg)), /speech_response_invalid/u);
  assert.throws(() => decodeSpeechPayload(audio('audio/ogg', mp3)), /speech_response_invalid/u);
  assert.throws(() => decodeSpeechPayload({ ok: true, media_type: 'audio/wav',
    content_b64: mp3.toString('base64') }), /speech_response_invalid/u);
});