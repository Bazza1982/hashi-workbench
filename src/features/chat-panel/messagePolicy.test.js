import assert from 'node:assert/strict';
import test from 'node:test';

import {
  commandResultNotice,
  commandContentFormat,
  hchatReplyAuthorLabel,
  isConfirmedVoiceRecording,
  isVoiceTransportOnlyMessage,
  messageActionCapabilities,
  messagePreviewText,
  normalizeCommandMessages,
  normalizeContentFormat,
  normalizeMessages,
  requestAwaitsVoiceTranscript,
  shouldDispatchCommandMenu,
  visibleMessageAttachments,
  voiceTranscriptSent,
} from './messagePolicy.js';
import { mergeCommandMenuMessages } from '../command-menu/commandMenuPolicy.js';
import { messageTimePresentation } from './messageTimePolicy.js';
import { getChatMessageText } from './chatMessageText.js';

test('all attachment-free slash commands use the command-card transport, including telegram', () => {
  assert.equal(shouldDispatchCommandMenu('/telegram', 0, 0), true);
  assert.equal(shouldDispatchCommandMenu('/telegram on', 0, 0), true);
  assert.equal(shouldDispatchCommandMenu('/model', 0, 0), true);
  assert.equal(shouldDispatchCommandMenu('ordinary message', 0, 0), false);
  assert.equal(shouldDispatchCommandMenu('/telegram', 1, 0), false);
  assert.equal(shouldDispatchCommandMenu('/telegram', 0, 1), false);
});

test('/steer keeps the command path at any length, and an attached /steer goes out with its files', () => {
  const longSteer = `/steer ${'direction '.repeat(3000)}\nsecond paragraph`;
  assert.ok(longSteer.length > 16_384);
  assert.equal(shouldDispatchCommandMenu(longSteer, 0, 0), true);
  assert.equal(shouldDispatchCommandMenu('/steer', 0, 0), true);
  // Pure /steer or /steer with a body: any attachment routes it through chat.
  for (const text of ['/steer', '/steer review this screenshot', longSteer]) {
    assert.equal(shouldDispatchCommandMenu(text, 1, 0), false);
    assert.equal(shouldDispatchCommandMenu(text, 0, 1), false);
  }
});

test('successful commands without an authoritative message do not fabricate a transcript echo', () => {
  assert.equal(commandResultNotice({ messages: [] }), '');
  assert.equal(commandResultNotice({ result: { messages: [] } }), '');
  assert.equal(commandResultNotice({ message: 'Queued for delivery.' }), 'Queued for delivery.');
  assert.equal(commandResultNotice({ result: { message: 'Applied by HASHI.' } }), 'Applied by HASHI.');
  assert.equal(commandResultNotice({ raw: '/status output' }), '/status output');
});

test('transcript normalization preserves canonical history identity', () => {
  const [message] = normalizeMessages([{
    role: 'user', text: 'hello', canonical: true,
    session_id: 'session-a', source_sequence: 7,
  }]);
  assert.equal(message.canonical, true);
  assert.equal(message.sessionId, 'session-a');
  assert.equal(message.sourceSequence, 7);
});

test('command message normalization preserves HASHI parse mode for the renderer', () => {
  const timestamp = '2026-08-08T07:39:44.000Z';
  const messages = normalizeCommandMessages([
    { channel: 'reply', text: '<b>Status</b>\n<code>ready</code>', meta: { parse_mode: 'HTML' } },
    { channel: 'reply', text: '**Markdown**', meta: { parse_mode: 'Markdown' } },
    { channel: 'send', text: 'plain\ntext', meta: {} },
  ], timestamp);

  assert.deepEqual(messages.map((message) => message.contentFormat), [
    'telegram-html', 'markdown', 'plain-text',
  ]);
  assert.equal(messages[0].plainContent, 'Status\nready');
  assert.equal(messages[0].timestamp, timestamp);
  assert.equal(messages[2].source, 'send');
});

test('message format and preview policies fail closed to ordinary Markdown text', () => {
  assert.equal(commandContentFormat({ meta: { parse_mode: 'html' } }), 'telegram-html');
  assert.equal(commandContentFormat({ meta: { parse_mode: 'unknown' } }), 'plain-text');
  assert.equal(normalizeContentFormat('executable-html'), 'markdown');
  assert.equal(
    messagePreviewText({ content: '<b>Usage</b>', contentFormat: 'telegram-html' }),
    'Usage',
  );
});

