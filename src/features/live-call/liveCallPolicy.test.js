import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createCallProjection,
  restoreCallProjection,
  applyCallEvent,
  projectTranscriptRows,
  normalizeLivePreview,
  canStartCall,
  elapsedLabel,
  canonicalLiveSession,
  liveCallFailureKind,
  liveCallControlsDisabled,
  hasDurableCallBinding,
  recoverableForegroundCall,
  terminalPresentationAutoHideMs,
  liveCallAvailability,
} from './liveCallPolicy.js';
import {
  liveCallEmptyTranscriptText,
  liveCallAvailabilityText,
  liveCallStatusText,
} from './liveCallText.js';
import { liveCallText, liveCallLocales } from './liveCallText.js';
import { isLiveTranscriptNearLatest, scrollLiveTranscriptToLatest } from './liveCallScrollPolicy.js';
import {
  hasAcceptedLiveCallDisclosure,
  rememberLiveCallDisclosure,
} from './liveCallDisclosure.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url)));
const scope = fixture.scope;
const caption = fixture.events[1];
const state = () => createCallProjection(scope);

test('canonical captions preserve repeated words and spacing', () => {
  const e = { ...caption, detail: { ...caption.detail, text: 'go go ' } };
  assert.equal(projectTranscriptRows(applyCallEvent(state(), e))[0].text, 'go go ');
});

test('overlapping captions keep a caller utterance together without rewriting words', () => {
  const parts = [
    ['assistant', '正在介绍', 0, 200],
    ['user', '等一下', 300, 500],
    ['assistant', '新闻', 400, 600],
    ['user', '详细说', 600, 800],
    ['assistant', '内容', 800, 1000],
    ['user', '这个模型', 1000, 1200],
    ['assistant', '好的。', 1300, 1500],
    ['user', '继续', 1600, 1800],
  ];
  let projection = state();
  for (const [index, [speaker, text, start_ms, end_ms]] of parts.entries()) {
    projection = applyCallEvent(projection, { scope, sequence: index + 1,
      kind: 'transcript.fragment', detail: {
        provider_event_id: `overlap-${index}`, speaker, text, start_ms, end_ms,
      } });
  }
  assert.deepEqual(projectTranscriptRows(projection).map(({ speaker, text }) => [speaker, text]), [
    ['assistant', '正在介绍新闻内容'], ['user', '等一下详细说这个模型'],
    ['assistant', '好的。'], ['user', '继续'],
  ]);
});

test('a brief assistant backchannel does not split a continuing caller sentence', () => {
  const parts = [
    ['user', 'Wait a moment ', 16000, 16600],
    ['assistant', '嗯,', 16800, 17000],
    ['user', 'Please finish your thought', 17800, 18200],
  ];
  let projection = state();
  for (const [index, [speaker, text, start_ms, end_ms]] of parts.entries()) {
    projection = applyCallEvent(projection, { scope, sequence: index + 1,
      kind: 'transcript.fragment', detail: {
        provider_event_id: `backchannel-${index}`, speaker, text, start_ms, end_ms,
      } });
  }
  assert.deepEqual(projectTranscriptRows(projection).map(({ speaker, text }) => [speaker, text]), [
    ['user', 'Wait a moment Please finish your thought'], ['assistant', '嗯,'],
  ]);
});

test('a complete reply separates two quick caller turns', () => {
  const parts = [
    ['user', '早安', 0, 200], ['assistant', '您好。', 300, 600], ['user', '现在下午了', 700, 900],
  ];
  let projection = state();
  for (const [index, [speaker, text, start_ms, end_ms]] of parts.entries()) {
    projection = applyCallEvent(projection, { scope, sequence: index + 1,
      kind: 'transcript.fragment', detail: {
        provider_event_id: `reply-${index}`, speaker, text, start_ms, end_ms,
      } });
  }
  assert.deepEqual(projectTranscriptRows(projection).map(({ speaker, text }) => [speaker, text]), [
    ['user', '早安'], ['assistant', '您好。'], ['user', '现在下午了'],
  ]);
});

test('a full unpunctuated reply separates quick caller turns', () => {
  const parts = [
    ['user', '早安', 0, 200],
    ['assistant', '我会详细讲解', 300, 1300],
    ['user', '现在下午了', 1400, 1600],
  ];
  let projection = state();
  for (const [index, [speaker, text, start_ms, end_ms]] of parts.entries()) {
    projection = applyCallEvent(projection, { scope, sequence: index + 1,
      kind: 'transcript.fragment', detail: {
        provider_event_id: `full-reply-${index}`, speaker, text, start_ms, end_ms,
      } });
  }
  assert.deepEqual(projectTranscriptRows(projection).map(({ speaker, text }) => [speaker, text]), parts.map(
    ([speaker, text]) => [speaker, text]));
});

