import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import {
  conversationLoadLabel, conversationPreview, conversationRows,
  conversationSummary, conversationTime, draftPreviewText, isConversationAgentWorking,
  isConversationMessage, isShadowAgentAwaitingReply, visibleConversationRows,
} from './conversationPolicy.js';
import { getChatExperienceText } from './chatExperienceText.js';
import { normalizeMessages } from '../chat-panel/messagePolicy.js';
import { composeChatPathTurn } from '../../../server/chat_path_attachments.js';
import { parseTranscriptText } from '../../../server/transcript_policy.js';
import { normalizeConversationPreviewPayload } from '../workbench-runtime/conversationPreviewIndexPolicy.js';
import {
  insightAgentDisplayName,
  insightMissingText,
  insightsTranscriptRevision,
  resolveAgentWorkzone,
} from './chatInsightsPolicy.js';

const message = (content, timestamp, extra = {}) => ({ role: 'assistant', content, timestamp, ...extra });
const text = getChatExperienceText('en');

test('recent conversations sort by original message time, without mutating registry order', () => {
  const agents = Object.freeze([{ id: 'a' }, { id: 'b' }, { id: 'empty' }]);
  const state = { a: { messages: [message('older', '2026-09-10T12:00:00Z')] },
    b: { messages: [message('newer', '2026-09-11T12:00:00Z')] } };
  assert.deepEqual(conversationRows(agents, state).map((row) => row.agent.id), ['b', 'a', 'empty']);
  assert.deepEqual(agents.map((agent) => agent.id), ['a', 'b', 'empty']);
  assert.equal(conversationRows(agents, state)[0].preview, 'newer');
});

test('opening a conversation or changing status/model cannot reorder tied rows', () => {
  const agents = [{ id: 'b', online: true }, { id: 'a', online: false }];
  const state = { a: { messages: [message('A', '2026-01-01T00:00:00Z')] },
    b: { messages: [message('B', '2026-01-01T00:00:00Z')] } };
  assert.deepEqual(conversationRows(agents, state).map((row) => row.agent.id), ['b', 'a']);
  assert.deepEqual(conversationRows(agents.map((a) => ({ ...a, online: !a.online, model: 'other' })), state)
    .map((row) => row.agent.id), ['b', 'a']);
});

test('chat visibility hides inactive and deliberately stopped agents, but keeps unexpected outages', () => {
  const agents = Object.freeze([
    { id: 'active', isActive: true, online: true },
    { id: 'offline', isActive: true, online: false },
    { id: 'stopped', isActive: true, online: false, status: 'stopped' },
    { id: 'inactive', isActive: false, online: false },
  ]);
  const rows = conversationRows(agents);
  assert.equal(visibleConversationRows(rows, true), rows);
  assert.deepEqual(
    visibleConversationRows(rows, false).map((row) => row.agent.id),
    ['active', 'offline'],
  );
  assert.deepEqual(agents.map((agent) => agent.id), ['active', 'offline', 'stopped', 'inactive']);
});

test('chat working preview lets an exact terminal request override a delayed agent snapshot', () => {
  const finished = {
    isTyping: false,
    sessionId: 'ses-current',
    contextGeneration: 4,
    requestPresentations: {
      'req-finished': {
        requestId: 'req-finished', phase: 'complete', executionTerminal: true,
        sessionId: 'ses-current', contextGeneration: 4,
      },
    },
    messages: [message('done', '2026-10-17T08:09:00Z', {
      requestId: 'req-finished', kind: 'final', sessionId: 'ses-current', contextGeneration: 4,
    })],
  };

  assert.equal(isConversationAgentWorking({
    is_generating: true,
    current_request_meta: {
      request_id: 'req-finished', hashi_session_id: 'ses-current', context_generation: 4,
    },
  }, finished), false);
  assert.equal(isConversationAgentWorking({
    is_generating: true,
    current_request_meta: { request_id: 'req-other' },
  }, finished), true);
  assert.equal(isConversationAgentWorking({
    is_generating: true,
    current_request_meta: { request_id: 'req-finished', hashi_session_id: 'ses-other' },
  }, finished), true);
  assert.equal(isConversationAgentWorking({
    is_generating: true,
    current_request_meta: { request_id: 'req-finished' },
  }, { ...finished, isTyping: true, activeRequestId: 'req-next' }), true);
  assert.equal(isConversationAgentWorking({}, { isTyping: true }), true);
  assert.equal(isConversationAgentWorking({ is_generating: true }, {}), true);
  assert.equal(isConversationAgentWorking({ online: true }, { isTyping: false }), false);
  assert.equal(isConversationAgentWorking({ is_generating: false }, undefined), false);
});

test('terminal local requests release a leftover typing flag without stopping a newer Run', () => {
  const base = { isTyping: true, activeRequestId: 'req-ended', sessionId: 'session-a',
    contextGeneration: 2, messages: [] };
  for (const phase of ['complete', 'failed', 'cancelled']) {
    const ended = { ...base, requestPresentations: {
      'req-ended': { phase, executionTerminal: true, sessionId: 'session-a', contextGeneration: 2 },
    } };
    for (const current_request_meta of [null, {}, { request_id: 'older' }]) {
      assert.equal(isConversationAgentWorking({ is_generating: false, current_request_meta }, ended), false);
    }
    assert.equal(isConversationAgentWorking({ is_generating: true,
      current_request_meta: { request_id: 'req-new', hashi_session_id: 'session-a', context_generation: 2 } }, ended), true);
    assert.equal(isConversationAgentWorking({ is_generating: false }, {
      ...ended, activeRequestId: 'req-new',
    }), true);
    for (const mismatch of [{ sessionId: 'other' }, { contextGeneration: 3 },
      { sessionId: undefined }, { contextGeneration: undefined }, { executionTerminal: false }]) {
      assert.equal(isConversationAgentWorking({ is_generating: false }, {
        ...base, requestPresentations: { 'req-ended': { ...ended.requestPresentations['req-ended'], ...mismatch } },
      }), true);
    }
  }
  // Rendered prose/final delivery alone cannot retire an unconfirmed local Run.
  assert.equal(isConversationAgentWorking({ is_generating: false }, { ...base,
    messages: [{ role: 'assistant', content: 'looks complete', kind: 'final', requestId: 'req-ended' }],
  }), true);
});

