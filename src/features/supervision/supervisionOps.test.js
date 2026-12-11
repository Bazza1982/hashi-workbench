import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildDispatch,
  dispatchProblem,
  isCurrentRead,
  nextReadSequence,
  opsCapabilities,
  parseSkillList,
  supervisionOpsText,
} from './supervisionOps.js';

test('skills are split on commas and newlines, deduplicated and bounded', () => {
  const list = parseSkillList('vision, audio\nvision\n ,  web ');
  assert.deepEqual(list, ['vision', 'audio', 'web']);
  const long = parseSkillList(Array.from({ length: 80 }, (unused, index) => `s${index}`).join(','));
  assert.equal(long.length, 64);
});

test('a dispatch carries only the fields the operator filled in', () => {
  const payload = buildDispatch(['inst-a'], {
    model: { agent: 'kqs', default_model: '', effort: 'high' },
    compute_voice: { voice_provider: '' },
    agent: { prompt: 'be brief', skills: 'vision, audio' },
  });
  assert.deepEqual(payload.changes, {
    model: { agent: 'kqs', effort: 'high' },
    agent: { prompt: 'be brief', skills: ['vision', 'audio'] },
  });
  assert.deepEqual(payload.instances, ['inst-a']);
});

test('each role gets the operations HASHI allows it', () => {
  const standalone = opsCapabilities('standalone');
  assert.equal(standalone.canPair, true, 'a standalone instance mints the first invite');
  assert.equal(standalone.canInvite, true, 'a standalone instance can keep minting invites');
  assert.equal(standalone.canDispatch, false);
  assert.equal(standalone.canLeave, false, 'nothing to leave before pairing');
  const administrator = opsCapabilities('administrator');
  // HASHI's pair() only accepts a standalone instance
  // (orchestrator/supervision.py:877 -> already_paired / 409), so an
  // administrator must not be offered a Pair form it can never submit; it can
  // still mint invitations.
  assert.deepEqual(administrator, { canPair: false, canInvite: true, canDispatch: true, canLeave: true });
  const managed = opsCapabilities('managed');
  assert.equal(managed.canPair, false);
  assert.equal(managed.canInvite, false);
  assert.equal(managed.canDispatch, false);
  assert.equal(managed.canLeave, true);
});

test('an empty draft never leaves the console', () => {
  const payload = buildDispatch([], { model: {}, compute_voice: {}, agent: {} });
  assert.equal(dispatchProblem(payload), 'no_changes');
  // An empty selection used to travel as `instances: null`, which HASHI reads
  // as "every managed instance". The console must never widen on its own.
  assert.deepEqual(payload.instances, []);
  assert.equal(
    dispatchProblem({ changes: { model: { agent: 'may' } }, instances: [] }),
    'no_targets',
  );
  const filled = buildDispatch(['x'], { model: { agent: 'may' } });
  assert.equal(dispatchProblem(filled), '');
  assert.deepEqual(filled.instances, ['x']);
});

test('read sequences are per instance, so A cannot invalidate B', () => {
  const store = new Map();
  const firstA = nextReadSequence(store, 'A');
  const firstB = nextReadSequence(store, 'B');
  assert.equal(isCurrentRead(store, 'B', firstB), true);
  // A read abandoned after the operator moved on bumps only A's counter.
  const secondA = nextReadSequence(store, 'A');
  assert.equal(isCurrentRead(store, 'B', firstB), true, "B's read stays current");
  assert.equal(isCurrentRead(store, 'A', firstA), false, "A's first read is superseded");
  assert.equal(isCurrentRead(store, 'A', secondA), true);
});

test('every shipped language names the pairing and dispatch surfaces', () => {
  ['en', 'ja', 'zh-CN', 'zh-TW'].forEach((language) => {
    const copy = supervisionOpsText(language);
    ['pairTitle', 'dispatchTitle', 'dispatchSubmit', 'kick', 'unmanage', 'receipt'].forEach((key) => {
      assert.ok(copy[key] && copy[key].trim(), `${language}.${key}`);
      assert.equal(copy[key].includes('?'), false, `${language}.${key} has a mangled character`);
    });
  });
});