test('command delivery has receipt identity independent of text, clock and source channel', () => {
  const receivedAt = '2026-09-12T09:57:43.000Z';
  const raw = { channel: 'reply', text: 'ready' };
  const first = normalizeCommandMessages([raw, raw], receivedAt);
  const next = normalizeCommandMessages([raw], receivedAt);
  assert.ok(first[0].deliveryReceiptId, 'each delivered response needs a local receipt identity');
  assert.equal(first[0].deliveryReceiptId, first[1].deliveryReceiptId);
  assert.notEqual(first[0].deliveryReceiptId, next[0].deliveryReceiptId);
  assert.equal(new Set([...first, ...next].map((message) => message.messageRef)).size, 3,
    'identical text in the same clock tick still represents distinct delivered items');
  for (const message of [...first, ...next]) {
    assert.equal(message.channel, 'command');
    assert.equal(message.source, 'reply');
    assert.equal(message.activityTransient, true);
    assert.equal(message.timeKind, 'received');
    assert.equal(message.receivedAt, receivedAt);
    assert.equal(message.timestamp, receivedAt);
  }
});

test('verified command source time wins over receipt time without guessing naive timestamps', () => {
  const receivedAt = '2026-09-12T10:00:00.000Z';
  const [source, legacy, naive] = normalizeCommandMessages([
    { text: 'source', ts: '2026-09-12T09:57:43.368350+00:00' },
    { text: 'legacy', timestamp: '2026-09-12T19:58:00+10:00' },
    { text: 'naive', ts: '2026-09-12T09:57:43.368350' },
  ], receivedAt);
  assert.equal(source.timestamp, '2026-09-12T09:57:43.368Z');
  assert.equal(legacy.timestamp, '2026-09-12T09:58:00.000Z');
  assert.equal(source.timeKind, 'source');
  assert.equal(legacy.timeKind, 'source');
  assert.equal(source.receivedAt, receivedAt);
  assert.equal(naive.timestamp, receivedAt);
  assert.equal(naive.timeKind, 'received');
});

test('menu revisions keep existing identity, first time and list position across new delivery receipts', () => {
  const receivedAt = '2026-09-12T09:57:43.000Z';
  const commandUI = { version: 1, menu_id: 'menuabcdefghijklmnop', revision: 1,
    expires_at: 1789207303000, closed: false, rows: [] };
  const [first] = normalizeCommandMessages([{ text: 'page one', command_ui: commandUI }], receivedAt);
  const [second] = normalizeCommandMessages([{ text: 'page two', command_ui: { ...commandUI, revision: 2 } }],
    '2026-09-12T10:00:00.000Z');
  assert.equal(first.messageRef, `command-ui:${commandUI.menu_id}`);
  assert.equal(second.messageRef, first.messageRef);
  assert.notEqual(first.deliveryReceiptId, second.deliveryReceiptId);
  const neighbor = { role: 'user', content: 'keep position' };
  const merged = mergeCommandMenuMessages([first, neighbor], [second]);
  assert.equal(merged.length, 2);
  assert.equal(merged[1], neighbor);
  assert.equal(merged[0].content, 'page two');
  assert.equal(messageTimePresentation(merged[0], { timeZone: 'UTC' }).iso, receivedAt);
});

test('historical transcript time remains a recording time through normalization and display', () => {
  const [message] = normalizeMessages([{ role: 'assistant', text: 'history', ts: '2026-09-12T09:57:43.368350+00:00' }]);
  assert.equal(message.timeKind, 'recorded');
  assert.equal(normalizeMessages([message])[0].timeKind, 'recorded');
  const labels = getChatMessageText('zh-CN');
  const shown = messageTimePresentation(message, { timeZone: 'UTC', locale: 'zh-CN', labels });
  assert.ok(shown.time.startsWith(labels.chatTimeRecorded));
  assert.ok(shown.time.endsWith('09:57'));
  assert.ok(shown.full.startsWith(labels.chatTimeRecorded));
});