test('outgoing messages promote a chat, transient assistant commentary does not', () => {
  const official = message('answer', '2026-01-01T00:00:00Z');
  const transient = message('tool still working', '2026-09-12T00:00:00Z', { activityTransient: true });
  assert.equal(conversationSummary([official, transient]).message, official);
  for (const item of [transient, { ...transient, activityTransient: false, source: 'request-activity:commentary' },
    { ...transient, activityTransient: false, source: 'system', hidden: true }, { ...official, role: 'thinking' }]) {
    assert.equal(isConversationMessage(item), false);
  }
  const outgoing = message('new question', '2026-09-12T00:00:00Z', { role: 'user', optimistic: true });
  assert.equal(conversationSummary([official, outgoing]).message, outgoing);
});

test('out-of-order history uses the same latest official message for preview and timestamp', () => {
  const older = message('old', '2026-01-01T03:00:00+10:00');
  const newer = message('new', '2026-01-01T01:00:00Z');
  const summary = conversationSummary([newer, older]);
  assert.equal(summary.message, newer);
  assert.equal(summary.timestamp, '2026-01-01T01:00:00.000Z');
});

test('a request final replaces its own newer-looking input in either arrival order', () => {
  const scope = { requestId: 'req-preview', sessionId: 'ses-preview', contextGeneration: 2 };
  const input = message('new question', '2026-10-03T02:02:59Z', { ...scope, role: 'user', optimistic: true });
  const older = message('previous answer', '2026-10-03T02:01:30Z');
  for (const timestamp of ['2026-10-03T02:02:00Z', null]) {
    const final = message('the actual final answer', timestamp, { ...scope, kind: 'final' });
    for (const messages of [[older, input, final], [final, input, older], [input, older, final]]) {
      const summary = conversationSummary(messages);
      assert.equal(summary.message, final);
      assert.equal(summary.preview, 'the actual final answer');
      assert.equal(summary.time, conversationTime(timestamp), 'Never invent the final message time from the input');
    }
    const nextInput = message('next request', '2026-10-03T02:03:00Z', { ...scope, role: 'user', requestId: 'req-next' });
    assert.equal(conversationSummary([nextInput, final, input]).message, nextInput);
  }
});

test('final precedence requires the exact request and compatible conversation scope', () => {
  const input = message('new question', '2026-10-03T02:02:59Z', {
    role: 'user', requestId: 'req-preview', sessionId: 'ses-preview', contextGeneration: 2, runId: 'run-preview',
  });
  for (const mismatch of [{ requestId: 'req-other' }, { sessionId: 'ses-other' },
    { contextGeneration: 3 }, { runId: 'run-other' }, { activityTransient: true },
    { presentationOnly: true }, { source: 'request-activity:commentary' }, { kind: 'provisional' }]) {
    const unrelated = message('must not replace input', '2026-10-03T02:02:00Z', {
      ...input, role: 'assistant', kind: 'final', timestamp: '2026-10-03T02:02:00Z', ...mismatch,
    });
    assert.equal(conversationSummary([input, unrelated]).message, input);
  }
  const acceptedOptimistic = { ...input, sessionId: null, contextGeneration: null, runId: null };
  const final = { ...input, role: 'assistant', kind: 'final', timestamp: '2026-10-03T02:02:00Z' };
  assert.equal(conversationSummary([acceptedOptimistic, final]).message, final);
});

test('invalid or missing timestamps stay missing rather than becoming the load time', () => {
  for (const value of [null, undefined, '', 'broken', Infinity, -1]) assert.equal(conversationTime(value), null);
  assert.equal(conversationTime(1700000000), 1700000000000);
  const summary = conversationSummary([message('untimed', null)]);
  assert.equal(summary.timestamp, '');
  assert.equal(summary.preview, 'untimed');
  const rows = conversationRows([{ id: 'u' }, { id: 't' }], {
    u: { messages: [message('untimed', null)] }, t: { messages: [message('timed', '2020-01-01')] },
  });
  assert.equal(rows[0].agent.id, 't');
});

test('previews remove common formatting but preserve plaintext, paths and inline content', () => {
  assert.equal(conversationPreview(message('**Hello**\n[read this](https://example.org) `code`', null)), 'Hello read this code');
  assert.equal(conversationPreview(message('C:\\Users\\name\\my_file.js', null)), 'C:\\Users\\name\\my_file.js');
  assert.equal(conversationPreview(message('**literal**', null, { contentFormat: 'plain-text' })), '**literal**');
  assert.equal(conversationPreview(message('<b>Ready</b><br>Done &amp; safe', null, { contentFormat: 'telegram-html' })), 'Ready Done & safe');
  assert.equal(conversationPreview(message('```js\nconst a = 1;\n```', null)), 'const a = 1;');
  assert.ok(conversationPreview(message('x'.repeat(100000), null)).length <= 280);
});

test('loading, inactive, empty and failed are not disguised as an agent ID', () => {
  assert.equal(conversationLoadLabel(undefined, text), text.chatHistoryLoading);
  assert.equal(conversationLoadLabel({ historyStatus: 'deferred' }, text), text.chatHistoryDeferred);
  assert.equal(conversationLoadLabel({ historyStatus: 'error' }, text), text.chatHistoryFailed);
  assert.equal(conversationLoadLabel({ historyStatus: 'error' }, text, true), text.chatHistoryStale);
  assert.equal(conversationLoadLabel({ historyStatus: 'ready', hasTranscriptSnapshot: true }, text), text.chatHistoryEmpty);
  assert.equal(conversationLoadLabel({ historyStatus: 'inactive' }, text), text.chatHistoryInactive);
  assert.equal(conversationLoadLabel({ historyStatus: 'deferred',
    previewSummary: { indexed: true, preview: '' } }, text), text.chatHistoryEmpty);
});

