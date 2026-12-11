import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BLACKBOARD_EGRESS_BROWSER_CSP,
  BLACKBOARD_EGRESS_HOST,
  BLACKBOARD_EGRESS_HOST_UNKNOWN,
  sandboxEgressPolicy,
  stripNavigationMarkup,
} from './blackboardPolicy.js';
import { applyLayoutSwitch, layoutLeavesBlackboard } from './blackboardNavigation.js';
import {
  BRIDGE_CHANNEL,
  SRCDOC_CSP,
  blackboardHref,
  blackboardTargetFromHref,
  buildSrcDoc,
  createStateCoalescer,
  findBlackboardLinks,
  libraryPlan,
  narrationSegments,
  parseBlackboardPath,
  parseBridgeMessage,
} from './blackboardPolicy.js';

test('a deep link is only /blackboard/<instance>/<id>', () => {
  assert.deepEqual(parseBlackboardPath('/blackboard/lab/bb_01'), { instance: 'lab', blackboardId: 'bb_01' });
  assert.deepEqual(parseBlackboardPath('/blackboard/lab/bb_01/'), { instance: 'lab', blackboardId: 'bb_01' });
  assert.deepEqual(parseBlackboardPath('/blackboard/lab/bb_01?x=1#y'), { instance: 'lab', blackboardId: 'bb_01' });
  assert.deepEqual(parseBlackboardPath('/blackboard/lab%2Dlab/bb%2E1'), { instance: 'lab-lab', blackboardId: 'bb.1' });

  assert.equal(parseBlackboardPath('/'), null);
  assert.equal(parseBlackboardPath('/blackboard'), null);
  assert.equal(parseBlackboardPath('/blackboard/lab'), null);
  assert.equal(parseBlackboardPath('/blackboard/lab/bb/extra'), null);
  assert.equal(parseBlackboardPath('/chat/lab/bb'), null);
  assert.equal(parseBlackboardPath('/blackboard/..%2Fetc/passwd'), null);
  assert.equal(parseBlackboardPath('/blackboard/lab/../bb'), null);
  assert.equal(parseBlackboardPath('/blackboard//bb'), null);
  assert.equal(parseBlackboardPath(`/blackboard/${'a'.repeat(65)}/bb`), null);
});

test('an absolute URL points at the same in-app target', () => {
  assert.deepEqual(
    blackboardTargetFromHref('https://workbench.local:3001/blackboard/lab/bb_01'),
    { instance: 'lab', blackboardId: 'bb_01', href: '/blackboard/lab/bb_01' },
  );
  assert.deepEqual(
    blackboardTargetFromHref('/blackboard/lab/bb_01'),
    { instance: 'lab', blackboardId: 'bb_01', href: '/blackboard/lab/bb_01' },
  );
  assert.equal(blackboardTargetFromHref('https://example.com/nothing'), null);
  assert.equal(blackboardTargetFromHref(''), null);
  assert.equal(blackboardHref('lab', 'bb 1'), null);
});

test('links written in chat text are found once each', () => {
  const text = [
    'Rewrote the deck: /blackboard/lab/bb_01',
    'and mirrored at https://wb.local/blackboard/lab/bb_01',
    'keep chatting at /blackboard/lab/bb_02.',
    'unrelated /blackboard/ only, and /chat/lab',
  ].join('\n');
  const links = findBlackboardLinks(text);
  assert.deepEqual(links.map((entry) => entry.href), ['/blackboard/lab/bb_01', '/blackboard/lab/bb_02']);
  assert.deepEqual(findBlackboardLinks('nothing here'), []);
  assert.deepEqual(findBlackboardLinks(null), []);
});

test('libraries come from the manifest allowlist or are reported', () => {
  const manifest = {
    libraries: [
      { name: 'motion', file: 'motion-12.23.6.min.js', version: '12.23.6' },
      { name: 'p5', file: 'p5-1.11.3.min.js', version: '1.11.3' },
      { name: 'evil', file: '../escape.js' },
      { name: 'Bad Name', file: 'x.js' },
    ],
  };
  const plan = libraryPlan(['Motion', 'p5', 'motion', 'nope', 'evil', '', null], manifest);
  assert.deepEqual(plan.load.map((entry) => entry.name), ['motion', 'p5']);
  assert.deepEqual(plan.load.map((entry) => entry.url), ['/blackboard/libs/motion-12.23.6.min.js', '/blackboard/libs/p5-1.11.3.min.js']);
  assert.deepEqual(plan.unavailable, ['nope', 'evil']);

  assert.deepEqual(libraryPlan(['p5'], null), { load: [], unavailable: ['p5'] });
  assert.deepEqual(libraryPlan(null, manifest), { load: [], unavailable: [] });
});

