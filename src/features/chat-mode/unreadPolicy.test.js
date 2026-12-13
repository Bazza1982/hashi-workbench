import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acknowledgeUnreadSnapshot, captureUnreadSnapshot, conversationUnreadScope,
  emptyUnreadLedger, mergeUnreadLedgers, observeUnreadMessages,
  confirmedUnreadReads, unreadItem, unreadSummary, validateUnreadLedger, withdrawUnreadRead,
} from './unreadPolicy.js';
import { getUnreadText } from './unreadText.js';

const context = { ready: true, origin: 'https://workbench.example', connectionId: 'hashi-test' };
const session = { sessionId: 'session-1', contextGeneration: 0 };
const scope = conversationUnreadScope(context, 'agent-a', session);
const item = (id, channel = 'answer', revision = 1, content = id) => ({
  messageRef: id, activityChannel: channel, revision, content, role: 'assistant',
  sessionId: session.sessionId,
});
const observe = (ledger, messages, options = {}) => observeUnreadMessages(ledger, messages, {
  ...session, ...options,
});
const baseline = (messages = [], baselineId = 'baseline-a') => observe(emptyUnreadLedger(), messages, {
  snapshotReady: true, baselineMessages: messages, baselineId, replayComplete: true,
});
const read = (ledger) => acknowledgeUnreadSnapshot(ledger, captureUnreadSnapshot(ledger, scope), scope);

test('thinking, independent commentary and final count by visible item; transport and own echo do not', () => {
  const messages = [item('think', 'thinking'), item('c1', 'commentary'), item('c2', 'commentary'), item('final')];
  const ignored = [
    { ...item('own'), role: 'user' }, { ...item('heartbeat', 'control'), content: '' },
    { ...item('secret'), presentation_enabled: false }, { ...item('internal'), delivery_class: 'internal' },
    { ...item('typing'), kind: 'typing' }, { ...item('removed', 'command'), commandDeleted: true },
    { ...item('empty-html'), content: '<b> </b>', contentFormat: 'telegram-html' },
  ];
  const ledger = observe(baseline(), [...messages, ...ignored]);
  assert.deepEqual(unreadSummary(ledger), { count: 4, incomplete: false, badge: '4' });
  assert.equal(Object.keys(ledger.entries).length, 4);
  assert.ok(unreadItem({ ...item('menu', 'command'), source: 'system', activityTransient: true }));
});

test('ephemeral answer previews never become durable unread revisions', () => {
  let ledger = baseline();
  const preview = revision => ({
    ...item('frontend-answer:req-a', 'answer', revision, `draft ${revision}`),
    source: 'frontend-feed:answer-preview',
    kind: 'provisional',
    logicalId: 'answer:req-a',
    activityTransient: true,
    presentationOnly: true,
    frontendAnswerRequestId: 'req-a',
  });
  for (let revision = 1; revision <= 25; revision += 1) {
    assert.equal(unreadItem(preview(revision)), null);
    ledger = observe(ledger, [preview(revision)]);
  }
  assert.deepEqual(unreadSummary(ledger), { count: 0, incomplete: false, badge: '' });
  assert.deepEqual(ledger.entries, {});

  const final = {
    ...item('final:req-a', 'final', 26, 'complete answer'),
    source: 'frontend-feed:final',
    kind: 'final',
    logicalId: 'answer:req-a',
  };
  ledger = observe(ledger, [final]);
  assert.equal(unreadSummary(ledger).count, 1);
  assert.deepEqual(Object.keys(ledger.entries), ['answer:req-a']);
});