test('conversation preview cannot stay cached when a transcript array is revised in place', () => {
  const messages = [message('old answer', '2026-01-01')];
  assert.equal(conversationSummary(messages).preview, 'old answer');
  messages.push(message('authoritative final', '2026-01-02'));
  assert.equal(conversationSummary(messages).preview, 'authoritative final');
});

test('deferred conversations use the Workbench preview index until an authoritative transcript is loaded', () => {
  const indexed = { indexed: true, preview: 'cached preview', time: Date.parse('2026-10-14T04:00:00Z'),
    timestamp: '2026-10-14T04:00:00.000Z' };
  assert.equal(conversationRows([{ id: 'a' }], {
    a: { messages: [], historyStatus: 'deferred', previewSummary: indexed },
  })[0].preview, 'cached preview');
  assert.equal(conversationRows([{ id: 'a' }], {
    a: { messages: [message('live transcript', '2026-10-14T04:01:00Z')],
      hasTranscriptSnapshot: true, previewSummary: indexed },
  })[0].preview, 'live transcript');
  assert.equal(conversationRows([{ id: 'a' }], {
    a: { messages: [], hasTranscriptSnapshot: true, historyStatus: 'ready', previewSummary: indexed },
  })[0].preview, '', 'an authoritative empty transcript clears a stale indexed preview');
});

test('chat insights list the overview workzone and every configured registry slot', () => {
  assert.deepEqual(resolveAgentWorkzone({}, { path: '/overview', mode: 'explicit', path_kind: 'posix', execution_platform: 'linux' }), [
    { slot_id: 'main', path: '/overview', explicit: true, isMain: true, pathKind: 'posix', executionPlatform: 'linux' },
  ]);
  const agent = { workzone_state: { slots: [
    { slot_id: 'secondary', path: '\\\\wsl.localhost\\Ubuntu\\home\\user\\project', enabled: true, available: true, path_kind: 'wsl_unc', execution_platform: 'windows' },
    { slot_id: 'main', path: 'C:\\workspace\\main', enabled: true, available: true, path_kind: 'windows_drive', execution_platform: 'windows' },
    { slot_id: 'disabled', path: '/disabled', enabled: false, available: true },
    { slot_id: 'unavailable', path: '/unavailable', enabled: true, available: false },
    { slot_id: 'empty', path: '   ', enabled: true, available: true },
  ] } };
  assert.deepEqual(resolveAgentWorkzone(agent, { active: false }), [
    { slot_id: 'main', path: 'C:\\workspace\\main', explicit: true, isMain: true, pathKind: 'windows_drive', executionPlatform: 'windows' },
    { slot_id: 'secondary', path: '\\\\wsl.localhost\\Ubuntu\\home\\user\\project', explicit: true, isMain: false, pathKind: 'wsl_unc', executionPlatform: 'windows' },
    { slot_id: 'disabled', path: '/disabled', explicit: true, isMain: false, enabled: false, pathKind: null, executionPlatform: null },
    { slot_id: 'unavailable', path: '/unavailable', explicit: true, isMain: false, available: false, pathKind: null, executionPlatform: null },
  ]);
  assert.deepEqual(resolveAgentWorkzone({ workzone_state: { slots: [] } }), []);
  assert.deepEqual(resolveAgentWorkzone({ workzone_state: { slots: [
    { slot_id: 'off', path: '/x', enabled: false, available: true },
    { slot_id: 'gone', path: '/y', enabled: true, available: false },
  ] } }), [
    { slot_id: 'off', path: '/x', explicit: true, isMain: false, enabled: false, pathKind: null, executionPlatform: null },
    { slot_id: 'gone', path: '/y', explicit: true, isMain: false, available: false, pathKind: null, executionPlatform: null },
  ]);
});

test('chat insights prefer current registry workzones over a stale overview path', () => {
  const agent = { workzone_state: { slots: [
    { slot_id: '1', path: 'C:\\workspace\\attached', enabled: true, available: true },
    { slot_id: 'main', path: 'C:\\workspace\\current', enabled: true, available: true },
  ] } };

  assert.deepEqual(resolveAgentWorkzone(agent, { active: true, path: 'C:\\workspace\\stale' }), [
    { slot_id: 'main', path: 'C:\\workspace\\current', explicit: true, isMain: true, pathKind: null, executionPlatform: null },
    { slot_id: '1', path: 'C:\\workspace\\attached', explicit: true, isMain: false, pathKind: null, executionPlatform: null },
  ]);
  assert.deepEqual(
    resolveAgentWorkzone(
      { workzone_state: { slots: [] } },
      { active: true, path: 'C:\\workspace\\stale' },
    ),
    [],
  );
});

test('chat insights prefer a newer authoritative overview revision over stale registry state', () => {
  const agent = { workzone_state: { revision: 1, slots: [
    { slot_id: 'main', path: 'C:\\workspace\\stale', enabled: true, available: true },
  ] } };
  const overview = { revision: 2, slots: [
    { slot: 'main', path: 'C:\\workspace\\current', enabled: true, available: true },
    { slot: '3', path: 'C:\\workspace\\attached', enabled: true, available: true },
  ] };

  assert.deepEqual(resolveAgentWorkzone(agent, overview), [
    { slot_id: 'main', path: 'C:\\workspace\\current', explicit: true, isMain: true, pathKind: null, executionPlatform: null },
    { slot_id: '3', path: 'C:\\workspace\\attached', explicit: true, isMain: false, pathKind: null, executionPlatform: null },
  ]);
  assert.equal(resolveAgentWorkzone(
    { workzone_state: { revision: 3, slots: agent.workzone_state.slots } },
    overview,
  )[0].path, 'C:\\workspace\\stale');
});