test('the sandbox document carries its policy, its bridge and its libraries in that order', () => {
  const html = '<h1>hi</h1><script>window.blackboard.setState({ ok: 1 });</script>';
  const doc = buildSrcDoc({
    html,
    blackboardId: 'bb_01',
    hostRuntime: 'window.__id = "__BLACKBOARD_ID__"; /* </script> */',
    libraries: [{ name: 'motion', source: 'window.Motion = {}; </script>' }],
    title: 'A <deck>',
  });

  assert.ok(doc.includes(`Content-Security-Policy" content="${SRCDOC_CSP}"`), 'CSP meta is present');
  assert.ok(SRCDOC_CSP.includes("default-src 'none'"));
  assert.ok(SRCDOC_CSP.includes("connect-src 'none'"), 'the document has no network of its own');
  assert.ok(doc.includes('window.__id = "bb_01"'), 'the id is stamped into the runtime');
  assert.ok(doc.includes('<title>A &lt;deck&gt;</title>'), 'the title is escaped');

  const hostAt = doc.indexOf('data-blackboard-host');
  const libAt = doc.indexOf('data-library="motion"');
  const rootAt = doc.indexOf('id="blackboard-root"');
  assert.ok(hostAt > 0 && libAt > hostAt && rootAt > libAt, 'host runtime, then libraries, then markup');

  assert.equal((doc.match(/<\/script>/g) || []).length, 3, 'only the real closing tags remain');
  assert.ok(!doc.includes('window.Motion = {}; </script>'), 'an embedded </script> cannot break out');
});

test('only this document, on this channel, may speak to the bridge', () => {
  const ok = { channel: BRIDGE_CHANNEL, blackboard_id: 'bb_01', kind: 'state', payload: { state: { a: 1 } } };
  assert.deepEqual(parseBridgeMessage(ok, { blackboardId: 'bb_01' }), { kind: 'state', payload: { state: { a: 1 } } });
  assert.deepEqual(parseBridgeMessage({ ...ok, payload: undefined }, { blackboardId: 'bb_01' }), { kind: 'state', payload: null });

  assert.equal(parseBridgeMessage(ok, { blackboardId: 'bb_02' }), null, 'another document is ignored');
  assert.equal(parseBridgeMessage({ ...ok, channel: 'other' }, { blackboardId: 'bb_01' }), null);
  assert.equal(parseBridgeMessage({ ...ok, kind: 'eval' }, { blackboardId: 'bb_01' }), null);
  assert.equal(parseBridgeMessage('nope', { blackboardId: 'bb_01' }), null);
  assert.equal(parseBridgeMessage(null, { blackboardId: 'bb_01' }), null);
});

test('state reports are coalesced, deduplicated and flushed on exit', async () => {
  const sent = [];
  const coalescer = createStateCoalescer({ intervalMs: 20, onSend: (snapshot) => sent.push(snapshot) });

  coalescer.offer({ slide: 1 });
  coalescer.offer({ slide: 2 });
  coalescer.offer({ slide: 3 });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(sent, [{ slide: 3 }], 'only the newest snapshot of the window is sent');

  coalescer.offer({ slide: 3 });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(sent, [{ slide: 3 }], 'an unchanged snapshot is not repeated');

  coalescer.offer({ slide: 4 });
  assert.deepEqual(coalescer.flush(), { slide: 4 }, 'exit sends what is still pending');
  assert.deepEqual(sent, [{ slide: 3 }, { slide: 4 }]);
  assert.equal(coalescer.pending(), null);
  coalescer.flush();
  assert.deepEqual(sent, [{ slide: 3 }, { slide: 4 }], 'a second flush is a no-op');
});

test('a named event schedules its own report and never carries a state', async () => {
  const sent = [];
  const coalescer = createStateCoalescer({
    intervalMs: 20,
    onSend: (state, events) => sent.push({ state, events }),
  });

  // A board that only emits — never calls setState — still reaches HASHI. It
  // carries no state: this page's copy is older than whatever HASHI holds
  // (another viewer may have saved since), and sending it would overwrite that
  // newer save.
  coalescer.offerEvent({ type: 'pick', data: { choice: 'B' } });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(
    sent,
    [{ state: null, events: [{ type: 'pick', data: { choice: 'B' } }] }],
    'the event alone scheduled a report, with its data and no state',
  );

  for (let i = 0; i < 25; i += 1) coalescer.offerEvent({ type: 'e' + i });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(sent[sent.length - 1].events.length, 20, 'the batch is capped like the report contract');
  assert.equal(sent[sent.length - 1].events[19].type, 'e24', 'the newest events are the ones kept');
  assert.equal(sent[sent.length - 1].state, null, 'a batched event report carries no state either');

  coalescer.offerEvent({ type: 'last' });
  assert.equal(coalescer.flush(), null, 'exit reports the event without claiming a state');
  assert.deepEqual(sent[sent.length - 1].events, [{ type: 'last' }], 'the pending event is not lost on exit');
});