test('explicitly ineligible replay repairs old persisted unread without stale-tab resurrection', () => {
  const menu = {
    ...item('command-ui:old-menu', 'command', 1, 'Old menu'),
    commandUI: { revision: 1, closed: false, rows: [[{
      text: 'Continue', button_id: 'opaque', disabled: false, reason: null, url: null,
    }]] },
  };
  let persisted = read(observe(baseline(), [menu]));
  const closedMenu = {
    ...menu,
    content: 'Old menu closed',
    commandUI: { ...menu.commandUI, closed: true },
  };
  const transportFragment = item(
    'message:telegram-long-fragment',
    'commentary',
    4,
    'Already delivered transport fragment',
  );
  const realAnswer = item('real-answer', 'answer', 1, 'New answer');
  persisted = observe(persisted, [closedMenu, transportFragment, realAnswer]);
  assert.equal(unreadSummary(persisted).count, 3, 'The pre-fix ledger contains both stale markers');

  const repaired = observe(persisted, [
    { ...closedMenu, historyEligible: false, presentationOnly: true },
    { ...transportFragment, history_eligible: false, presentation_only: true },
    realAnswer,
  ], {
    snapshotReady: true,
    baselineMessages: [closedMenu],
    baselineId: 'ignored-later-baseline',
  });
  assert.equal(unreadSummary(repaired).count, 1, 'Only the genuine answer remains unread');
  assert.equal(
    repaired.entries['message:telegram-long-fragment'].readRevision,
    repaired.entries['message:telegram-long-fragment'].receivedRevision,
  );
  assert.ok(Object.values(repaired.entries['command-ui:old-menu'].fingerprints)
    .every(marker => marker.read || marker.baseline));

  const afterStaleTab = mergeUnreadLedgers(repaired, persisted);
  assert.equal(unreadSummary(afterStaleTab).count, 1, 'An older page cannot restore repaired markers');
  assert.equal(afterStaleTab.entries['real-answer'].readRevision, 0);

  const shared = item('shared-answer', 'final', 2, 'Complete answer');
  const withShared = observe(baseline(), [shared]);
  const provisionalTwin = { ...shared, kind: 'provisional', presentationOnly: true };
  assert.equal(unreadSummary(observe(withShared, [provisionalTwin, shared])).count, 1,
    'An ineligible twin cannot suppress an eligible current version');
});

test('an excluded provisional version cannot acknowledge a newer formal reply', () => {
  const finalV2 = {
    ...item('formal-answer', 'final', 2, 'Complete formal answer'),
    logicalId: 'answer:req-newer',
    kind: 'final',
  };
  const provisionalV1 = {
    ...finalV2,
    revision: 1,
    content: 'Earlier provisional draft',
    kind: 'provisional',
    presentationOnly: true,
  };
  const oldBrowser = observe(baseline(), [finalV2]);
  assert.equal(unreadSummary(oldBrowser).count, 1);

  const observingOldProjection = observe(oldBrowser, [provisionalV1]);
  assert.equal(observingOldProjection.entries['answer:req-newer'].readRevision, 1,
    'the excluded rev1 may acknowledge only the version it proves');
  assert.equal(unreadSummary(observingOldProjection).count, 1,
    'the already persisted formal rev2 must remain unread');

  const afterRemoteMerge = mergeUnreadLedgers(observingOldProjection, oldBrowser);
  assert.equal(unreadSummary(afterRemoteMerge).count, 1,
    'another browser merging rev2 must not be erased by the old projection');
  const finalArrivesLater = observe(afterRemoteMerge, [provisionalV1, finalV2]);
  assert.equal(unreadSummary(finalArrivesLater).count, 1,
    'rendering the formal reply later must preserve its unread state');
});

test('excluded same-revision content only acknowledges its exact fingerprint', () => {
  const finalV2 = {
    ...item('formal-answer', 'final', 2, 'Formal content'),
    logicalId: 'answer:req-fingerprint',
    kind: 'final',
  };
  const provisionalV2 = {
    ...finalV2,
    content: 'Different provisional content',
    kind: 'provisional',
    presentationOnly: true,
  };
  const persisted = observe(baseline(), [finalV2]);
  const repaired = observe(persisted, [provisionalV2]);
  assert.equal(repaired.entries['answer:req-fingerprint'].readRevision, 0,
    'a matching revision without matching content is not read evidence');
  assert.equal(unreadSummary(repaired).count, 1);

  const simultaneous = observe(persisted, [provisionalV2, finalV2]);
  assert.equal(unreadSummary(simultaneous).count, 1,
    'an eligible final in the same projection always wins over its provisional twin');
});