test('chat insights refresh only when a committed conversation edge changes', () => {
  assert.equal(insightsTranscriptRevision(null), '::0:');
  const base = {
    sessionId: 'session-a',
    contextGeneration: 4,
    messages: [
      { role: 'user', messageRef: 'message-1', content: '/workzone C:\\project' },
      { role: 'assistant', messageRef: 'preview-1', content: 'working', activityTransient: true },
    ],
  };
  const initial = insightsTranscriptRevision(base);
  assert.equal(insightsTranscriptRevision({
    ...base,
    messages: [...base.messages.slice(0, 1), { ...base.messages[1], content: 'still working' }],
  }), initial);
  assert.notEqual(insightsTranscriptRevision({
    ...base,
    messages: [...base.messages, { role: 'assistant', messageRef: 'message-2', content: 'updated' }],
  }), initial);
});

test('loaded insight sections never remain disguised as loading when a field is unavailable', () => {
  const ui = { insightsLoading: 'loading', insightsUnavailableValue: 'unavailable' };
  assert.equal(insightMissingText(null, false, ui), 'loading');
  assert.equal(insightMissingText({}, false, ui), 'unavailable');
  assert.equal(insightMissingText(null, true, ui), 'unavailable');
});

test('chat insights identity follows the current projected Agent instead of a stale overview snapshot', () => {
  assert.equal(insightAgentDisplayName(
    { id: 'mimi', name: 'mimi', displayName: '咪咪' },
    { id: 'mimi', display_name: 'Stale Mimi' },
  ), '咪咪');
  assert.equal(insightAgentDisplayName(
    { id: 'mimi', name: 'mimi' },
    { id: 'mimi', display_name: 'Overview Mimi' },
  ), 'Overview Mimi');
});

test('chat experience copy covers active locales and preserves frozen locale fallback', () => {
  for (const locale of ['en', 'ja', 'zh-CN', 'zh-TW']) {
    const localized = getChatExperienceText(locale);
    assert.deepEqual(Object.keys(localized), Object.keys(text));
    assert.ok(Object.values(localized).every((value) => typeof value === 'string' && value.trim()));
  }
  for (const locale of ['en-AU', 'ar', 'de', 'fr', 'ko', 'ru', 'unknown']) assert.equal(getChatExperienceText(locale), text);
});

test('draftPreviewText truncates and cleans markdown formatting like conversationPreview', () => {
  assert.equal(draftPreviewText(''), '');
  assert.equal(draftPreviewText(null), '');
  assert.equal(draftPreviewText('   '), '');
  assert.equal(draftPreviewText('Hello **world**'), 'Hello world');
  assert.equal(draftPreviewText('# Header\nLine 2'), 'Header Line 2');
});

test('conversationRows populates hasDraft and draftText when drafts map provided', () => {
  const agents = [{ id: 'a' }, { id: 'b' }];
  const state = { a: { messages: [message('last answer', '2026-01-01T00:00:00Z')] } };
  const drafts = { a: 'unsent draft for A', b: '   ' };
  const rows = conversationRows(agents, state, {}, drafts);
  const rowA = rows.find(r => r.agent.id === 'a');
  const rowB = rows.find(r => r.agent.id === 'b');
  assert.equal(rowA.hasDraft, true);
  assert.equal(rowA.draftText, 'unsent draft for A');
  assert.equal(rowA.preview, 'last answer');
  assert.equal(rowB.hasDraft, false);
  assert.equal(rowB.draftText, '');
});

test('draft activity participates in recency without replacing the displayed message timestamp', () => {
  const agents = [{ id: 'answered' }, { id: 'drafting' }];
  const state = {
    answered: { messages: [message('new answer', '2026-09-19T02:00:00Z')] },
    drafting: { messages: [message('old answer', '2026-09-19T00:00:00Z')] },
  };
  const recentDraft = {
    drafting: { text: 'new question', activityAt: '2026-09-19T03:00:00Z' },
  };
  const oldDraft = {
    drafting: { text: 'old question', activityAt: '2026-09-19T01:00:00Z' },
  };

  const promoted = conversationRows(agents, state, {}, recentDraft);
  assert.deepEqual(promoted.map(row => row.agent.id), ['drafting', 'answered']);
  assert.equal(promoted[0].timestamp, '2026-09-19T00:00:00.000Z');
  assert.equal(promoted[0].draftText, 'new question');
  assert.deepEqual(conversationRows(agents, state, {}, oldDraft).map(row => row.agent.id), ['answered', 'drafting']);
  assert.deepEqual(conversationRows(agents, state).map(row => row.agent.id), ['answered', 'drafting']);
});

test('an archived HChat reply stays a public conversation bubble', () => {
  const reply = message('done, merged at noon', '2026-11-30T12:00:00Z', {
    presentation_channel: 'hchat-reply',
    history_eligible: true,
  });
  assert.equal(isConversationMessage(reply), true);
  assert.equal(conversationPreview(reply), 'done, merged at noon');
});