test('only addressable recordings with a sent transcript can enter chat playback', () => {
  const recording = { message_id: 'prompt', attachment_id: 'voice', semantic_role: 'voice_message' };
  const sent = { role: 'user', content: 'Confirmed words', attachments: [recording] };
  assert.equal(isConfirmedVoiceRecording(sent, false), true);
  assert.deepEqual(visibleMessageAttachments(sent.attachments, { confirmedVoice: true }), [recording]);
  for (const unsent of [{ ...sent, content: '' }, { ...sent, optimistic: true },
    { ...sent, attachments: [{ ...recording, message_id: '' }] }]) {
    assert.equal(isConfirmedVoiceRecording(unsent, false), false);
  }
  assert.equal(isConfirmedVoiceRecording(sent, true), false);
  assert.deepEqual(visibleMessageAttachments(sent.attachments), []);
});

test('Safe Voice transport audio stays out of chat presentation without hiding ordinary audio', () => {
  const voiceTransport = {
    attachment_id: 'attachment-voice',
    modality: 'audio',
    filename: 'voice.webm',
    mime_type: 'audio/webm',
    semantic_role: 'voice_message',
  };
  const ordinaryAudio = {
    attachment_id: 'attachment-audio',
    modality: 'audio',
    filename: 'meeting.webm',
    mime_type: 'audio/webm',
    semantic_role: 'audio_attachment',
  };

  assert.deepEqual(
    visibleMessageAttachments([voiceTransport, ordinaryAudio]),
    [ordinaryAudio],
  );
  assert.equal(isVoiceTransportOnlyMessage({
    role: 'user',
    content: '',
    attachments: [voiceTransport],
  }), true);
  assert.equal(isVoiceTransportOnlyMessage({
    role: 'user',
    content: 'confirmed transcript',
    attachments: [voiceTransport],
  }), false);
  assert.equal(isVoiceTransportOnlyMessage({
    role: 'user',
    content: '',
    attachments: [ordinaryAudio],
  }), false);
});

test('canonical attachment metadata is retained while private fields stay outside the UI model', () => {
  const [message] = normalizeMessages([{
    role: 'user',
    text: '',
    attachments: [{
      attachment_id: 'attachment-photo',
      message_id: 'message-photo',
      modality: 'image',
      kind: 'photo',
      filename: 'photo.jpg',
      caption: 'look here',
      mime_type: 'image/jpeg',
      size_bytes: 123,
      local_ref: 'C:\\private\\photo.jpg',
      sha256: 'private-digest',
    }],
  }]);

  assert.deepEqual(message.attachments, [{
    attachment_id: 'attachment-photo',
    message_id: 'message-photo',
    modality: 'image',
    kind: 'photo',
    mime_type: 'image/jpeg',
    filename: 'photo.jpg',
    caption: 'look here',
    size_bytes: 123,
  }]);
  assert.equal(messagePreviewText(message), 'look here');
});

