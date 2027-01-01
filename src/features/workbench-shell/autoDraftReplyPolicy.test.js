import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AUTO_DRAFT_PRESETS,
  applyPresetToForm,
  autoDraftBadge,
  autoDraftBadgeKey,
  draftTranscriptMessages,
  ghostSuggestion,
  normalizeDraftBaseUrl,
  normalizeSuggestions,
  presetById,
  savedKeyApplies,
  settingsForm,
  settingsPatch,
  suggestionCapsules,
  turnJustSettled,
} from './autoDraftReplyPolicy.js';

test('the settings row badge is on, off or not set up and never guesses', () => {
  assert.equal(autoDraftBadge({ status: 'on' }), 'on');
  assert.equal(autoDraftBadge({ status: 'off' }), 'off');
  assert.equal(autoDraftBadge({ status: 'unconfigured' }), 'unconfigured');
  assert.equal(autoDraftBadge({ configured: true, enabled: true }), 'on');
  assert.equal(autoDraftBadge({ configured: true, enabled: false }), 'off');
  assert.equal(autoDraftBadge({ configured: false, enabled: true }), 'unconfigured');
  // Settings that never arrived must not claim a state.
  assert.equal(autoDraftBadge({ available: false, status: 'on' }), 'unconfigured');
  assert.equal(autoDraftBadge(null), 'unconfigured');
  assert.equal(autoDraftBadgeKey('on'), 'badgeOn');
  assert.equal(autoDraftBadgeKey('off'), 'badgeOff');
  assert.equal(autoDraftBadgeKey('unconfigured'), 'badgeUnconfigured');
});

test('there are exactly three presets and two of them fill address and model', () => {
  assert.equal(AUTO_DRAFT_PRESETS.length, 3);
  assert.deepEqual(AUTO_DRAFT_PRESETS.map((item) => item.id), ['hashi_compute', 'deepseek', 'custom']);
  const empty = settingsForm({});
  const compute = applyPresetToForm(empty, 'hashi_compute');
  assert.equal(compute.base_url, 'http://127.0.0.1:8080/v1');
  assert.equal(compute.model, 'hashi-compute');
  assert.equal(compute.api_key, '');
  const deepseek = applyPresetToForm(empty, 'deepseek');
  assert.equal(deepseek.base_url, 'https://api.deepseek.com/v1');
  assert.equal(deepseek.model, 'deepseek-chat');
  assert.deepEqual(applyPresetToForm(deepseek, 'custom'), deepseek);
  assert.equal(presetById('missing'), null);
});

test('a save never sends the mask back and never clears a saved key by accident', () => {
  const settings = { api_key_configured: true, api_key_masked: '••••1234', base_url: 'https://x.test/v1' };
  const untouched = settingsPatch({ enabled: true, base_url: ' https://x.test/v1 ', model: ' m ', api_key: '' }, settings);
  assert.deepEqual(untouched, { enabled: true, base_url: 'https://x.test/v1', model: 'm' });
  const rotated = settingsPatch({ enabled: true, base_url: 'https://x.test/v1', model: 'm', api_key: ' sk-new-9876 ' }, settings);
  assert.equal(rotated.api_key, 'sk-new-9876');
  assert.ok(!JSON.stringify(rotated).includes('••••'));
  // First-time setup with no key at all is a real value, not an omission.
  const firstTime = settingsPatch({ enabled: true, base_url: 'http://127.0.0.1:8080/v1', model: 'm', api_key: '' },
    { api_key_configured: false });
  assert.equal(firstTime.api_key, '');
});