test('workbench-only admin notices move the conversation preview without admitting private notices', () => {
  const receipt = message('📥 小禾已收到消息，正在处理…', '2026-12-02T23:52:00Z', { channel: 'final', kind: 'final' });
  const notify = (extra) => message('老板，Dark Factory v2 第 3 单合并落地！', '2026-12-02T23:53:22Z', {
    presentationOnly: true, ...extra });
  for (const extra of [
    // Text notice from POST /api/admin/notify {workbench_only:true}.
    { channel: 'notification', source: 'frontend.runtime_notice' },
    // Media notice: HASHI keeps the caption in attachments[], never in the body.
    { presentationChannel: 'notification', source: 'workbench.explicit-media',
      attachments: [{ caption: '老板，Dark Factory v2 第 3 单合并落地！', semantic_role: 'audio_attachment' }] },
  ]) {
    const summary = conversationSummary([receipt, notify(extra)]);
    assert.equal(summary.preview, '老板，Dark Factory v2 第 3 单合并落地！', JSON.stringify(extra));
    assert.equal(summary.timestamp, '2026-12-02T23:53:22.000Z', JSON.stringify(extra));
  }
  // The same channel stays private when the notice itself is marked private.
  for (const extra of [{ hidden: true }, { presentationEnabled: false }]) {
    const notice = notify({ channel: 'notification', source: 'frontend.runtime_notice', ...extra });
    assert.equal(isConversationMessage(notice), false, JSON.stringify(extra));
    assert.equal(conversationSummary([receipt, notice]).preview, '📥 小禾已收到消息，正在处理…', JSON.stringify(extra));
  }
});

test('a captioned media notice previews from its attachment caption and time', () => {
  const receipt = message('📥 小禾已收到消息，正在处理…', '2026-12-02T23:52:00Z', { channel: 'final', kind: 'final' });
  // The canonical shape from publish_frontend_media_notification: text "", the copy
  // only in content[].caption, projected to attachments[].caption.
  const media = message('', '2026-12-02T23:53:22Z', { presentationChannel: 'notification',
    source: 'workbench.explicit-media', presentationOnly: true,
    attachments: [{ attachment_id: 'attachment-voice', modality: 'audio', filename: 'voice-notice.mp3',
      caption: '老板，Dark Factory v2 第 3 单合并落地！', semantic_role: 'audio_attachment' }] });
  assert.equal(isConversationMessage(media), true);
  assert.equal(conversationPreview(media), '老板，Dark Factory v2 第 3 单合并落地！');
  const summary = conversationSummary([receipt, media]);
  assert.equal(summary.preview, '老板，Dark Factory v2 第 3 单合并落地！');
  assert.equal(summary.timestamp, '2026-12-02T23:53:22.000Z');

  // A voice-transport echo has no visible copy of its own and must not move the preview.
  const transport = { ...media, attachments: [{ ...media.attachments[0], semantic_role: 'voice_message' }] };
  assert.equal(conversationSummary([receipt, transport]).preview, '📥 小禾已收到消息，正在处理…');
  // Private media stays excluded by the same flags as text notices.
  for (const flags of [{ hidden: true }, { presentationEnabled: false }]) {
    const hidden = { ...media, ...flags };
    assert.equal(isConversationMessage(hidden), false, JSON.stringify(flags));
    assert.equal(conversationSummary([receipt, hidden]).preview, '📥 小禾已收到消息，正在处理…', JSON.stringify(flags));
  }
});
test('a shadow relay shows typing until its out-of-band reply arrives', () => {
  const now = Date.parse('2026-12-03T04:00:00Z');
  const ask = { role: 'user', content: 'is port 40729 listening?', timestamp: '2026-12-03T03:59:00Z' };
  // HASHI's zero-LLM reply is only the inbox delivery acknowledgement.
  const ack = message('📥 Delivered to shadow inbox (message_20261203_035901_1.md).',
    '2026-12-03T03:59:01Z', { channel: 'final', kind: 'final' });
  // `/api/admin/notify` publishes the real answer on the notification channel.
  const reply = message('Port 40729 is listening.', '2026-12-03T03:59:50Z',
    { channel: 'notification', history_eligible: false });
  const voiced = message('', '2026-12-03T03:59:52Z', { presentationChannel: 'notification',
    source: 'workbench.explicit-media', presentationOnly: true,
    attachments: [{ modality: 'audio', filename: 'briefing.wav',
      caption: 'Port 40729 is listening.', semantic_role: 'audio_attachment' }] });
  const shadow = { id: 'shadow-agent', active_backend: 'shadow' };

  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [ask] }, now), true);
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [ask, ack] }, now), true);
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [ask, ack, reply] }, now), false);
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [ask, ack, voiced] }, now), false);
  // An HChat reply archived into the same conversation is an answer too.
  assert.equal(isShadowAgentAwaitingReply(shadow,
    { messages: [ask, ack, message('done', '2026-12-03T03:59:53Z', { channel: 'hchat-reply' })] }, now), false);
  // Same shapes, ordinary agent: unchanged behaviour.
  assert.equal(isShadowAgentAwaitingReply({ id: 'ai', activeBackend: 'her-v3' }, { messages: [ask, ack] }, now), false);
  assert.equal(isShadowAgentAwaitingReply({ id: 'ai', engine: 'codex-cli' }, { messages: [ask] }, now), false);
});

test('the shadow wait is bounded and needs an unanswered question', () => {
  const shadow = { id: 'shadow-agent', backend: 'shadow' };
  const ask = { role: 'user', content: 'still there?', timestamp: '2026-12-03T03:00:00Z' };
  const ack = message('📥 Delivered to shadow inbox (message_x.md).', '2026-12-03T03:00:02Z',
    { channel: 'final', kind: 'final' });
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [ask, ack] }, Date.parse('2026-12-03T03:10:00Z')), true);
  // Sixteen minutes later the conversation must stop spinning.
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [ask, ack] }, Date.parse('2026-12-03T03:16:00Z')), false);
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [ack] }, Date.parse('2026-12-03T03:01:00Z')), false);
  assert.equal(isShadowAgentAwaitingReply(shadow, {}, Date.parse('2026-12-03T03:01:00Z')), false);
  // A private notice is not visible and therefore cannot end the wait.
  const hidden = message('internal', '2026-12-03T03:00:03Z', { channel: 'notification', hidden: true });
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [ask, ack, hidden] }, Date.parse('2026-12-03T03:01:00Z')), true);
});