test('a same-revision same-text provisional cannot acknowledge a formal final across browsers', () => {
  const finalV2 = {
    ...item('formal-answer', 'final', 2, 'Identical visible answer'),
    logicalId: 'answer:req-identical',
    kind: 'final',
  };
  const provisionalV2 = {
    ...finalV2,
    source: 'frontend-feed:answer-preview',
    kind: 'provisional',
    activityTransient: true,
    presentationOnly: true,
  };
  const formalBrowser = observe(baseline(), [finalV2]);
  const provisionalBrowser = observe(formalBrowser, [provisionalV2]);

  assert.equal(provisionalBrowser.entries['answer:req-identical'].readRevision, 0,
    'a provisional projection is not authoritative lifecycle proof even when text and revision match');
  assert.equal(unreadSummary(provisionalBrowser).count, 1);

  const afterRemoteMerge = mergeUnreadLedgers(provisionalBrowser, formalBrowser);
  assert.equal(afterRemoteMerge.entries['answer:req-identical'].readRevision, 0,
    'merging an older browser ledger must not convert the formal final to read');
  assert.equal(unreadSummary(afterRemoteMerge).count, 1);

  const finalArrivesLater = observe(afterRemoteMerge, [provisionalV2, finalV2]);
  assert.equal(unreadSummary(finalArrivesLater).count, 1,
    'the formal final stays unread when it becomes visible in this browser');
});

test('100 thinking deltas remain one unread block; replay and old revisions cannot reopen it', () => {
  let ledger = baseline();
  let current;
  for (let revision = 1; revision <= 100; revision += 1) {
    current = item('stream', 'thinking', revision, `thinking ${revision}`);
    ledger = observe(ledger, [current]);
  }
  assert.equal(unreadSummary(ledger).count, 1);
  ledger = read(ledger);
  assert.equal(unreadSummary(ledger).count, 0);
  ledger = observe(ledger, [current, current, item('stream', 'thinking', 3, 'thinking 3')]);
  assert.equal(unreadSummary(ledger).count, 0);
  ledger = observe(ledger, [item('stream', 'thinking', 101, 'new thinking')]);
  assert.equal(unreadSummary(ledger).count, 1);
});

test('read high-water belongs to the captured version and conversation scope', () => {
  const first = item('stream', 'thinking', 4, 'first');
  const ledger = observe(baseline(), [first]);
  const rendered = captureUnreadSnapshot(ledger, scope);
  const later = observe(ledger, [item('stream', 'thinking', 5, 'later')]);
  assert.equal(unreadSummary(acknowledgeUnreadSnapshot(later, rendered, scope)).count, 1);
  assert.equal(unreadSummary(acknowledgeUnreadSnapshot(ledger, rendered, `${scope}-other`)).count, 1);
  assert.equal(scope, conversationUnreadScope({ ...context, connectionId: 'other' }, 'agent-a', session));
  assert.equal(scope, conversationUnreadScope({ ...context, origin: 'http://127.0.0.1:5176' }, 'agent-a', session));
  assert.notEqual(scope, conversationUnreadScope(context, 'agent-a', { ...session, contextGeneration: 1 }));
  assert.equal(scope, conversationUnreadScope({ ...context, accountId: 'another' }, 'agent-a', session));
  assert.equal(scope, conversationUnreadScope(context, 'agent-b', session));
  assert.equal(conversationUnreadScope({ ...context, endpoint: 'https://first.example' }, 'agent-a', session),
    conversationUnreadScope({ ...context, endpoint: 'https://second.example' }, 'agent-a', session));
  assert.equal(conversationUnreadScope({ ...context, ready: false }, 'agent-a', session), null);
  assert.equal(conversationUnreadScope(context, 'agent-a', {}), null);
  assert.equal(unreadSummary(observe(baseline(), [{ ...first, sessionId: 'other' }])).count, 0);
});