test('messageActionCapabilities unlocks copy and applicable actions across all rendered message types', () => {
  const handlers = {
    hasReplyHandler: true,
    hasPinTopHandler: true,
    hasPinCanvasHandler: true,
    hasParkHandler: true,
    hasReplyQuote: true,
  };
  const optUser = messageActionCapabilities({ role: 'user', content: 'queued', optimistic: true }, handlers);
  assert.equal(optUser.menuEligible, true);
  assert.equal(optUser.copyEligible, true);
  assert.equal(optUser.replyEligible, true);
  assert.equal(optUser.pinEligible, false);

  const errorMsg = messageActionCapabilities({ role: 'activity', channel: 'error', content: 'timeout' }, handlers);
  assert.equal(errorMsg.menuEligible, true);
  assert.equal(errorMsg.copyEligible, true);
  assert.equal(errorMsg.replyEligible, true);

  const cmdMsg = messageActionCapabilities({ role: 'assistant', channel: 'command', activityTransient: true, content: 'ok' }, handlers);
  assert.equal(cmdMsg.menuEligible, true);
  assert.equal(cmdMsg.copyEligible, true);
  assert.equal(cmdMsg.readEligible, false);

  const internalMsg = messageActionCapabilities({ role: 'thinking', channel: 'thinking', activityTransient: true, content: 'thought' }, handlers);
  assert.equal(internalMsg.menuEligible, true);
  assert.equal(internalMsg.copyEligible, true);
  assert.equal(internalMsg.replyEligible, false);
  assert.equal(internalMsg.readEligible, false);
  assert.equal(internalMsg.pinTopEligible, false);
  assert.equal(internalMsg.parkEligible, false);

  const emptyFailed = messageActionCapabilities({ role: 'user', content: '', optimistic: true }, {
    ...handlers,
    hasReplyQuote: false,
    deliveryErrorText: 'Send failed',
  });
  assert.equal(emptyFailed.menuEligible, true);
  assert.equal(emptyFailed.copyEligible, true);
  assert.equal(emptyFailed.copyText, 'Send failed');
  assert.equal(emptyFailed.readEligible, false);
  assert.equal(emptyFailed.readText, '');

  const attachmentOnly = messageActionCapabilities({
    role: 'user',
    content: '',
    attachments: [{ modality: 'image', filename: 'pic.png', caption: 'Photo caption' }],
  }, handlers);
  assert.equal(attachmentOnly.menuEligible, true);
  assert.equal(attachmentOnly.copyEligible, true);
  assert.equal(attachmentOnly.copyText, 'Photo caption');
  assert.equal(attachmentOnly.readEligible, false);
  assert.equal(attachmentOnly.readText, '');

  assert.equal(errorMsg.readEligible, true);
  assert.equal(errorMsg.readText, 'timeout');

  const textOnly = messageActionCapabilities({ role: 'assistant', content: 'Spoken reply' }, handlers);
  assert.equal(textOnly.readEligible, true);
  assert.equal(textOnly.readText, 'Spoken reply');

  const quoteHeaderOnly = messageActionCapabilities({
    role: 'assistant',
    content: '[[HASHI_QUOTE_V1]]\n{"text":"hi"}\n[[/HASHI_QUOTE_V1]]\n',
  }, handlers);
  assert.equal(quoteHeaderOnly.copyEligible, true);
  assert.equal(quoteHeaderOnly.readEligible, false);
  assert.equal(quoteHeaderOnly.readText, '');
});

test('messageActionCapabilities respects internal/private metadata without restricting public notices or unusual roles', () => {
  const handlers = {
    hasReplyHandler: true,
    hasPinTopHandler: true,
    hasPinCanvasHandler: true,
    hasParkHandler: true,
    hasReplyQuote: true,
  };
  const privateVariants = [
    { role: 'assistant', content: 'Private note', visibility: 'private' },
    { role: 'assistant', content: 'Internal delivery', deliveryClass: 'internal' },
    { role: 'assistant', content: 'Hidden flag', hidden: true },
    { role: 'assistant', content: 'Snake hidden', is_hidden: true },
    { role: 'assistant', content: 'Presentation off', presentationEnabled: false },
    { role: 'assistant', content: 'Not admitted', admitted_to_workbench: false },
    { role: 'assistant', content: 'Invisible body', hasVisibleContent: false },
    { role: 'assistant', content: 'Meter tail', presentation_channel: 'meter' },
    { role: 'activity', channel: 'verbose', source: 'request-activity:verbose', content: 'Tool digest' },
    { role: 'tool', content: 'Tool output' },
    { role: 'assistant', kind: 'control', content: 'Control record' },
  ];
  for (const variant of privateVariants) {
    const cap = messageActionCapabilities(variant, handlers);
    assert.equal(cap.internalRecord, true, JSON.stringify(variant));
    assert.equal(cap.menuEligible, true, JSON.stringify(variant));
    assert.equal(cap.copyEligible, true, JSON.stringify(variant));
    assert.equal(cap.replyEligible, false, JSON.stringify(variant));
    assert.equal(cap.readEligible, false, JSON.stringify(variant));
    assert.equal(cap.pinTopEligible, false, JSON.stringify(variant));
    assert.equal(cap.pinCanvasEligible, false, JSON.stringify(variant));
    assert.equal(cap.parkEligible, false, JSON.stringify(variant));
  }

  const publicVariants = [
    { role: 'system', content: 'System notice' },
    { role: 'custom-notice', channel: 'notice', content: 'Unusual public role' },
    { role: 'assistant', source: 'system', channel: 'command', activityTransient: true, content: 'Command output' },
    { role: 'activity', channel: 'error', content: 'Error alert' },
    {
      role: 'assistant',
      channel: 'commentary',
      messageRef: 'c-1',
      presentationEnabled: true,
      admittedToWorkbench: true,
      deliveryClass: 'user_commentary',
      content: 'Public commentary',
    },
  ];
  for (const variant of publicVariants) {
    const cap = messageActionCapabilities(variant, handlers);
    assert.equal(cap.internalRecord, false, JSON.stringify(variant));
    assert.equal(cap.copyEligible, true, JSON.stringify(variant));
    assert.equal(cap.replyEligible, true, JSON.stringify(variant));
    assert.equal(cap.parkEligible, true, JSON.stringify(variant));
  }
});

