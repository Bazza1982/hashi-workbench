import assert from 'node:assert/strict';
import test from 'node:test';
import { IME_LOCAL, IME_PASSTHROUGH, carrierInput, committedText, isCharacterKey, keyPlan, resolveImeMode } from './remoteDesktopIme.js';

const key = (over = {}) => ({ code: 'KeyA', key: 'a', ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, isComposing: false, ...over });

test('default mode sends every physical key so the remote layout and IME compose', () => {
  // Before this, a character key became a "text" event and the remote input
  // method never saw the keystroke, so no candidate window could appear.
  assert.deepEqual(keyPlan(key(), IME_PASSTHROUGH), { kind: 'key', code: 'KeyA' });
  assert.deepEqual(keyPlan(key({ code: 'Semicolon', key: ';' }), IME_PASSTHROUGH), { kind: 'key', code: 'Semicolon' });
  assert.deepEqual(keyPlan(key({ code: 'NumpadAdd', key: '+' }), IME_PASSTHROUGH), { kind: 'key', code: 'NumpadAdd' });
  assert.deepEqual(keyPlan(key({ code: 'CapsLock', key: 'CapsLock' }), IME_PASSTHROUGH), { kind: 'key', code: 'CapsLock' });
  assert.deepEqual(keyPlan(key({ code: 'Convert', key: 'Convert' }), IME_PASSTHROUGH), { kind: 'key', code: 'Convert' });
});

test('shortcuts keep sending real keys in both modes', () => {
  const copy = key({ code: 'KeyC', key: 'c', ctrlKey: true });
  assert.deepEqual(keyPlan(copy, IME_PASSTHROUGH), { kind: 'key', code: 'KeyC' });
  assert.deepEqual(keyPlan(copy, IME_LOCAL), { kind: 'key', code: 'KeyC' });
  assert.deepEqual(keyPlan(key({ code: 'Enter', key: 'Enter' }), IME_LOCAL), { kind: 'key', code: 'Enter' });
});

test('mid-composition keystrokes are never forwarded in either mode', () => {
  for (const mode of [IME_PASSTHROUGH, IME_LOCAL]) {
    assert.equal(keyPlan(key({ isComposing: true }), mode), null);
    assert.equal(keyPlan(key({ code: 'Process', key: 'Process', isComposing: true }), mode), null);
  }
});

test('local input method never forwards bare characters as keys', () => {
  assert.equal(keyPlan(key(), IME_LOCAL), null);
  assert.equal(keyPlan(key({ code: 'Semicolon', key: ';' }), IME_LOCAL), null);
  // A space is a character too: the carrier commits it as text.
  assert.equal(keyPlan(key({ code: 'Space', key: ' ' }), IME_LOCAL), null);
});

test('an exotic layout falls back to text only when the host cannot press the key', () => {
  // A character key whose code is outside the host table still reaches the
  // document, but it must never masquerade as a physical key.
  assert.deepEqual(keyPlan(key({ code: 'Unidentified', key: 'ä' }), IME_PASSTHROUGH), { kind: 'text', text: 'ä' });
  assert.equal(keyPlan(key({ code: 'Unidentified', key: 'Dead' }), IME_PASSTHROUGH), null);
  assert.equal(keyPlan(key({ code: 'Unidentified', key: 'Unidentified' }), IME_PASSTHROUGH), null);
});

test('mode resolution defaults to passthrough and honours a locked target', () => {
  assert.equal(resolveImeMode(undefined), IME_PASSTHROUGH);
  assert.equal(resolveImeMode('nonsense'), IME_PASSTHROUGH);
  assert.equal(resolveImeMode(IME_LOCAL), IME_LOCAL);
  // A secure desktop cannot host an input method, so the local path is not offered.
  assert.equal(resolveImeMode(IME_LOCAL, { blocked: true }), IME_PASSTHROUGH);
});

test('only committed text counts as text', () => {
  assert.equal(committedText('中文'), '中文');
  assert.equal(committedText(''), null);
  assert.equal(committedText(undefined), null);
  assert.equal(committedText(null), null);
});

test('character detection ignores modifier combinations and named keys', () => {
  assert.equal(isCharacterKey(key()), true);
  assert.equal(isCharacterKey(key({ ctrlKey: true })), false);
  assert.equal(isCharacterKey(key({ altKey: true })), false);
  assert.equal(isCharacterKey(key({ metaKey: true })), false);
  assert.equal(isCharacterKey(key({ key: 'Enter' })), false);
  assert.equal(isCharacterKey(key({ key: 'Process' })), false);
  assert.equal(isCharacterKey(null), false);
});

test('a preedit stays in the carrier until the input method decides', () => {
  // The regression: clearing on every input event threw the composition away,
  // so the text the user committed never reached the remote.
  assert.deepEqual(carrierInput('nihao', { isComposing: true }, false), { send: null, clear: false });
  assert.deepEqual(carrierInput('nihao', undefined, true), { send: null, clear: false });
});

test('committed text is sent once and the carrier is emptied', () => {
  assert.deepEqual(carrierInput('你好', undefined, false), { send: '你好', clear: true });
  assert.deepEqual(carrierInput('', undefined, false), { send: null, clear: true });
});