test('caption replay does not append twice', () => {
  const s = applyCallEvent(state(), caption);
  assert.equal(applyCallEvent(s, caption), s);
});

test('late canonical caption replaces preview exactly once', () => {
  const preview = { ...caption, detail: { ...caption.detail, text: 'draft' } };
  const s = applyCallEvent(applyCallEvent(state(), preview, 'preview'), caption);
  assert.equal(projectTranscriptRows(s)[0].text, caption.detail.text);
  assert.equal(applyCallEvent(s, preview, 'preview'), s);
});

test('a caption preview stops claiming to sync when no saved caption arrives', () => {
  const preview = { ...caption, detail: { ...caption.detail, speaker: 'assistant', text: 'I will check the mail' } };
  const shown = applyCallEvent(state(), preview, 'preview', 1000);
  assert.equal(projectTranscriptRows(shown, 15999)[0].unconfirmed, false);
  assert.equal(projectTranscriptRows(shown, 16000)[0].unconfirmed, true);
  assert.equal(projectTranscriptRows({ ...shown, phase: 'ended' }, 1001)[0].unconfirmed, true);
  const confirmed = applyCallEvent(shown, preview, 'canonical');
  assert.equal(projectTranscriptRows(confirmed, 16000)[0].durable, true);
  assert.equal(projectTranscriptRows(confirmed, 16000)[0].unconfirmed, false);
});

test('identity mismatch does not concatenate corrupt events', () => {
  assert.throws(() => applyCallEvent(applyCallEvent(state(), caption), { ...caption, detail: { ...caption.detail, text: 'tampered' } }), /identity_conflict/);
});

test('different session generation is ignored', () => {
  const s = state(); assert.equal(applyCallEvent(s, { ...caption, scope: { ...scope, context_generation: 9 } }), s);
});

test('different call epoch is ignored', () => {
  const s = state(); assert.equal(applyCallEvent(s, { ...caption, scope: { ...scope, call_epoch: 2 } }), s);
});

test('timestamp display order independent of arrival order', () => {
  let s = applyCallEvent(state(), fixture.events[2]); s = applyCallEvent(s, caption);
  assert.equal(projectTranscriptRows(s)[0].text, '先不要合并，请先看日志。');
});

test('session sequence gaps are allowed in call-filtered feed', () => {
  let s = state(); for (const event of fixture.events) s = applyCallEvent(s, event);
  assert.equal(s.phase, 'ended'); assert.equal(Object.keys(s.fragments).length, 3);
});

test('terminal state cannot be reopened by late callback', () => {
  const s = applyCallEvent(state(), fixture.events.at(-1));
  assert.equal(applyCallEvent(s, { ...fixture.events[0], sequence: 999 }), s);
});

test('preview cannot change canonical call phase', () => {
  const s = state(); assert.equal(applyCallEvent(s, fixture.events[0], 'preview'), s);
});

test('action results require canonical evidence and preserve newer state on replay', () => {
  const event = { scope, sequence: 15, kind: 'action.state', detail: {
    action_id: 'action-1', kind: 'write', status: 'verified', summary: 'Recorded 40 minutes',
    evidence_ref: 'receipt:verified-record-1',
  } };
  const initial = state();
  assert.equal(applyCallEvent(initial, event, 'preview'), initial);
  const saved = applyCallEvent(initial, event);
  assert.equal(saved.actions[0].status, 'verified');
  assert.equal(saved.actions[0].summary, 'Recorded 40 minutes');
  assert.equal(applyCallEvent(saved, { ...event, sequence: 14,
    detail: { ...event.detail, status: 'running' } }), saved);
  const unsupported = applyCallEvent(initial, { ...event,
    detail: { ...event.detail, evidence_ref: '' } });
  assert.equal(unsupported.actions[0].status, 'unknown');
  assert.equal(unsupported.actions[0].summary, '');
});