test('a report carries a state only when this document changed one', async () => {
  const sent = [];
  const coalescer = createStateCoalescer({
    intervalMs: 20,
    onSend: (state, events) => sent.push({ state, events }),
  });

  coalescer.offerEvent({ type: 'pick', data: { choice: 'A' } });
  coalescer.offer({ slide: 12 });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(
    sent,
    [{ state: { slide: 12 }, events: [{ type: 'pick', data: { choice: 'A' } }] }],
    'a real setState is what puts a state on the wire; events ride along',
  );

  coalescer.offerEvent({ type: 'pick', data: { choice: 'B' } });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(
    sent[1],
    { state: null, events: [{ type: 'pick', data: { choice: 'B' } }] },
    'a later event-only report does not repeat the state it sent before',
  );
});


test('narration is spoken one segment at a time', () => {
  assert.deepEqual(
    narrationSegments({ segments: [{ text: 'one', caption: '1' }, 'two', { text: '  ' }] }),
    [{ index: 0, text: 'one', caption: '1' }, { index: 1, text: 'two', caption: 'two' }],
  );
  const spoken = narrationSegments({ script: 'First point. 第二点。Third!' });
  assert.deepEqual(spoken.map((entry) => entry.text), ['First point.', '第二点。', 'Third!']);
  assert.deepEqual(narrationSegments(null), []);
  assert.deepEqual(narrationSegments({}), []);
});

test('navigation markup is removed before the frame is built', () => {
  assert.equal(
    stripNavigationMarkup('<meta http-equiv="refresh" content="0;url=https://example.com"><h1>keep</h1>'),
    '<h1>keep</h1>',
  );
  assert.equal(stripNavigationMarkup('<base href="https://example.com/"><p>keep</p>'), '<p>keep</p>');
  assert.equal(
    stripNavigationMarkup('<meta name="viewport" content="width=device-width"><p>keep</p>'),
    '<meta name="viewport" content="width=device-width"><p>keep</p>',
    'only the two navigation tags are touched',
  );
});

test('every top-level switch leaves an open Blackboard', () => {
  const entry = { instance: 'inst-a', blackboardId: 'bb-1' };
  assert.equal(layoutLeavesBlackboard(entry, 'canvas'), true);
  assert.equal(layoutLeavesBlackboard(entry, 'blackboard'), false);
  assert.equal(layoutLeavesBlackboard(null, 'canvas'), false);

  const calls = [];
  applyLayoutSwitch({ entry, exit: () => calls.push('exit'), setLayout: (next) => calls.push(next), next: 'canvas' });
  assert.deepEqual(calls, ['exit', 'canvas'], 'leaving the mode drops the entry and then applies the mode');
  const within = [];
  applyLayoutSwitch({ entry, exit: () => within.push('exit'), setLayout: (next) => within.push(next), next: 'blackboard' });
  assert.deepEqual(within, ['blackboard'], 'staying in the Blackboard keeps the entry');
});

test('desktop hosts must confirm the guard; ordinary browsers use the CSP sandbox', () => {
  assert.deepEqual(
    sandboxEgressPolicy({ present: true, state: { blackboard: { sandboxEgressGuard: true } } }),
    { enforced: true, mode: BLACKBOARD_EGRESS_HOST, reason: '' },
    'desktop host with egress guard uses host-guard mode',
  );
  for (const state of [{}, { blackboard: {} }, { blackboard: { sandboxEgressGuard: false } }, { blackboard: { sandboxEgressGuard: 'true' } }, null]) {
    assert.deepEqual(
      sandboxEgressPolicy({ present: true, state }),
      { enforced: false, mode: BLACKBOARD_EGRESS_BROWSER_CSP, reason: BLACKBOARD_EGRESS_HOST_UNKNOWN },
      'a host that cannot prove its egress guard does not get to run the document',
    );
  }
  assert.deepEqual(
    sandboxEgressPolicy({ present: false, state: null }),
    { enforced: true, mode: BLACKBOARD_EGRESS_BROWSER_CSP, reason: '' },
    'a plain browser uses the browser CSP sandbox',
  );
  assert.deepEqual(
    sandboxEgressPolicy(null),
    { enforced: true, mode: BLACKBOARD_EGRESS_BROWSER_CSP, reason: '' },
    'a missing host object also uses the browser CSP sandbox',
  );
});