test('the chat list and transcript share the shadow waiting state', () => {
  const recent = new Date(Date.now() - 60_000).toISOString();
  const shadow = { id: 'shadow-agent', active_backend: 'shadow' };
  const ask = { role: 'user', content: 'ping', timestamp: recent };
  const ack = message('📥 Delivered to shadow inbox (message_y.md).', recent, { channel: 'final', kind: 'final' });
  assert.equal(isConversationAgentWorking(shadow, { messages: [ask, ack] }), true);
  assert.equal(isConversationAgentWorking({ id: 'ai', activeBackend: 'her-v3' }, { messages: [ask, ack] }), false);
  assert.equal(isConversationAgentWorking(shadow, { messages: [ask, ack], isTyping: true }), true);
});

test('a rejected send leaves nothing waiting on the relay', () => {
  const now = Date.parse('2026-12-03T04:00:00Z');
  const shadow = { id: 'shadow-agent', active_backend: 'shadow' };
  const accepted = { role: 'user', content: 'is port 40729 listening?', timestamp: '2026-12-03T03:59:00Z' };
  // The bubble `/api/chat` failure leaves behind: kept, visibly marked failed.
  const rejected = { ...accepted, optimistic: true, optimisticId: 'optimistic-1',
    deliveryState: 'failed', deliveryError: { code: 'send_failed' } };
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [accepted] }, now), true);
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [rejected] }, now), false);
  // A stale acknowledgement cannot revive the rejected question either.
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [rejected,
    message('📥 Delivered to shadow inbox (message_z.md).', '2026-12-03T03:59:05Z',
      { channel: 'final', kind: 'final' })] }, now), false);
  // An accepted resend is a real open question again.
  assert.equal(isShadowAgentAwaitingReply(shadow,
    { messages: [{ ...rejected, deliveryState: 'accepted' }] }, now), true);
});

test('HASHI system receipts do not end the shadow wait, the relayed answer does', () => {
  const now = Date.parse('2026-12-03T06:00:00Z');
  const shadow = { id: 'shadow-agent', active_backend: 'shadow' };
  const ask = { role: 'user', content: 'check the build', timestamp: '2026-12-03T05:58:00Z' };
  const ack = message('📥 Delivered to shadow inbox (message_20261203_055801_1.md).',
    '2026-12-03T05:58:01Z', { channel: 'final', kind: 'final' });
  const receipt = (extra = {}) => message('✅ LAB has restarted and is back online.',
    '2026-12-03T05:58:30Z', { channel: 'notification', presentationOnly: true,
      contentFormat: 'plain-text', kind: 'system-receipt', ...extra });
  // POST /api/admin/notify {message_key: 'api.restart.completed'} renders HASHI's
  // own receipt on the same channel/source/format as a reply; only the publisher's
  // label separates them (Bazza1982/HASHI#344).
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [ask, ack, receipt()] }, now), true);
  // Remote's _notify_restart_result sends message_key plus the Workbench origin
  // it was asked from, so the receipt is published through HASHI's origin
  // branch: same text, telegram-html, and the same publisher label.
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [ask, ack, receipt({
    contentFormat: 'telegram-html',
    content: '✅ LAB has restarted and is back online.' })] }, now), true);
  // The relayed answer through the same endpoint ends the wait: Markdown (default),
  // explicit plain text, a voiced notice's caption, and an answer led by a glyph.
  for (const answer of [
    message('Port 40729 is listening.', '2026-12-03T05:59:40Z',
      { channel: 'notification', contentFormat: 'markdown' }),
    message('老板，端口 40729 在监听。', '2026-12-03T05:59:41Z',
      { channel: 'notification', contentFormat: 'plain-text' }),
    message('✅ Port 40729 is listening.', '2026-12-03T05:59:42Z',
      { channel: 'notification', contentFormat: 'plain-text' }),
    message('✅ Port 40729 is listening.', '2026-12-03T05:59:43Z',
      { channel: 'notification', contentFormat: 'markdown' }),
    // An answer relayed to that same Remote origin is indistinguishable from
    // its receipt except for the publisher's label.
    message('✅ Port 40729 is listening.', '2026-12-03T05:59:44Z',
      { channel: 'notification', contentFormat: 'telegram-html' }),
    message('', '2026-12-03T05:59:43Z', { presentationChannel: 'notification',
      source: 'workbench.explicit-media', presentationOnly: true, contentFormat: 'plain-text',
      attachments: [{ modality: 'audio', filename: 'briefing.wav',
        caption: 'Port 40729 is listening.', semantic_role: 'audio_attachment' }] }),
  ]) {
    assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [ask, ack, receipt(), answer] }, now),
      false, JSON.stringify(answer.content || answer.attachments[0].caption));
  }
  // An older HASHI that predates the label cannot be told apart at all: such a
  // notice has to count as an answer rather than holding the dots for 15 minutes.
  assert.equal(isShadowAgentAwaitingReply(shadow,
    { messages: [ask, ack, { ...receipt(), kind: undefined }] }, now), false);
  // Same receipts on an ordinary agent never light the indicator.
  assert.equal(isConversationAgentWorking({ id: 'ai', activeBackend: 'her-v3' },
    { messages: [ask, ack, receipt()] }), false);
});