test('projection cap evicts the oldest fragment and reports the drop instead of failing the call', () => {
  const capped = { ...createCallProjection(scope, 1), maxFragments: 1 };
  const first = applyCallEvent(capped, caption);
  const second = applyCallEvent(first, { ...caption, sequence: 2,
    detail: { ...caption.detail, provider_event_id: 'cap-second', start_ms: 2000, end_ms: 3000 } });
  assert.equal(Object.keys(second.fragments).length, 1);
  assert.equal(second.droppedFragments, 1);
  assert.deepEqual(projectTranscriptRows(second).map(row => row.text), [caption.detail.text]);
});

test('projection cap drops preview evidence before durable evidence', () => {
  const preview = applyCallEvent({ ...createCallProjection(scope, 1), maxFragments: 1 },
    { ...caption, detail: { ...caption.detail, provider_event_id: 'preview-first' } }, 'preview');
  const durable = applyCallEvent(preview, { ...caption, sequence: 3,
    detail: { ...caption.detail, provider_event_id: 'durable-next', start_ms: 4000, end_ms: 5000 } });
  assert.equal(Object.keys(durable.fragments).length, 1);
  assert.equal(Object.values(durable.fragments)[0].durable, true);
  assert.equal(Object.values(durable.fragments)[0].provider_event_id, 'durable-next');
  assert.equal(durable.droppedFragments, 1);
});

test('invalid time range rejected', () => assert.throws(() => applyCallEvent(state(), {
  ...caption, detail: { ...caption.detail, end_ms: -1 },
}), /fragment_invalid/));

test('datachannel delegation is not a caption or executor', () => {
  assert.equal(normalizeLivePreview({ type: 'session.delegation.created' }, scope), null);
});

test('feature gates distinguish live from recorded audio', () => {
  const input = { capability: { protocol_version: '1.0', available: true }, canonicalSession: { session_id: 's', context_generation: 1 } };
  assert.equal(canStartCall({ ...input, readOnly: false, demo: false, recording: false }), true);
  assert.equal(canStartCall({ ...input, readOnly: true }), false);
  assert.equal(canStartCall({ ...input, demo: true }), false);
  assert.equal(canStartCall({ ...input, recording: true }), false);
  assert.equal(canStartCall({ ...input, canonicalSession: null }), false);
});

test('actionable phone failures keep distinct outcomes', () => {
  assert.equal(liveCallFailureKind({ code: 'live_agent_busy' }), 'busy');
  assert.equal(liveCallFailureKind({ status: 409 }), 'busy');
  assert.equal(liveCallFailureKind({ code: 'live_provider_content_filtered' }), 'content_filtered');
  assert.equal(liveCallFailureKind({ code: 'live_provider_authentication_failed' }), 'authentication');
  assert.equal(liveCallFailureKind({ code: 'live_credential_unavailable' }), 'credentials_missing');
  assert.equal(liveCallFailureKind({ code: 'live_provider_key_expired' }), 'credential_expired');
  assert.equal(liveCallFailureKind({ code: 'live_provider_key_invalid' }), 'credential_invalid');
  assert.equal(liveCallFailureKind({ code: 'live_provider_access_denied' }), 'permission');
  assert.equal(liveCallFailureKind({ code: 'live_provider_quota_exceeded' }), 'quota');
  assert.equal(liveCallFailureKind({ code: 'live_provider_rate_limited' }), 'rate_limited');
  assert.equal(liveCallFailureKind({ code: 'live_provider_request_rejected' }), 'configuration');
  assert.equal(liveCallFailureKind({ code: 'live_provider_unavailable' }), 'provider_unavailable');
  assert.equal(liveCallFailureKind({ name: 'NotAllowedError' }), 'microphone');
  assert.equal(liveCallFailureKind(new Error('live_cancelled')), 'cancelled');
  assert.equal(liveCallFailureKind(new Error('unexpected')), 'failed');
});

test('failed calls remain visible until dismissed while ordinary hangups auto-hide', () => {
  assert.equal(terminalPresentationAutoHideMs('ended'), 3500);
  assert.equal(terminalPresentationAutoHideMs('failed'), null);
  assert.equal(terminalPresentationAutoHideMs('interrupted'), null);
});

test('terminal snapshots restore their durable provider failure reason', () => {
  const restored = restoreCallProjection({
    scope,
    phase: 'failed',
    error_code: 'live_provider_content_filtered',
    latest_sequence: 7,
  });
  assert.equal(restored.failureKind, 'content_filtered');
});

test('the microphone disclosure is remembered locally after the first call only', () => {
  const values = new Map();
  const storage = {
    getItem: key => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
  };
  assert.equal(hasAcceptedLiveCallDisclosure(storage), false);
  assert.equal(rememberLiveCallDisclosure(storage), true);
  assert.equal(hasAcceptedLiveCallDisclosure(storage), true);
});

