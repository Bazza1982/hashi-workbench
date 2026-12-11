import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { conversationRows, conversationSummary } from '../src/features/chat-mode/conversationPolicy.js';
import { normalizeCommandMessages, normalizeMessages } from '../src/features/chat-panel/messagePolicy.js';
import { ConversationPreviewCoordinator, ConversationPreviewStore } from './conversation_preview_index.js';

const older = { role: 'assistant', content: 'Source updated; restart is still pending',
  timestamp: '2026-11-13T11:50:00Z', channel: 'final', kind: 'final' };
const notice = { role: 'assistant', content: 'Full restart completed; all Agents are online',
  source: 'system', timestamp: '2026-11-13T11:58:00Z' };
const agent = { id: 'preview-qa', session_id: 'session-qa', context_generation: 2 };
function temporaryStore(t) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-public-preview-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  return new ConversationPreviewStore({ stateDir });
}

test('latest public system notice replaces an older reply in loaded and deferred conversations', t => {
  const messages = normalizeMessages([older, notice]);
  const summary = conversationSummary(messages);
  assert.equal(summary.preview, notice.content);
  assert.equal(summary.timestamp, '2026-11-13T11:58:00.000Z');
  const store = temporaryStore(t);
  store.observe('scope', agent, { messages, offset: 20 }, { snapshot: true });
  const indexed = store.read('scope').previews[agent.id];
  for (const state of [{ messages, hasTranscriptSnapshot: true },
    { messages: [], historyStatus: 'deferred', previewSummary: indexed }]) {
    const row = conversationRows([agent], { [agent.id]: state })[0];
    assert.equal(row.preview, notice.content);
    assert.equal(row.timestamp, summary.timestamp);
  }
});

test('displayed command receipts and automatic task completions participate without model-history eligibility', () => {
  const [receipt] = normalizeCommandMessages([{ text: notice.content }], notice.timestamp);
  assert.equal(conversationSummary([older, receipt]).preview, notice.content);
  for (const source of ['system', 'frontend.command', 'cron', 'scheduler', 'heartbeat']) {
    const messages = normalizeMessages([older, { ...notice, source, channel: 'command', history_eligible: false }]);
    assert.equal(conversationSummary(messages).preview, notice.content, source);
    for (const channel of [null, 'final']) {
      const completed = normalizeMessages([older, { ...notice, source, channel, kind: 'final' }]);
      assert.equal(conversationSummary(completed).preview, notice.content, source + '/' + channel);
    }
  }
});

test('public notices survive incremental reads and index reopen without admitting private activity', t => {
  const store = temporaryStore(t);
  store.observe('scope', agent, { messages: [older], offset: 10 }, { snapshot: true });
  store.observe('scope', agent, { messages: [notice], offset: 20 });
  let reopened = new ConversationPreviewStore({ filePath: store.filePath });
  assert.equal(reopened.read('scope').previews[agent.id].preview, notice.content);
  reopened.observe('scope', agent, { messages: [], offset: 20 });
  for (const flags of [{ presentation_enabled: false }, { admitted_to_workbench: false },
    { hidden: true }, { visibility: 'private' }, { delivery_class: 'internal' },
    { channel: 'control' }, { channel: 'thinking' }, { kind: 'tool' },
    { role: 'system' }, { source: 'request-activity:status', activityTransient: true },
    { channel: 'commentary' }, { channel: 'answer', kind: 'provisional', activityTransient: true }]) {
    reopened.observe('scope', agent, { messages: [{ ...notice, content: 'must stay private',
      timestamp: '2026-11-13T12:01:00Z', ...flags }], offset: 30 });
    assert.equal(reopened.read('scope').previews[agent.id].preview, notice.content, JSON.stringify(flags));
  }
  reopened = new ConversationPreviewStore({ filePath: store.filePath });
  assert.equal(reopened.read('scope').previews[agent.id].preview, notice.content);
});

test('old preview schema is discarded so a skipped notice is reread rather than kept behind an advanced cursor', t => {
  const store = temporaryStore(t);
  store.observe('scope', agent, { messages: [older], offset: 900 }, { snapshot: true });
  const old = JSON.parse(fs.readFileSync(store.filePath, 'utf8'));
  old.schema_version = 2;
  fs.writeFileSync(store.filePath, JSON.stringify(old));
  const reopened = new ConversationPreviewStore({ filePath: store.filePath });
  assert.deepEqual(reopened.read('scope').previews, {});
  assert.equal(reopened.internal('scope', agent.id), null);
  reopened.observe('scope', agent, { messages: [older, notice], offset: 900 }, { snapshot: true });
  assert.equal(reopened.read('scope').previews[agent.id].preview, notice.content);
});