test('a slash command neither opens nor answers the shadow relay wait', () => {
  const now = Date.parse('2026-12-07T07:40:00Z');
  const shadow = { id: 'shadow-agent', active_backend: 'shadow' };
  const ask = { role: 'user', content: 'is port 40729 listening?', timestamp: '2026-12-07T07:39:00Z' };
  const ack = message('📥 Delivered to shadow inbox (message_20261207_073901_1.md).',
    '2026-12-07T07:39:01Z', { channel: 'final', kind: 'final' });
  const reply = message('Port 40729 is listening.', '2026-12-07T07:39:50Z',
    { channel: 'notification', history_eligible: false });
  // /version, /status: handled inside HASHI Core, never handed to the inbox.
  const version = { role: 'user', content: '/version', timestamp: '2026-12-07T07:39:30Z', channel: 'command' };

  // Idle: a command is not a question the relay owes an answer to.
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [version] }, now), false);
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [ask, ack, reply, version] }, now), false);
  // Sent while a real question is open it neither answers nor replaces it.
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [ask, ack, version] }, now), true);
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [ask, version, ack] }, now), true);
  // ... and the real answer still ends the wait.
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [ask, ack, version, reply] }, now), false);
  // Padding and blank lines do not turn a command into a question.
  for (const content of ['/version  ', '\n/status\n', '/help me']) {
    assert.equal(isShadowAgentAwaitingReply(shadow,
      { messages: [{ role: 'user', content, timestamp: '2026-12-07T07:39:30Z' }] }, now), false, JSON.stringify(content));
  }
  // A message that merely starts with a slash glyph is still a question.
  assert.equal(isShadowAgentAwaitingReply(shadow,
    { messages: [{ role: 'user', content: '/ version', timestamp: '2026-12-07T07:39:30Z' }] }, now), true);
  // Ordinary agents never wait on the relay at all.
  assert.equal(isShadowAgentAwaitingReply({ id: 'ai', activeBackend: 'her-v3' }, { messages: [version] }, now), false);
});

test('the chat list stops spinning when the only ask was a command', () => {
  const recent = new Date(Date.now() - 60_000).toISOString();
  const shadow = { id: 'shadow-agent', active_backend: 'shadow' };
  const command = { role: 'user', content: '/version', channel: 'command', timestamp: recent };
  assert.equal(isConversationAgentWorking(shadow, { messages: [command] }), false);
  assert.equal(isConversationAgentWorking(shadow, { messages: [{ ...command, content: 'ping' }] }), true);
});

// The sender only routes a line through the command menu when it carries no
// attachment (shouldDispatchCommandMenu), so a "/" message sent with a file went
// out as ordinary chat to the shadow inbox and still owes a reply.
test('a slash line sent with an attachment is ordinary chat and keeps the shadow wait', () => {
  const now = Date.now();
  const shadow = { id: 'shadow-agent', active_backend: 'shadow' };
  const at = (offset) => new Date(now - offset).toISOString();
  const upload = { kind: 'file', filename: 'version-log.txt', mime_type: 'text/plain' };
  const withFile = { role: 'user', content: '/version', timestamp: at(60_000), attachments: [upload] };
  const pathOnly = { role: 'user', content: '/status', timestamp: at(60_000),
    attachments: [{ kind: 'file', filename: 'C:/logs/status.txt' }] };
  const ack = message('Delivered to shadow inbox (message_20261207_080000_1.md).', at(59_000),
    { channel: 'final', kind: 'final' });
  const reply = message('Port 40729 is listening.', at(10_000), { channel: 'notification' });

  // Uploaded and path attachments both make the line ordinary chat.
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [withFile] }, now), true);
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [pathOnly] }, now), true);
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [withFile, ack] }, now), true);
  // The relayed answer still ends the wait.
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [withFile, ack, reply] }, now), false);
  // A rejected send is visibly failed: nothing is in flight.
  assert.equal(isShadowAgentAwaitingReply(shadow,
    { messages: [{ ...withFile, deliveryState: 'failed' }] }, now), false);
  // The same bare line stays a command, in the open conversation and the list.
  const bare = { ...withFile, attachments: [] };
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [bare] }, now), false);
  assert.equal(isConversationAgentWorking(shadow, { messages: [withFile] }), true);
  assert.equal(isConversationAgentWorking(shadow, { messages: [bare] }), false);
});

// A pending send keeps its own send fact. AgentPanel creates the optimistic row
// with the text alone; the controller then stamps it with the Run it dispatched
// (markPreparedMessageAccepted) or with the chat queue id, while a command keeps
// neither. Without reading that stamp the row the user just sent looks like a
// command until the canonical transcript row arrives, and the relay wait drops.
test('a pending chat send keeps the shadow wait even when it starts with a slash', () => {
  const now = Date.now();
  const shadow = { id: 'shadow-agent', active_backend: 'shadow' };
  const at = (offset) => new Date(now - offset).toISOString();
  const pending = { optimisticId: 'optimistic-1', optimistic: true, role: 'user',
    content: '/version', timestamp: at(60_000), deliveryState: 'accepted',
    requestId: 'req_20261207_1' };
  const ack = message('Delivered to shadow inbox (message_20261207_080000_1.md).', at(59_000),
    { channel: 'final', kind: 'final' });
  const reply = message('Port 40729 is listening.', at(10_000), { channel: 'notification' });

  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [pending] }, now), true);
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [pending, ack] }, now), true);
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [pending, ack, reply] }, now), false);
  assert.equal(isConversationAgentWorking(shadow, { messages: [pending] }), true);
  // A queued send has no Run yet but was accepted by the chat queue: not a command.
  assert.equal(isShadowAgentAwaitingReply(shadow,
    { messages: [{ ...pending, requestId: null, deliveryState: 'queued', queueId: 'queue-7' }] }, now), true);
  // A rejected send is visibly failed: nothing is in flight either way.
  assert.equal(isShadowAgentAwaitingReply(shadow,
    { messages: [{ ...pending, deliveryState: 'failed' }] }, now), false);
  // A line HASHI itself labelled a command stays a command, run identity or not.
  assert.equal(isShadowAgentAwaitingReply(shadow,
    { messages: [{ role: 'user', content: '/version', channel: 'command',
      requestId: 'req_command_1', timestamp: at(30_000) }] }, now), false);
});