test('backend foreground recovery is available without a browser storage hint', () => {
  const binding = { instance_id: 'HASHI', instance_generation: '1', agent_id: 'zelda',
    session_id: 'session-1', context_generation: 3, call_id: 'call-1', call_epoch: 4 };
  const call = { call_id: 'call-1', phase: 'recovering', binding };
  assert.equal(recoverableForegroundCall({ foreground_call: call }), call);
  assert.equal(recoverableForegroundCall({ foreground_call: { ...call, phase: 'active' } }), null);
  assert.equal(recoverableForegroundCall({ foreground_call: { ...call, binding: { ...binding, call_epoch: 0 } } }), null);
});

test('canonical live session derives current PAO identity without fallback generation', () => {
  assert.deepEqual(canonicalLiveSession({ sessionId: 's1', contextGeneration: 7 }), {
    session_id: 's1', context_generation: 7,
  });
  assert.equal(canonicalLiveSession({ sessionId: 's1' }), null);
});

test('delegation events never create a phone-specific permission gate', () => {
  const original = state();
  const delegated = applyCallEvent(original, { scope, sequence: 500, kind: 'delegation.proposed', detail: {
    delegation_id: 'delegation-1', version: 1, digest: 'a'.repeat(64), text: 'check the logs',
  } });
  assert.equal(delegated, original);
  assert.equal(Object.hasOwn(delegated, 'proposals'), false);
});

test('four translation key sets match, unknown locale falls back', () => {
  const enKeys = Object.keys(liveCallText('en')).sort();
  for (const locale of liveCallLocales) {
    assert.deepEqual(Object.keys(liveCallText(locale)).sort(), enKeys);
  }
  assert.equal(liveCallText('fr').start, liveCallText('en').start);
  const voiceLabels = {
    en: 'Start voice call',
    'zh-CN': '开始语音通话',
    'zh-TW': '開始語音通話',
    ja: '音声通話を開始',
  };
  for (const [locale, label] of Object.entries(voiceLabels)) {
    assert.equal(liveCallText(locale).startVoice, label);
  }
  assert.equal(liveCallText('fr').startVoice, voiceLabels.en);
});

test('ending and empty terminal calls use concise, final presentation text', () => {
  assert.equal(liveCallStatusText('ending', 'en'), 'Ending call');
  assert.equal(liveCallStatusText('failed', 'zh-CN', 'busy'), '线路正忙');
  assert.equal(liveCallStatusText('failed', 'zh-CN', 'content_filtered'), '语音服务商因内容过滤中止了通话');
  assert.equal(liveCallStatusText('failed', 'zh-CN', 'authentication'), '语音服务认证或访问失败，请检查 API key 与项目权限');
  assert.equal(liveCallStatusText('failed', 'zh-CN', 'quota'), '语音服务额度不足或尚未启用计费');
  assert.equal(liveCallStatusText('failed', 'zh-CN', 'rate_limited'), '语音服务请求过多，请稍后重试');
  assert.equal(liveCallStatusText('failed', 'zh-CN', 'configuration'), '语音服务拒绝了本次请求，请检查模型、语音和通话设置');
  assert.equal(liveCallStatusText('failed', 'zh-CN', 'provider_unavailable'), '语音服务暂时不可用，请稍后重试');
  assert.equal(liveCallStatusText('failed', 'zh-CN', 'microphone'), '无法使用麦克风，请检查浏览器权限');
  assert.equal(liveCallEmptyTranscriptText('active', 'en'), 'Waiting for speech…');
  assert.equal(liveCallEmptyTranscriptText('ended', 'en'), 'No speech was transcribed.');
  assert.equal(liveCallEmptyTranscriptText('interrupted', 'zh-CN'), '本次通话没有语音转写。');
});


test('an early hang-up retains its provisional call identity through terminal presentation', () => {
  assert.equal(hasDurableCallBinding({ call_id: 'preparing-call', call_epoch: 1 }), false);
  assert.equal(hasDurableCallBinding({ call_id: 'call-1', call_epoch: 1 }), true);
});

test('hangup stays retryable after uncertain closure while other controls remain disabled', () => {
  assert.deepEqual(liveCallControlsDisabled('ending', true, false), { other: true, hangup: true });
  assert.deepEqual(liveCallControlsDisabled('ending', false, true), { other: true, hangup: false });
  assert.deepEqual(liveCallControlsDisabled('active', false, false), { other: false, hangup: false });
});