test('an archived HChat reply keeps the peer that actually answered', () => {
  const [reply] = normalizeMessages([{
    role: 'assistant',
    text: 'done, merged at noon',
    source: 'hchat-reply',
    presentation_channel: 'hchat-reply',
    history_eligible: true,
    hchat_from_agent: 'Yuhuan',
    hchat_from_instance: 'hashi2',
  }]);

  assert.deepEqual(reply.hchatReplyFrom, { agent: 'yuhuan', instance: 'HASHI2' });
  assert.equal(hchatReplyAuthorLabel(reply.hchatReplyFrom), 'yuhuan@HASHI2');
  assert.equal(hchatReplyAuthorLabel({ agent: 'kqs@lab:', instance: '' }), 'kqs@lab',
    'a sender that already ends in a separator never renders as a double colon');

  const [ordinary] = normalizeMessages([{ role: 'assistant', text: 'plain answer' }]);
  assert.equal(ordinary.hchatReplyFrom, undefined);
  assert.equal(hchatReplyAuthorLabel(undefined), '');
});

test('a synced voice row carrying its text opens the transcript gate without a local confirmation', () => {
  const transportOnly = { role: 'user', requestId: 'request-pending', content: '',
    attachments: [{ semantic_role: 'voice_message' }] };
  const sentElsewhere = { role: 'user', requestId: 'request-sent', content: 'Blue River 7',
    attachments: [{ semantic_role: 'voice_message' }] };
  const pending = { voiceTranscriptionPending: true, phase: 'running' };
  assert.equal(voiceTranscriptSent([sentElsewhere], 'request-sent'), true);
  assert.equal(voiceTranscriptSent([transportOnly], 'request-pending'), false,
    'a transport-only row has not been confirmed anywhere yet');
  assert.equal(voiceTranscriptSent([{ role: 'assistant', requestId: 'request-sent', content: 'Done.' }], 'request-sent'),
    false, 'only the persons own row proves the message went out');
  assert.equal(voiceTranscriptSent([sentElsewhere], 'request-other'), false);

  assert.equal(requestAwaitsVoiceTranscript({ requestPresentations: { 'request-pending': pending } }, []), true,
    'the 202 registers the Run before its row exists');
  assert.equal(requestAwaitsVoiceTranscript({ requestPresentations: { 'request-pending': pending } }, [transportOnly]),
    true, 'the synced transport-only row is still unconfirmed');
  assert.equal(requestAwaitsVoiceTranscript({ requestPresentations: {
    'request-pending': pending, 'request-sent': { ...pending } } }, [sentElsewhere]), true,
  'another Run is still transcribing');
  assert.equal(requestAwaitsVoiceTranscript({ requestPresentations: { 'request-sent': { ...pending } } },
    [sentElsewhere]), false, 'the synced sent text opens the gate even with the flag still set');
});

test('the transcript gate follows the Run the conversation is waiting on', () => {
  const state = { requestPresentations: {
    'request-slow-voice': { voiceTranscriptionPending: true, phase: 'running' },
    'request-typed': { phase: 'running' } } };
  assert.equal(requestAwaitsVoiceTranscript(state, [], 'request-slow-voice'), true,
    'the voice Run itself may hold the Agent quiet while it transcribes');
  assert.equal(requestAwaitsVoiceTranscript(state, [], 'request-typed'), false,
    'a typed turn accepted while the voice Run is still transcribing shows its own thinking');
  assert.equal(requestAwaitsVoiceTranscript(state, [], 'request-absent'), false);
  assert.equal(requestAwaitsVoiceTranscript(state, []), true,
    'without a scope every pending voice Run still counts');
});