// The compat transcript parser strips the path-directions envelope from the
// visible text. The row has to keep the fact that those directions went with the
// send, or an old "/status" turn carrying a folder looks exactly like a command
// and loses its relay wait.
test('a path turn keeps its shadow wait after the compat transcript conversion', () => {
  const now = Date.now();
  const shadow = { id: 'shadow-agent', active_backend: 'shadow' };
  const at = (offset) => new Date(now - offset).toISOString();
  const line = JSON.stringify({ role: 'user', timestamp: at(60_000),
    text: composeChatPathTurn('/status', [{ filename: 'C:/logs', kind: 'folder', is_dir: true }]) });
  const rows = normalizeMessages(parseTranscriptText(`${line}\n`));
  const ack = message('Delivered to shadow inbox (message_20261207_080000_2.md).', at(59_000),
    { channel: 'final', kind: 'final' });
  const reply = message('Port 40729 is listening.', at(10_000), { channel: 'notification' });

  assert.equal(rows[0].content, '/status');
  assert.equal(rows[0].pathDirections, true);
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: rows }, now), true);
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [...rows, ack] }, now), true);
  assert.equal(isShadowAgentAwaitingReply(shadow, { messages: [...rows, ack, reply] }, now), false);
  // The same line with no directions is still a bare command.
  const bare = JSON.stringify({ role: 'user', timestamp: at(60_000), text: '/status' });
  assert.equal(isShadowAgentAwaitingReply(shadow,
    { messages: normalizeMessages(parseTranscriptText(`${bare}\n`)) }, now), false);
});

test('the list preview reads past an archived HChat receipt to the newest real exchange', () => {
  const summary = conversationSummary([
    message('the newest real question', '2026-12-13T01:00:00Z', { role: 'user', channel: 'user', id: 'u1' }),
    message('the newest real answer', '2026-12-13T01:01:00Z', { channel: 'final', id: 'a1' }),
    message('a receipt body nobody should read', '2026-12-13T01:02:00Z', {
      channel: 'hchat-reply', id: 'r1', hchatReplyFrom: { agent: 'kqs', instance: 'MSI' },
    }),
  ]);
  assert.equal(summary.message.id, 'a1');
  assert.equal(summary.preview, 'the newest real answer');
  assert.equal(summary.receiptOnly, false);
  assert.equal(summary.receiptSender, '');
});

test('a conversation that holds only receipts names the receipt instead of its body', () => {
  const summary = conversationSummary([
    message('a receipt body nobody should read', '2026-12-13T01:02:00Z', {
      channel: 'hchat-reply', id: 'r1', hchatReplyFrom: { agent: 'kqs', instance: 'MSI' },
    }),
  ]);
  assert.equal(summary.receiptOnly, true);
  assert.equal(summary.receiptSender, 'kqs@MSI');
  assert.equal(summary.preview, '');
});

test('a preview strips markdown markers even when the message never declared a format', () => {
  assert.equal(conversationPreview(message('please **read** the `notes`', '2026-12-13T01:00:00Z')),
    'please read the notes');
});

test('a live receipt tail uses verified sidebar history and never claims the budget edge is receipt-only', () => {
  const agent = { id: 'a' };
  const row = message('archived receipt body', '2026-12-13T01:02:00Z', {
    channel: 'hchat-reply', hchatReplyFrom: { agent: 'kqs', instance: 'MSI' },
  });
  const state = { messages: [row], hasTranscriptSnapshot: true, sessionId: 'live', contextGeneration: 2 };
  const previewSummary = { indexed: true, preview: 'previous dialogue', sessionId: 'live', contextGeneration: 2 };
  assert.equal(conversationRows([agent], { a: state })[0].receiptOnly, false);
  assert.equal(conversationRows([agent], { a: { ...state, previewSummary } })[0].preview, 'previous dialogue');
  const afterCanonicalHistory = { ...state, olderHistoryComplete: true };
  assert.equal(conversationRows([agent], { a: { ...afterCanonicalHistory, previewSummary } })[0].preview,
    'previous dialogue');
  assert.equal(conversationRows([agent], { a: afterCanonicalHistory })[0].receiptOnly, false);
  const verifiedReceipt = { ...previewSummary, preview: '', receiptOnly: true, receiptSender: 'kqs@MSI' };
  assert.equal(conversationRows([agent], {
    a: { ...afterCanonicalHistory, previewSummary: verifiedReceipt },
  })[0].receiptSender, 'kqs@MSI');
  assert.equal(conversationRows([agent], {
    a: { ...state, previewSummary: { ...previewSummary, contextGeneration: 1 } },
  })[0].preview, '');
  assert.equal(conversationRows([agent], { a: { ...state, previewHistoryComplete: true } })[0].receiptSender, 'kqs@MSI');
});

test('an indexed receipt-only conversation shows the sender label, not the body', () => {
  const time = Date.parse('2026-12-13T01:00:00Z');
  const rows = conversationRows([{ id: 'a', name: 'Angie' }], {
    a: { messages: [], previewSummary: {
      indexed: true, preview: '', receiptOnly: true, receiptSender: 'kqs@MSI',
      timestamp: '2026-12-13T01:00:00.000Z', time,
    } },
  }, {}, {});
  assert.equal(rows[0].preview, '');
  assert.equal(rows[0].receiptSender, 'kqs@MSI');
  assert.equal(rows[0].receiptOnly, true);
});

test('an indexed entry that still carries a receipt body never renders it', () => {
  const time = Date.parse('2026-12-13T01:00:00Z');
  const rows = conversationRows([{ id: 'a', name: 'Angie' }], {
    a: { messages: [], previewSummary: {
      indexed: true, preview: '**Peer says hello**', receiptOnly: true, receiptSender: 'kqs@MSI',
      timestamp: '2026-12-13T01:00:00.000Z', time,
    } },
  }, {}, {});
  assert.equal(rows[0].preview, '');
  assert.ok(!rows[0].preview.includes('Peer says hello'));
});

test('the preview index payload carries the receipt label through to the row', () => {
  const previews = normalizeConversationPreviewPayload({ ok: true, previews: {
    a: { indexed: true, preview: '', receipt_only: true, receipt_sender: 'kqs@MSI', time: 1 },
  } });
  assert.equal(previews.a.receiptOnly, true);
  assert.equal(previews.a.receiptSender, 'kqs@MSI');
});