test('elapsed duration bounded at zero', () => {
  assert.equal(elapsedLabel(-5000), '0:00');
  assert.equal(elapsedLabel(65000), '1:05');
});

test('live transcript scrolls to the newest visible caption', () => {
  const transcript = { scrollHeight: 960, clientHeight: 220, scrollTop: 120 };
  assert.equal(scrollLiveTranscriptToLatest(transcript), true);
  assert.equal(transcript.scrollTop, 740);
  assert.equal(scrollLiveTranscriptToLatest(null), false);
  assert.equal(isLiveTranscriptNearLatest(transcript), true);
  transcript.scrollTop=600;
  assert.equal(isLiveTranscriptNearLatest(transcript), false);
  assert.equal(isLiveTranscriptNearLatest(null), true);
});

test('recovering is a canonical nonterminal call phase', () => {
  const recoverable = { ...state(), phase: 'recovering' };
  const active = applyCallEvent(recoverable, {
    scope, sequence: 500, kind: 'call.state', detail: { phase: 'active' },
  });
  assert.equal(active.phase, 'active');
});

test('configured service is not presented as verified and availability causes remain localized', () => {
  const configured = { available: true, protocol_version: '1.0' };
  assert.equal(liveCallAvailability(configured).state, 'unverified');
  for (const language of liveCallLocales) {
    const verified = { ...configured, availability: { state: 'available', reason: null } };
    assert.notEqual(liveCallAvailabilityText(configured, language), liveCallAvailabilityText(verified, language));
    const expired = { available: false, unavailable_reason: 'live_provider_key_expired' };
    const missing = { available: false, unavailable_reason: 'live_credential_unavailable' };
    assert.notEqual(liveCallAvailabilityText(expired, language), liveCallAvailabilityText(missing, language));
    assert.ok(liveCallAvailabilityText(expired, language).length > 10);
  }
  assert.equal(liveCallAvailabilityText(configured, 'frozen-language'),
    liveCallAvailabilityText(configured, 'en'));
});

test('interpretation captions merge mid-sentence chunks into paragraphs and split on pause or script switch', () => {
  let s = { ...state(), phone: { entrypoint: 'translate', mode: 'interpretation' } };
  const chunks = [
    { id: 't1', seq: 1, start: 129000, end: 135000, text: 'Because there is a very large number of people,' },
    { id: 't2', seq: 2, start: 138500, end: 144000, text: 'the demand keeps growing every year.' },
    { id: 't3', seq: 3, start: 150000, end: 154000, text: 'Now let us look at the next topic.' },
    { id: 't4', seq: 4, start: 155000, end: 158000, text: '接下来我们看看中文部分的翻译，' },
    { id: 't5', seq: 5, start: 161000, end: 164000, text: '这里不需要额外插空格。' },
  ];
  for (const c of chunks) {
    s = applyCallEvent(s, {
      scope, sequence: c.seq, kind: 'transcript.fragment',
      detail: { provider_event_id: c.id, speaker: 'assistant', text: c.text, start_ms: c.start, end_ms: c.end },
    });
  }
  const rows = projectTranscriptRows(s);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].text, 'Because there is a very large number of people, the demand keeps growing every year.');
  assert.equal(rows[0].start_ms, 129000);
  assert.equal(rows[1].text, 'Now let us look at the next topic.');
  assert.equal(rows[2].text, '接下来我们看看中文部分的翻译，这里不需要额外插空格。');

  // Overlapping user source between two translations preserves chronological 3-row order (matches HASHI).
  let s2 = { ...state(), phone: { entrypoint: 'translate', mode: 'interpretation' } };
  const interleaved = [
    { id: 'i1', seq: 1, speaker: 'assistant', start: 0, end: 1000, text: 'First translation,' },
    { id: 'i2', seq: 2, speaker: 'user', start: 900, end: 2200, text: 'Overlapping source' },
    { id: 'i3', seq: 3, speaker: 'assistant', start: 1500, end: 2500, text: 'second translation.' },
  ];
  for (const c of interleaved) {
    s2 = applyCallEvent(s2, {
      scope, sequence: c.seq, kind: 'transcript.fragment',
      detail: { provider_event_id: c.id, speaker: c.speaker, text: c.text, start_ms: c.start, end_ms: c.end },
    });
  }
  assert.deepEqual(projectTranscriptRows(s2).map(r => r.text), [
    'First translation,',
    'Overlapping source',
    'second translation.',
  ]);
});