test('conversation read high-water clears items outside the rendered window but not future versions', () => {
  const messages = Array.from({ length: 81 }, (_, index) => item(`message-${index}`, 'commentary'));
  const ledger = observe(baseline(), messages);
  assert.equal(unreadSummary(ledger).count, 81);
  const snapshot = captureUnreadSnapshot(ledger, scope);
  assert.equal(snapshot.items.length, 81);
  const acknowledged = acknowledgeUnreadSnapshot(ledger, snapshot, scope);
  assert.equal(unreadSummary(acknowledged).count, 0);
  const later = observe(acknowledged, [item('message-0', 'commentary', 2, 'later version')]);
  assert.equal(unreadSummary(later).count, 1);
});

test('only first successful raw snapshot is baseline; concurrent arrival and failed loads survive', () => {
  const old = item('old');
  const live = item('live', 'commentary');
  const failed = observe(emptyUnreadLedger(), [live], { snapshotReady: false });
  assert.equal(failed.initialized, false);
  assert.equal(unreadSummary(failed).count, 1);
  let ledger = observe(failed, [old, live], {
    snapshotReady: true, baselineMessages: [old], baselineId: 'first', replayComplete: true,
  });
  assert.equal(ledger.initialized, true);
  assert.equal(unreadSummary(ledger).count, 1);
  ledger = observe(ledger, [old, live], {
    snapshotReady: true, baselineMessages: [old, live], baselineId: 'second', replayComplete: true,
  });
  assert.equal(unreadSummary(ledger).count, 1);
  const sameTurn = observe(emptyUnreadLedger(), [old, live], {
    snapshotReady: true, baselineMessages: [old], baselineId: 'same-turn', replayComplete: true,
  });
  assert.equal(unreadSummary(sameTurn).count, 1);
});

test('concurrent update of historical block never receives baseline read credit', () => {
  const original = item('stream', 'thinking', 1, 'old');
  const newer = item('stream', 'thinking', 2, 'new');
  const ledger = observe(observe(emptyUnreadLedger(), [newer]), [newer], {
    snapshotReady: true, baselineMessages: [original], baselineId: 'first', replayComplete: true,
  });
  assert.equal(unreadSummary(ledger).count, 1);
});

test('proven earlier history does not become unread while later offline history does', () => {
  const canonical = (id, sequence) => ({ ...item(id), canonical: true, sourceSequence: sequence });
  const firstSnapshot = [canonical('anchor', 201), canonical('recent', 240)];
  let ledger = validateUnreadLedger(JSON.parse(JSON.stringify(baseline(firstSnapshot))));
  const earlier = { ...canonical('earlier', 200), isHistorical: true };
  ledger = observe(ledger, [...firstSnapshot, earlier]);
  assert.equal(unreadSummary(ledger).count, 0, 'An older page before the accepted baseline is history');
  ledger = observe(ledger, [...firstSnapshot, earlier,
    { ...canonical('offline-arrival', 241), isHistorical: true }]);
  assert.equal(unreadSummary(ledger).count, 1, 'Historical flags cannot hide genuine offline arrivals');
  const laterSnapshot = baseline([canonical('new-anchor', 260)], 'another-page');
  const restored = mergeUnreadLedgers(ledger, laterSnapshot);
  assert.equal(unreadSummary(observe(restored,
    [{ ...canonical('offline-gap', 250), isHistorical: true }])).count, 3,
  'A later page baseline cannot hide the interval after the original baseline');
});