test('the saved key belongs to its own address only', () => {
  const settings = { api_key_configured: true, api_key_masked: '••••1234', base_url: 'https://api.deepseek.com/v1' };
  assert.equal(savedKeyApplies('https://api.deepseek.com/v1', settings), true);
  assert.equal(savedKeyApplies('https://api.deepseek.com/v1/', settings), true, 'a trailing slash is the same address');
  assert.equal(savedKeyApplies(' http://127.0.0.1:8080/v1 ', settings), false);
  assert.equal(savedKeyApplies('', settings), false);
  assert.equal(savedKeyApplies('https://api.deepseek.com/v1', { api_key_configured: false, base_url: 'https://api.deepseek.com/v1' }), false);
  assert.equal(normalizeDraftBaseUrl('ftp://x.test'), null);

  // Saving an empty key field while the address moved sends an explicit empty
  // key, so the stored key of the old address is cleared instead of reused.
  const moved = settingsPatch({ enabled: true, base_url: 'http://127.0.0.1:8080/v1', model: 'm', api_key: '' }, settings);
  assert.equal(moved.api_key, '');
  const kept = settingsPatch({ enabled: true, base_url: 'https://api.deepseek.com/v1', model: 'm', api_key: '' }, settings);
  assert.equal(kept.api_key, undefined);
});

test('switching preset drops a key typed for the previous address', () => {
  const typed = { enabled: true, base_url: 'https://api.deepseek.com/v1', model: 'deepseek-chat', api_key: 'sk-typed' };
  const moved = applyPresetToForm(typed, 'hashi_compute', { api_key_configured: true, base_url: 'https://api.deepseek.com/v1' });
  assert.equal(moved.base_url, 'http://127.0.0.1:8080/v1');
  assert.equal(moved.api_key, '', 'the typed key does not travel to the preset server');
  const same = applyPresetToForm(typed, 'deepseek', { api_key_configured: true, base_url: 'https://api.deepseek.com/v1' });
  assert.equal(same.api_key, 'sk-typed', 'same address keeps what was typed');
});

test('only the last few plain-text turns leave the browser', () => {
  const many = [];
  for (let index = 0; index < 20; index += 1) {
    many.push({ role: 'user', text: `问题${index} `.repeat(60), messageRef: `m${index}`, attachments: [{ id: 'a' }] });
    many.push({ role: 'assistant', text: `回答${index} `.repeat(60), messageRef: `r${index}`, raw: { big: 'x'.repeat(500) } });
  }
  many.push({ role: 'assistant', text: '活动流片段', activityTransient: true, messageRef: 't1' });
  many.push({ role: 'system', text: '内部提示' });
  const sent = draftTranscriptMessages(many);
  assert.equal(sent.length, 3, 'three turns at most');
  for (const turn of sent) {
    assert.deepEqual(Object.keys(turn).sort(), ['role', 'text'], 'no metadata travels');
    assert.ok(turn.text.length <= 500);
  }
  assert.ok(!JSON.stringify(sent).includes('活动流片段'));
  assert.ok(!JSON.stringify(sent).includes('内部提示'));
  assert.ok(!JSON.stringify(sent).includes('messageRef'));
  assert.ok(JSON.stringify(sent).length < 2000, 'the whole body stays small');
  assert.deepEqual(draftTranscriptMessages(null), []);
});

test('suggestions are trimmed, unique and capped at three', () => {
  assert.deepEqual(normalizeSuggestions([' 继续下一步 ', '"批准开工"', '继续下一步', '', 42, '查看日志', '多余的']),
    ['继续下一步', '批准开工', '查看日志']);
  assert.deepEqual(normalizeSuggestions(null), []);
  assert.equal(normalizeSuggestions(['x'.repeat(200)])[0].length, 60);
});

test('a ghost and its pills disappear the moment the person types', () => {
  const suggestions = ['继续下一步', '批准开工'];
  assert.equal(ghostSuggestion(suggestions, ''), '继续下一步');
  assert.deepEqual(suggestionCapsules(suggestions, ''), suggestions);
  // Typing anything — even a space — retires the draft instead of covering it.
  assert.equal(ghostSuggestion(suggestions, ' '), '');
  assert.deepEqual(suggestionCapsules(suggestions, '我'), []);
  assert.equal(ghostSuggestion([], ''), '');
});

test('a draft is only asked for when a turn settles, never on mount', () => {
  assert.equal(turnJustSettled(true, false), true);
  assert.equal(turnJustSettled(false, false), false);
  assert.equal(turnJustSettled(false, true), false);
  assert.equal(turnJustSettled(true, true), false);
  assert.equal(turnJustSettled(undefined, false), false);
});
