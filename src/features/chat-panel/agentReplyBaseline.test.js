// What counts as the answer that retires the "sent, result unconfirmed" banner.
// The panel-level cases live in composerUnconfirmedCommand.test.js; these pin the
// ordering rule that makes an older line insufficient.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  assistantKeySequence, hasNewAssistantReply, transcriptSequenceMark,
} from './agentReplyBaseline.js';

const user = (text) => ({ role: 'user', messageRef: `u-${text}`, content: text });
const line = (ref) => ({ role: 'assistant', messageRef: ref, content: ref });
const sequenced = (ref, sequence) => ({ role: 'assistant', messageRef: ref, sequence, sourceSequence: sequence, content: ref });

test('a line appended after the send is the receipt', () => {
  const baseline = assistantKeySequence([user('/hashideploy'), line('m-old')]);
  assert.equal(hasNewAssistantReply(baseline, [user('/hashideploy'), line('m-old'), line('m-progress')]), true);
});

test('nothing on screen at send means the first assistant line answers', () => {
  const baseline = assistantKeySequence([]);
  assert.equal(hasNewAssistantReply(baseline, [user('/hashideploy'), line('m-progress')]), true);
  assert.equal(hasNewAssistantReply(baseline, [user('/hashideploy')]), false);
});

test('a temporary line disappearing is not a receipt', () => {
  const baseline = assistantKeySequence([user('/x'), line('m-temp')]);
  // The temporary row is gone and the transcript falls back to an older reply.
  assert.equal(hasNewAssistantReply(baseline, [user('/x'), line('m-older')]), false);
});

test('prepended history still lets an appended progress line count', () => {
  const baseline = assistantKeySequence([line('m-old')]);
  assert.equal(
    hasNewAssistantReply(baseline, [line('m-ancient'), line('m-old'), line('m-progress')]),
    true,
  );
});

test('the same transcript twice is never an answer', () => {
  const messages = [user('/x'), line('m-old')];
  const baseline = assistantKeySequence(messages);
  assert.equal(hasNewAssistantReply(baseline, messages), false);
  assert.equal(hasNewAssistantReply(null, messages), false, 'no baseline, no claim');
});

test('a user line is not the agent answering', () => {
  const baseline = assistantKeySequence([line('m-old')]);
  assert.equal(hasNewAssistantReply(baseline, [line('m-old'), user('again')]), false);
});

test('a receipt still counts after the newest line at send time is removed', () => {
  // The command clears its own temporary row before it answers, so the line that
  // was newest when the send left is gone while the older reply stays.
  const baseline = assistantKeySequence([line('m-old'), line('m-temp')]);
  assert.equal(hasNewAssistantReply(baseline, [line('m-old')]), false,
    'dropping that row is not an answer by itself');
  assert.equal(hasNewAssistantReply(baseline, [line('m-old'), line('m-receipt')]), true,
    'the appended receipt answers, anchored on the line that remained');
});

test('a line vanishing in the middle keeps the surviving order as the anchor', () => {
  const baseline = assistantKeySequence([line('m-old'), line('m-mid'), line('m-temp')]);
  assert.equal(hasNewAssistantReply(baseline, [line('m-old'), line('m-mid')]), false);
  assert.equal(
    hasNewAssistantReply(baseline, [line('m-old'), line('m-mid'), line('m-receipt')]),
    true,
  );
});

test('only the newest line surviving still anchors the receipt', () => {
  const baseline = assistantKeySequence([line('m-gone'), line('m-temp')]);
  assert.equal(hasNewAssistantReply(baseline, [line('m-temp')]), false);
  assert.equal(hasNewAssistantReply(baseline, [line('m-temp'), line('m-receipt')]), true);
});

test('nothing from the send time surviving cannot retire the banner', () => {
  const baseline = assistantKeySequence([line('m-temp')]);
  assert.equal(hasNewAssistantReply(baseline, [line('m-older')]), false,
    'an older line falling back in is not a receipt');
});

test('with nothing left from the send time a sequenced line above the mark answers', () => {
  // A conversation with no earlier reply: the command's own temporary row is the
  // only assistant line on screen when the send leaves, and it clears itself
  // before answering. The sequence the transcript had reached is the anchor.
  const atSend = [sequenced('m-temp', 2050)];
  const baseline = assistantKeySequence(atSend);
  const mark = transcriptSequenceMark(atSend);
  assert.equal(mark, 2050);
  assert.equal(hasNewAssistantReply(baseline, [], mark), false, 'an empty transcript answers nothing');
  assert.equal(hasNewAssistantReply(baseline, [sequenced('m-older', 2000)], mark), false,
    'a line that predates the send is not a receipt');
  assert.equal(hasNewAssistantReply(baseline, [sequenced('m-receipt', 2075)], mark), true,
    'the line the command appended afterwards answers');
});

test('with no sequence at send a sequenced history page cannot answer', () => {
  // Nothing was sequenced when the line left, so a sequence cannot say whether a
  // row arrived afterwards or was always on the server and merely finished
  // loading. A backfilled page is stamped historical; it never retires the
  // banner.
  const atSend = [line('m-temp')];
  const baseline = assistantKeySequence(atSend);
  assert.equal(transcriptSequenceMark(atSend), null);
  assert.equal(hasNewAssistantReply(baseline, [line('m-older')], null), false,
    'an unsequenced older line still cannot retire the banner');
  assert.equal(
    hasNewAssistantReply(baseline, [{ ...sequenced('m-history', 2075), isHistorical: true }], null),
    false,
    'a sequenced history page that finished loading is not an answer',
  );
});

test('a live command receipt without a server sequence answers when nothing survives', () => {
  // What the command proxy actually projects: a transient command row with a
  // delivery receipt id and no sourceSequence at all.
  const atSend = [{
    role: 'assistant', messageRef: 'm-temp', activityTransient: true, content: '正在执行…',
  }];
  const baseline = assistantKeySequence(atSend);
  const receipt = {
    role: 'assistant',
    channel: 'command',
    activityTransient: true,
    deliveryReceiptId: 'receipt-1',
    messageRef: 'command-receipt:receipt-1:0',
    content: 'origin/main 已拉取并验证完成',
  };
  assert.equal(hasNewAssistantReply(baseline, [receipt], transcriptSequenceMark(atSend)), true,
    'the projected receipt is evidence tied to this send');
});

test('an empty baseline answers on a live line but not on a backfilled page', () => {
  const baseline = assistantKeySequence([]);
  assert.equal(hasNewAssistantReply(baseline, [line('m-progress')], null), true);
  assert.equal(
    hasNewAssistantReply(baseline, [{ ...line('m-history'), isHistorical: true }], null),
    false,
    'a history page rendering into an empty transcript is not an answer',
  );
  assert.equal(
    hasNewAssistantReply(baseline, [{ ...sequenced('m-history', 40), isHistorical: true }], null),
    false,
  );
});