test('message position is not a content revision when compatibility sources change ordinal domains', () => {
  const positionOnly = { ...item('position-only'), revision: undefined, sourceSequence: 403122 };
  const saved = read(observe(baseline(), [positionOnly]));
  const changed = { ...positionOnly, sourceSequence: 329, content: 'New visible content' };
  assert.equal(unreadSummary(observe(saved, [changed])).count, 1,
    'A smaller source ordinal cannot suppress changed content of the same stable item');
  assert.equal(unreadSummary(observe(saved, [positionOnly, { ...positionOnly, sourceSequence: 900000 }])).count, 0);
});

test('atomic merge preserves maximum received/read markers and the first accepted baseline', () => {
  const v1 = item('stream', 'thinking', 1, 'one');
  const v2 = item('stream', 'thinking', 2, 'two');
  const v3 = item('stream', 'thinking', 3, 'three');
  const oldTab = observe(baseline(), [v1]);
  const newerTab = read(observe(oldTab, [v2]));
  assert.equal(unreadSummary(mergeUnreadLedgers(newerTab, oldTab)).count, 0);
  const merged = mergeUnreadLedgers(newerTab, observe(oldTab, [v3]));
  assert.equal(merged.entries.stream.receivedRevision, 3);
  assert.equal(merged.entries.stream.readRevision, 2);
  assert.equal(unreadSummary(merged).count, 1);
  // A second tab must not turn a later first-load snapshot into another baseline.
  const secondBaseline = baseline([v3], 'baseline-b');
  assert.equal(unreadSummary(mergeUnreadLedgers(oldTab, secondBaseline)).count, 1);
});

test('same-answer final confirmation preserves read version and new final content reopens unread', () => {
  const draft = item('answer-1', 'answer', 2, 'answer');
  const progress = item('progress', 'commentary');
  let ledger = read(observe(baseline(), [draft, progress]));
  const confirmation = { ...item('final-id', 'answer', 3, 'answer'), replacesId: 'answer-1', state: 'complete' };
  ledger = observe(ledger, [confirmation]);
  assert.equal(unreadSummary(ledger).count, 0);
  assert.equal(Object.keys(ledger.entries).length, 2);
  ledger = observe(ledger, [{ ...confirmation, revision: 4, content: 'expanded answer' }]);
  assert.equal(unreadSummary(ledger).count, 1);
});

test('metadata roundtrip keeps unread through clipping and restart without storing text or credentials', () => {
  const message = item('source-id', 'thinking', 6, 'PRIVATE REASONING FULL TEXT');
  const ledger = observe(baseline(), [message]);
  const persisted = validateUnreadLedger(JSON.parse(JSON.stringify(ledger)));
  assert.equal(unreadSummary(observe(persisted, [])).count, 1);
  assert.equal(JSON.stringify(persisted).includes(message.content), false);
  assert.equal(JSON.stringify(persisted).includes('https://'), false);
  assert.equal(JSON.stringify(persisted).includes('source-id'), true);
  assert.throws(() => validateUnreadLedger({ version: 9 }));
  assert.throws(() => validateUnreadLedger({ ...ledger, entries: { bad: { content: 'do not load' } } }));
});

test('replay diagnostics do not change unread numbers or create badges; reading still clears them', () => {
  const unknown = observe(baseline(), [{ role: 'assistant', content: 'visible but unidentified' }]);
  assert.deepEqual(unreadSummary(unknown), { count: 0, incomplete: true, badge: '' });
  const gap = observe(baseline(), [item('known')], { replayComplete: false });
  assert.deepEqual(unreadSummary(gap), { count: 1, incomplete: true, badge: '1' });
  assert.deepEqual(unreadSummary(read(gap)), { count: 0, incomplete: true, badge: '' });
  const many = observe(baseline(), Array.from({ length: 120 }, (_, i) => item(`m-${i}`)));
  assert.equal(unreadSummary(many).count, 120);
  assert.equal(unreadSummary(many).badge, '99+');
});