test('a workbench-only admin notice replaces the receipt in the stored preview index', t => {
  const store = temporaryStore(t);
  const receipt = { ...older, content: '📥 Shadow Inbox accepted the message' };
  const notify = { ...notice, channel: 'notification', source: 'frontend.runtime_notice', history_eligible: false };
  store.observe('scope', agent, { messages: normalizeMessages([receipt]), offset: 10 }, { snapshot: true });
  store.observe('scope', agent, { messages: normalizeMessages([notify]), offset: 20 });
  const preview = store.read('scope').previews[agent.id];
  assert.equal(preview.preview, notice.content);
  assert.equal(preview.timestamp, '2026-11-13T11:58:00.000Z');
  assert.equal(conversationRows([agent], { [agent.id]: { messages: [], historyStatus: 'deferred',
    previewSummary: preview } })[0].preview, notice.content);
});

test('a captioned media notice moves the stored preview and survives the next incremental read', t => {
  const store = temporaryStore(t);
  const receipt = { ...older, content: '📥 Shadow Inbox accepted the message' };
  // publish_frontend_media_notification writes text "" and keeps the copy in the caption.
  const media = { role: 'assistant', content: '', timestamp: '2026-11-13T11:58:00Z',
    source: 'workbench.explicit-media', presentation_channel: 'notification', history_eligible: false,
    attachments: [{ attachment_id: 'attachment-voice', modality: 'audio', filename: 'voice-notice.mp3',
      caption: notice.content, semantic_role: 'audio_attachment' }] };
  store.observe('scope', agent, { messages: normalizeMessages([receipt]), offset: 10 }, { snapshot: true });
  store.observe('scope', agent, { messages: normalizeMessages([media]), offset: 20 });
  const indexed = store.read('scope').previews[agent.id];
  assert.equal(indexed.preview, notice.content);
  assert.equal(indexed.timestamp, '2026-11-13T11:58:00.000Z');
  // The next poll returns no rows; the retained candidate must still carry the caption
  // or the preview would fall back to the older receipt.
  store.observe('scope', agent, { messages: [], offset: 30 });
  assert.equal(store.read('scope').previews[agent.id].preview, notice.content);
  const reopened = new ConversationPreviewStore({ filePath: store.filePath });
  reopened.observe('scope', agent, { messages: [], offset: 40 });
  assert.equal(reopened.read('scope').previews[agent.id].preview, notice.content);
  assert.equal(reopened.read('scope').previews[agent.id].timestamp, '2026-11-13T11:58:00.000Z');
});

test('an index written before captioned media was previewed rebuilds so a plain background refresh finds it', async t => {
  const store = temporaryStore(t);
  const receipt = { ...older, content: '📥 Shadow Inbox accepted the message' };
  const media = { role: 'assistant', content: '', timestamp: '2026-11-13T11:58:00Z',
    source: 'workbench.explicit-media', presentation_channel: 'notification', history_eligible: false,
    attachments: [{ attachment_id: 'attachment-voice', modality: 'audio', filename: 'voice-notice.mp3',
      caption: notice.content, semantic_role: 'audio_attachment' }] };
  // The previous policy persisted its cursor past the notice without indexing it.
  store.observe('scope', agent, { messages: normalizeMessages([receipt]), offset: 900 }, { snapshot: true });
  const legacy = JSON.parse(fs.readFileSync(store.filePath, 'utf8'));
  legacy.schema_version = 3;
  fs.writeFileSync(store.filePath, JSON.stringify(legacy));
  const reopened = new ConversationPreviewStore({ filePath: store.filePath });
  assert.deepEqual(reopened.read('scope').previews, {});
  assert.equal(reopened.internal('scope', agent.id), null);

  const reads = [];
  const coordinator = new ConversationPreviewCoordinator({ store: reopened, delay: async () => {},
    readProjection: async ({ entry }) => {
      reads.push(entry?.offset ?? null);
      return { snapshot: !entry, payload: { session_id: 'session-qa', context_generation: 2, offset: 960,
        messages: normalizeMessages([receipt, media]) } };
    } });
  coordinator.request({ scopeKey: 'scope', agents: [agent], mode: 'normal' });
  await coordinator.waitForIdle();
  assert.deepEqual(reads, [null], 'a discarded index restarts from a snapshot, not the stale cursor');
  const indexed = reopened.read('scope').previews[agent.id];
  assert.equal(indexed.preview, notice.content);
  assert.equal(indexed.timestamp, '2026-11-13T11:58:00.000Z');
});