test('stable IDs use content fingerprints only as version compatibility, never as item identity', () => {
  const first = { ...item('immutable'), revision: undefined };
  const twin = { ...first, messageRef: 'another-stable-id' };
  let ledger = observe(baseline(), [first, twin]);
  assert.equal(unreadSummary(ledger).count, 2);
  ledger = read(ledger);
  assert.equal(unreadSummary(observe(ledger, [first, twin])).count, 0);
  const edited = { ...first, content: 'changed without source revision' };
  ledger = observe(ledger, [edited]);
  assert.equal(unreadSummary(ledger).count, 1);
  assert.equal(unreadSummary(ledger).incomplete, true);
  assert.equal(unreadSummary(read(ledger)).count, 0);
});

test('menus count visible state changes, ignore opaque button rotation, and disclose reused source revisions', () => {
  const menu = { ...item('menu', 'command'), commandUI: { revision: 1, rows: [[{
    text: 'Enabled', button_id: 'opaque-old', disabled: false, reason: null, url: null,
  }]] } };
  let ledger = read(observe(baseline(), [menu]));
  const rotated = { ...menu, revision: 2, commandUI: { ...menu.commandUI, revision: 2, rows: [[{
    ...menu.commandUI.rows[0][0], button_id: 'opaque-new',
  }]] } };
  ledger = observe(ledger, [rotated]);
  assert.equal(unreadSummary(ledger).count, 0);
  const disabled = { ...rotated, revision: 3, commandUI: { ...rotated.commandUI, revision: 3, rows: [[{
    ...rotated.commandUI.rows[0][0], disabled: true,
  }]] } };
  ledger = observe(ledger, [disabled]);
  assert.equal(unreadSummary(ledger).count, 1);
  ledger = read(ledger);
  const brokenRevision = { ...disabled, content: 'new text but old source revision' };
  ledger = observe(ledger, [brokenRevision]);
  assert.equal(unreadSummary(ledger).count, 1);
  assert.equal(unreadSummary(ledger).incomplete, true);
});

test('a truncated growing block is read at the conversation high-water and a later version reopens it', () => {
  const oldAnswer = item('old-answer');
  const initial = item('stream', 'thinking', 1, 'visible prefix');
  let ledger = read(observe(baseline(), [oldAnswer, initial]));
  const truncated = { ...initial, revision: 2, bodyTruncated: true };
  ledger = observe(ledger, [oldAnswer, truncated]);
  assert.deepEqual(unreadSummary(ledger), { count: 1, incomplete: true, badge: '1' });
  const snapshot = captureUnreadSnapshot(ledger, scope);
  assert.deepEqual(snapshot.items.map((entry) => entry.id), ['stream']);
  ledger = acknowledgeUnreadSnapshot(ledger, snapshot, scope);
  assert.equal(unreadSummary(ledger).count, 0);
  assert.equal(ledger.entries.stream.readRevision, 2);
  assert.equal(ledger.entries['old-answer'].readRevision, 1);
  ledger = observe(ledger, [{ ...truncated, revision: 3 }]);
  assert.equal(ledger.entries.stream.receivedRevision, 3);
  assert.equal(ledger.entries.stream.readRevision, 2);
});

test('cross-device unread recovery copy is complete in every active locale', () => {
  for (const language of ['en', 'ja', 'zh-CN', 'zh-TW']) {
    const labels = getUnreadText(language);
    assert.ok(labels.unread && labels.pageOnly && labels.deviceOnly, language);
  }
});

test('the retired unread sync banner wording is gone from every locale', () => {
  for (const language of ['en', 'ja', 'zh-CN', 'zh-TW']) {
    assert.equal(getUnreadText(language).syncPending, undefined, language);
  }
});

test('withdrawing a click gives back only the read that click introduced', () => {
  // A compatible source can give a stable id with no revision number: the item
  // is counted by its fingerprint alone, so the watermark never moves.
  const unrevisioned = {
    messageRef: 'note', content: 'no revision here', role: 'assistant', channel: 'answer',
    sessionId: session.sessionId,
  };
  const plainBefore = observe(baseline(), [unrevisioned]);
  assert.equal(unreadSummary(plainBefore).count, 1);
  const plainRaised = read(plainBefore);
  assert.equal(unreadSummary(plainRaised).count, 0);
  assert.equal(unreadSummary(withdrawUnreadRead(plainRaised, plainBefore, plainRaised)).count, 1,
    'a read carried only by a fingerprint is the click and has to come back');

  // A read made after the click owns the entry, so the older refusal is silent.
  // The caller says so by handing over the read its scope holds on its own
  // evidence; without that evidence nothing stands and the click goes back.
  const before = observe(baseline(), [item('reply', 'answer', 1, 'reply version 1')]);
  const raised = read(before);
  const later = read(observe(raised, [item('reply', 'answer', 2, 'reply version 2')]));
  assert.equal(unreadSummary(later).count, 0);
  assert.equal(unreadSummary(withdrawUnreadRead(raised, before, later, later)).count, 0,
    'the older refusal never takes back a read the person made afterwards');
  assert.equal(withdrawUnreadRead(raised, before, later).entries.reply.readRevision, 0,
    'a read no evidence confirms is the click\'s, however late it appeared');
  assert.equal(unreadSummary(withdrawUnreadRead(raised, before, raised)).count, 1,
    'with nothing read since, the click gives its watermark back');

  // A source that repeats identical text under a newer revision only moves the
  // read the page displays. Nobody opened it, so that watermark is the click's.
  const repeated = observe(raised, [item('reply', 'answer', 2, 'reply version 1')]);
  assert.equal(repeated.entries.reply.readRevision, 2,
    'identical text follows the newer revision on the page');
  const afterRepeated = withdrawUnreadRead(raised, before, repeated);
  assert.equal(afterRepeated.entries.reply.readRevision, 0,
    'the followed revision is not a read the click may hand to the service');
  assert.equal(unreadSummary(afterRepeated).count, 1, 'the entry is unread again');
});

test('a render only vouches for the versions its snapshot covered', () => {
  // The conversation showed this version; the snapshot says so even when the
  // item was already displayed as read (a click clears the page first).
  const covered = confirmedUnreadReads({
    scopeToken: scope, items: [], coverage: [{ id: 'reply', revision: 2 }],
  });
  assert.deepEqual(Object.keys(covered.entries), ['reply'],
    'the versions the render covered are the whole of its evidence');
  assert.equal(covered.entries.reply.readRevision, 2);

  // A message that arrived after the capture was never rendered, so the render
  // is no evidence for it however the page later displays it.
  assert.equal(Object.hasOwn(covered.entries, 'later'), false);

  // Fingerprint-only versions never move a watermark: their marks carry them.
  const byFingerprint = confirmedUnreadReads({
    scopeToken: scope, items: [{ id: 'note', revision: 0, fingerprints: ['fp-1'] }],
  });
  assert.equal(byFingerprint.entries.note.readRevision, 0);
  assert.deepEqual(byFingerprint.entries.note.fingerprints, { 'fp-1': { read: true } });

  // A snapshot that carries only items still vouches for those items.
  const itemsOnly = confirmedUnreadReads({ scopeToken: scope, items: [{ id: 'reply', revision: 3 }] });
  assert.equal(itemsOnly.entries.reply.readRevision, 3);
});

test('an archived HChat receipt is never an unread item', () => {
  assert.equal(unreadItem({
    id: 'r1', logicalId: 'r1', role: 'assistant', channel: 'hchat-reply',
    timestamp: '2026-12-13T01:02:00Z',
  }), null);
});
