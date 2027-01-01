import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  enableComposerImeDiagnostics,
  observeComposerImeDom,
  recordComposerImeDiagnostic,
  readComposerImeDiagnostics,
  composerImeDiagnosticLabels,
} from './composerImeDiagnostics.js';
import { installUiFetchTracing, flushUiDiagnostics } from '../../uiObservability.js';

function clockWindow() {
  const state = { now: 0 };
  const target = {
    performance: { now: () => state.now },
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0)' },
  };
  return { target, advance(ms) { state.now += ms; } };
}

function startWith(clock) {
  enableComposerImeDiagnostics(clock.target, { expiresInMs: 0 });
  recordComposerImeDiagnostic(null, 'composition_start');
}

function lastEntry() {
  const entries = readComposerImeDiagnostics();
  return entries[entries.length - 1];
}

for (const event of ['composition_end', 'composition_recover', 'composition_update']) {
  test('a stalled composition is reported on ' + event, () => {
    const clock = clockWindow();
    startWith(clock);
    clock.advance(2300);
    recordComposerImeDiagnostic(null, event);
    assert.equal(lastEntry().incident, 'composition_stalled');
  });
}

test('a fast composition is never flagged as stalled', () => {
  const clock = clockWindow();
  startWith(clock);
  clock.advance(200);
  recordComposerImeDiagnostic(null, 'composition_update');
  assert.equal(lastEntry().incident, undefined);
});

test('the remote adoption record keeps a phase the probe accepts', () => {
  const clock = clockWindow();
  enableComposerImeDiagnostics(clock.target, { expiresInMs: 0 });
  const entry = recordComposerImeDiagnostic(null, 'remote_adoption', 'applied');
  assert.ok(entry, 'a valid phase must produce a record');
  assert.equal(recordComposerImeDiagnostic(null, 'remote_adoption', 'applied_deferred'), null);
});

test('AgentPanel never passes a phase the probe drops', () => {
  const source = readFileSync(new URL('./AgentPanel.jsx', import.meta.url), 'utf8');
  const calls = [...source.matchAll(/diagnoseIme\(([^;]*)\)/g)].map(match => match[1]);
  assert.ok(calls.length > 0, 'AgentPanel records IME diagnostics');
  const labels = composerImeDiagnosticLabels();
  const events = new Set(Object.keys(labels.events));
  const phases = new Set(['observed', 'deferred', 'applied', 'settled']);
  for (const args of calls) {
    const literals = [...args.matchAll(/'([a-z_]+)'/g)].map(match => match[1]);
    assert.ok(literals.length > 0);
    assert.ok(events.has(literals[0]), 'the first literal must be an event: ' + literals[0]);
    for (const literal of literals.slice(1)) {
      assert.ok(phases.has(literal) || events.has(literal), 'unexpected literal: ' + literal);
    }
  }
});

const probeJournal = [];
let probeTelemetryWired = false;

function wireProbeTelemetry() {
  if (probeTelemetryWired) return;
  globalThis.fetch = async (input, init = {}) => {
    if (String(input) === '/api/chat/unread-state/telemetry') {
      const envelope = JSON.parse(String(init.body || '{}'));
      probeJournal.push(...(envelope.events || []));
      return Response.json({ ok: true, persisted: true, accepted_count: (envelope.events || []).length });
    }
    return Response.json({});
  };
  installUiFetchTracing(globalThis);
  probeTelemetryWired = true;
}

// 观测管道会为遥测批次挂定时器；测试里不让它们留在事件循环上。
function withoutTimers(run) {
  const originalSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = () => 0;
  try { return run(); } finally { globalThis.setTimeout = originalSetTimeout; }
}

function probeWindow(options = {}) {
  const clock = { now: 0 };
  const observers = [];
  const viewListeners = new Map();
  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.observed = [];
      this.disconnected = false;
      observers.push(this);
    }
    observe(target, options) { this.observed.push({ target, options }); }
    disconnect() { this.disconnected = true; }
  }
  const doc = { activeElement: null, visibilityState: 'visible' };
  const reads = { rect: 0, style: 0 };
  const makeComposer = width => {
    const field = { className: 'composer-field' };
    const node = {
      ownerDocument: doc,
      parentElement: field,
      value: '',
      selectionStart: 0,
      selectionEnd: 0,
      readOnly: false,
      disabled: false,
      scrollHeight: 84,
      scrollTop: 0,
      getBoundingClientRect() { reads.rect += 1; return { width, height: 42, top: 618 }; },
    };
    return { node, field };
  };
  const first = makeComposer(320);
  const node = first.node;
  const field = first.field;
  doc.activeElement = node;
  // A second session (ChatMode keeps up to six composers mounted) for the
  // "one observer per composer" cases.
  const second = options.second ? makeComposer(300) : null;
  const visualViewport = {
    width: 390,
    height: 500,
    offsetTop: 3,
    addEventListener(type, listener) { viewListeners.set(type, listener); },
    removeEventListener(type, listener) {
      if (viewListeners.get(type) === listener) viewListeners.delete(type);
    },
  };
  const target = {
    performance: { now: () => clock.now },
    navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', standalone: true },
    innerHeight: 664,
    visualViewport,
    MutationObserver: FakeMutationObserver,
    getComputedStyle() { reads.style += 1; return { fieldSizing: 'content' }; },
  };
  return {
    target,
    node,
    field,
    doc,
    observers,
    viewListeners,
    reads,
    second: second ? second.node : null,
    secondField: second ? second.field : null,
    advance: ms => { clock.now += ms; },
  };
}

test('an ime.incident carries a compact trail and a one-shot snapshot of the composer', async () => {
  wireProbeTelemetry();
  probeJournal.length = 0;
  const env = probeWindow();
  enableComposerImeDiagnostics(env.target, { expiresInMs: 0 });
  const detach = observeComposerImeDom(env.node);
  const observer = env.observers.at(-1);
  assert.ok(observer, 'the composer is observed with a MutationObserver');
  assert.deepEqual(observer.observed.map(entry => entry.target), [env.node, env.field]);
  for (const entry of observer.observed) {
    assert.deepEqual(entry.options, { attributes: true }, 'only attribute changes, no subtree or text');
  }

  const secret = '秘密拼音mimi';
  env.node.value = secret;
  env.node.selectionStart = 1;
  env.node.selectionEnd = 2;

  recordComposerImeDiagnostic(env.node, 'focus', 'observed', { value_length: secret.length });
  recordComposerImeDiagnostic(env.node, 'composition_start', 'observed', {
    value_length: secret.length, confirmed_length: 3,
  });
  recordComposerImeDiagnostic(env.node, 'composer_render', 'observed', {
    value_length: secret.length, confirmed_length: 3,
  });
  observer.callback([{ attributeName: 'style', target: env.field }]);
  observer.callback([{ attributeName: 'data-unknown', target: env.node }]);
  env.viewListeners.get('resize')();
  env.advance(2300);
  withoutTimers(() => recordComposerImeDiagnostic(env.node, 'composition_update', 'observed', {
    value_length: secret.length, confirmed_length: 3,
  }));

  assert.equal(await flushUiDiagnostics(), true);
  // Earlier cases in this file enqueue their own incidents; the last one is this probe's.
  const incident = probeJournal.filter(event => event.event === 'ime.incident').at(-1);
  assert.ok(incident, 'the stall incident was emitted');
  assert.equal(incident.incident_kind, 'composition_stalled');
  assert.equal(incident.ime_event, 'composition_update');
  assert.equal(typeof incident.ime_trail, 'string');
  assert.equal(typeof incident.ime_snapshot, 'string');
  for (const stage of ['focus', 'composition_start', 'composition_update',
    'composer_render', 'dom_mutation', 'viewport_change']) {
    assert.ok(incident.ime_trail.includes(stage), 'trail keeps ' + stage);
  }
  assert.ok(incident.ime_trail.length <= 1900, 'trail stays under the 1900 character budget');
  assert.match(incident.ime_trail, /(^|; )0ms composition_update\b/, incident.ime_trail);
  assert.ok(incident.ime_trail.includes('a=style t=field'), incident.ime_trail);
  assert.ok(incident.ime_trail.includes('a=other t=textarea'), incident.ime_trail);
  assert.match(incident.ime_trail, /-\d+ms [a-z_]+ [fs]=/);
  // A stall fires while composing, so the snapshot keeps only the cached
  // fieldSizing and the zero-reflow fields: no rect, no scroll sizes.
  assert.equal(incident.ime_snapshot,
    'ios=1 pwa=1 fs=content vv=390x500@3 ih=664 sel=1:2 active=same renders=1 muts=2');
  assert.equal(env.reads.rect, 0, 'a stall inside a composition reads no layout');
  assert.equal(env.reads.style, 1, 'only the focus-time fieldSizing cache read computed style');
  assert.ok(!JSON.stringify(probeJournal).includes('秘密'), 'the probe never reports typed text');
  assert.ok(!JSON.stringify(probeJournal).includes('mimi'), 'the probe never reports typed text');

  detach();
  assert.equal(observer.disconnected, true);
  assert.equal(env.viewListeners.size, 0);
});

test('normal composition updates never read layout or computed style', () => {
  const env = probeWindow();
  enableComposerImeDiagnostics(env.target, { expiresInMs: 0 });
  observeComposerImeDom(env.node);
  const observer = env.observers.at(-1);
  recordComposerImeDiagnostic(env.node, 'composition_start', 'observed', { value_length: 2 });
  observer.callback([{ attributeName: 'style', target: env.field }]);
  env.viewListeners.get('scroll')();
  env.advance(120);
  recordComposerImeDiagnostic(env.node, 'composer_render', 'observed', { value_length: 2 });
  recordComposerImeDiagnostic(env.node, 'composition_update', 'observed', { value_length: 2 });
  env.advance(120);
  recordComposerImeDiagnostic(env.node, 'composition_update', 'observed', { value_length: 2 });
  assert.equal(env.reads.rect, 0, 'typing never reads getBoundingClientRect');
  assert.equal(env.reads.style, 0, 'typing never reads getComputedStyle');

  env.advance(2300);
  withoutTimers(() => recordComposerImeDiagnostic(env.node, 'composition_update', 'observed', { value_length: 2 }));
  assert.equal(readComposerImeDiagnostics().at(-1).incident, 'composition_stalled');
  assert.equal(env.reads.rect, 0, 'a stall inside a composition still reads no layout');
  assert.equal(env.reads.style, 0, 'a stall inside a composition still reads no computed style');
});

test('an incident after the composition released reads the layout exactly once', async () => {
  wireProbeTelemetry();
  probeJournal.length = 0;
  const env = probeWindow();
  enableComposerImeDiagnostics(env.target, { expiresInMs: 0 });
  observeComposerImeDom(env.node);
  recordComposerImeDiagnostic(env.node, 'focus', 'observed', { value_length: 4 });
  const styleAfterFocus = env.reads.style;
  assert.equal(styleAfterFocus, 1, 'focus caches fieldSizing once');
  recordComposerImeDiagnostic(env.node, 'composition_start', 'observed', {
    value_length: 4, confirmed_length: 0,
  });
  recordComposerImeDiagnostic(env.node, 'composition_end', 'observed', {
    value_length: 4, confirmed_length: 0, field_state: 'released',
  });
  assert.equal(env.reads.rect, 0, 'a composition ending normally reads no layout');
  withoutTimers(() => recordComposerImeDiagnostic(env.node, 'composition_end_late', 'observed', {
    value_length: 4, confirmed_length: 0, field_state: 'released',
  }));
  assert.equal(await flushUiDiagnostics(), true);
  const incident = probeJournal.filter(event => event.event === 'ime.incident').at(-1);
  assert.ok(incident, 'the late composition end was reported');
  assert.equal(incident.incident_kind, 'tentative_text_left');
  assert.match(incident.ime_snapshot, /^ios=1 pwa=1 fs=content ta=320x42@618 sh=84 st=0 /, incident.ime_snapshot);
  assert.equal(env.reads.rect, 1, 'only a post-composition incident reads the layout, once');
});

test('a second mounted session keeps its own observer and its own snapshot', async () => {
  wireProbeTelemetry();
  probeJournal.length = 0;
  const env = probeWindow({ second: true });
  enableComposerImeDiagnostics(env.target, { expiresInMs: 0 });
  const nodeA = env.node;
  const nodeB = env.second;
  nodeA.selectionStart = 2;
  nodeA.selectionEnd = 5;
  const detachA = observeComposerImeDom(nodeA);
  const detachB = observeComposerImeDom(nodeB);
  const [observerA, observerB] = env.observers;
  assert.ok(observerA && observerB && observerA !== observerB, 'one observer per mounted composer');
  assert.deepEqual(observerA.observed.map(entry => entry.target), [nodeA, env.field]);
  assert.deepEqual(observerB.observed.map(entry => entry.target), [nodeB, env.secondField]);

  // B is mounted in another session but idle: its attribute churn belongs to no one.
  observerB.callback([{ attributeName: 'style', target: env.secondField }]);
  recordComposerImeDiagnostic(nodeA, 'focus', 'observed', { value_length: 3 });
  recordComposerImeDiagnostic(nodeA, 'composition_start', 'observed', {
    value_length: 3, confirmed_length: 0,
  });
  observerB.callback([{ attributeName: 'class', target: nodeB }]);
  assert.equal(readComposerImeDiagnostics().filter(entry => entry.event === 'dom_mutation').length, 0,
    'an idle session records no mutations');

  detachB();
  assert.equal(observerB.disconnected, true);
  assert.equal(observerA.disconnected, false, 'unmounting B never disconnects A');
  observerA.callback([{ attributeName: 'style', target: nodeA }]);
  observerA.callback([{ attributeName: 'rows', target: env.field }]);

  env.advance(2300);
  withoutTimers(() => recordComposerImeDiagnostic(nodeA, 'composition_update', 'observed', {
    value_length: 3, confirmed_length: 0,
  }));
  assert.equal(await flushUiDiagnostics(), true);
  const incident = probeJournal.filter(event => event.event === 'ime.incident').at(-1);
  assert.ok(incident, 'the stalled composition was reported from the session in use');
  assert.equal(incident.mount, 'node_1');
  assert.match(incident.ime_snapshot, /sel=2:5 active=same renders=0 muts=2$/, incident.ime_snapshot);
  assert.ok(incident.ime_snapshot.includes('fs=content'), incident.ime_snapshot);
  assert.ok(!incident.ime_snapshot.includes('ta='), 'no geometry is read while composing');
  detachA();
});

test('a burst of passive events coalesces instead of pushing the composition out of the trail', async () => {
  wireProbeTelemetry();
  probeJournal.length = 0;
  const env = probeWindow();
  enableComposerImeDiagnostics(env.target, { expiresInMs: 0 });
  observeComposerImeDom(env.node);
  recordComposerImeDiagnostic(env.node, 'focus', 'observed', { value_length: 4 });
  recordComposerImeDiagnostic(env.node, 'composition_start', 'observed', {
    value_length: 4, confirmed_length: 0,
  });
  for (let index = 0; index < 36; index += 1) env.viewListeners.get('resize')();
  env.advance(2300);
  withoutTimers(() => recordComposerImeDiagnostic(env.node, 'composition_update', 'observed', {
    value_length: 4, confirmed_length: 0,
  }));
  assert.equal(await flushUiDiagnostics(), true);
  const incident = probeJournal.filter(event => event.event === 'ime.incident').at(-1);
  assert.ok(incident, 'the stall incident was emitted');
  assert.ok(incident.ime_trail.includes('focus'), incident.ime_trail);
  assert.ok(incident.ime_trail.includes('composition_start'), incident.ime_trail);
  assert.match(incident.ime_trail, /viewport_change x36\b/, incident.ime_trail);
  assert.equal((incident.ime_trail.match(/viewport_change/g) || []).length, 1,
    'the burst occupies a single slot in the trail');
  const ring = readComposerImeDiagnostics();
  const bursts = ring.filter(entry => entry.event === 'viewport_change');
  assert.equal(bursts.length, 1);
  assert.equal(bursts[0].repeat, 36);
});

test('unmounting one session never inherits another session stalled composition', () => {
  const env = probeWindow({ second: true });
  enableComposerImeDiagnostics(env.target, { expiresInMs: 0 });
  const nodeA = env.node;
  const nodeB = env.second;
  observeComposerImeDom(nodeA);
  const detachB = observeComposerImeDom(nodeB);
  recordComposerImeDiagnostic(nodeA, 'focus', 'observed', { value_length: 3 });
  recordComposerImeDiagnostic(nodeA, 'composition_start', 'observed', {
    value_length: 3, confirmed_length: 0,
  });
  env.advance(1800);
  detachB();
  recordComposerImeDiagnostic(nodeB, 'textarea_unmount', 'observed', { value_length: 0 });
  assert.equal(readComposerImeDiagnostics().filter(entry => entry.incident).length, 0,
    'session B unmounting while session A composes is not a stall');
  withoutTimers(() => recordComposerImeDiagnostic(nodeA, 'composition_update', 'observed', {
    value_length: 3, confirmed_length: 0,
  }));
  assert.equal(readComposerImeDiagnostics().at(-1).incident, 'composition_stalled',
    'session A still reports its own stall');
});

test('alternating passive events never crowd focus or composition_start out of the trail', async () => {
  wireProbeTelemetry();
  probeJournal.length = 0;
  const env = probeWindow();
  enableComposerImeDiagnostics(env.target, { expiresInMs: 0 });
  observeComposerImeDom(env.node);
  const observer = env.observers.at(-1);
  recordComposerImeDiagnostic(env.node, 'focus', 'observed', { value_length: 4 });
  recordComposerImeDiagnostic(env.node, 'composition_start', 'observed', {
    value_length: 4, confirmed_length: 0,
  });
  for (let index = 0; index < 36; index += 1) {
    env.viewListeners.get('resize')();
    observer.callback([{ attributeName: 'style', target: env.field }]);
  }
  env.advance(2300);
  withoutTimers(() => recordComposerImeDiagnostic(env.node, 'composition_update', 'observed', {
    value_length: 4, confirmed_length: 0,
  }));
  assert.equal(await flushUiDiagnostics(), true);
  const incident = probeJournal.filter(event => event.event === 'ime.incident').at(-1);
  assert.ok(incident, 'the stall incident was emitted');
  assert.ok(incident.ime_trail.includes('focus'), incident.ime_trail);
  assert.ok(incident.ime_trail.includes('composition_start'), incident.ime_trail);
  assert.ok(incident.ime_trail.includes('composition_update'), incident.ime_trail);
  assert.ok(incident.ime_trail.length <= 1900, 'trail stays under the 1900 character budget');
  const focusAt = incident.ime_trail.indexOf('focus');
  const startAt = incident.ime_trail.indexOf('composition_start');
  assert.ok(focusAt !== -1 && focusAt < startAt, 'key events stay in chronological order');
});

test('a long draft leaves focus and composition_start inside the 1900 character trail budget', async () => {
  wireProbeTelemetry();
  probeJournal.length = 0;
  const env = probeWindow();
  enableComposerImeDiagnostics(env.target, { expiresInMs: 0 });
  observeComposerImeDom(env.node);
  const observer = env.observers.at(-1);
  const draft = {
    value_length: 1032,
    confirmed_length: 0,
    selection_start: 1032,
    selection_end: 1032,
    input_type: 'insertCompositionText',
    chars: 1032,
  };
  recordComposerImeDiagnostic(env.node, 'focus', 'observed', draft);
  recordComposerImeDiagnostic(env.node, 'composition_start', 'observed', draft);
  for (let index = 0; index < 17; index += 1) {
    withoutTimers(() => recordComposerImeDiagnostic(env.node, 'composition_update', 'observed', draft));
  }
  // 五轮交替被动事件，都在关键事件之后：按时间倒序截断时它们会先吃掉字符预算。
  for (let round = 0; round < 5; round += 1) {
    env.viewListeners.get('resize')();
    observer.callback([{ attributeName: 'style', target: env.field }]);
  }
  env.advance(2300);
  withoutTimers(() => recordComposerImeDiagnostic(env.node, 'composition_update', 'observed', draft));
  assert.equal(await flushUiDiagnostics(), true);
  const incident = probeJournal.filter(event => event.event === 'ime.incident').at(-1);
  assert.ok(incident, 'the stalled composition was reported under a long draft');
  assert.ok(incident.ime_trail.length <= 1900,
    `trail stays inside the budget, got ${incident.ime_trail.length}`);
  assert.ok(incident.ime_trail.includes('focus'), incident.ime_trail);
  assert.ok(incident.ime_trail.includes('composition_start'), incident.ime_trail);
  assert.ok(incident.ime_trail.indexOf('focus') < incident.ime_trail.indexOf('composition_start'),
    'key events stay in chronological order');
});

test('iOS reports a plain-insert burst when no composition ever starts', async () => {
  wireProbeTelemetry();
  probeJournal.length = 0;
  const env = probeWindow();
  enableComposerImeDiagnostics(env.target, { expiresInMs: 0 });
  recordComposerImeDiagnostic(env.node, 'focus', 'observed', { value_length: 0 });
  const first = recordComposerImeDiagnostic(env.node, 'plain_insert', 'observed', { value_length: 1, chars: 1 });
  env.advance(140);
  const second = recordComposerImeDiagnostic(env.node, 'plain_insert', 'observed', { value_length: 2, chars: 1 });
  assert.equal(first.incident, undefined, 'one stray letter is not an incident');
  assert.equal(second.incident, undefined, 'two letters still need the third');
  env.advance(140);
  const third = withoutTimers(() => recordComposerImeDiagnostic(env.node, 'plain_insert', 'observed',
    { value_length: 3, chars: 1 }));
  assert.equal(third.incident, 'ios_plain_insert_burst');
  env.advance(140);
  const fourth = withoutTimers(() => recordComposerImeDiagnostic(env.node, 'plain_insert', 'observed',
    { value_length: 4, chars: 1 }));
  assert.equal(fourth.incident, undefined, 'a reported run re-arms instead of firing on every key');
  assert.equal(await flushUiDiagnostics(), true);
  const incidents = probeJournal.filter(event => event.event === 'ime.incident'
    && event.incident_kind === 'ios_plain_insert_burst');
  assert.equal(incidents.length, 1, 'one incident per burst');
  const [incident] = incidents;
  assert.equal(incident.ime_event, 'plain_insert');
  assert.equal(incident.value_length, 3);
  assert.equal(typeof incident.ime_trail, 'string');
  assert.ok(incident.ime_trail.includes('plain_insert'), incident.ime_trail);
  assert.ok(incident.ime_trail.includes('focus'), incident.ime_trail);
  assert.ok(incident.ime_snapshot.startsWith('ios=1 '), incident.ime_snapshot);
  assert.ok(!JSON.stringify(probeJournal).includes('mimi'), 'no typed text ever leaves the probe');
});

test('iOS reports a short run of input that is wiped back to empty', async () => {
  wireProbeTelemetry();
  probeJournal.length = 0;
  const env = probeWindow();
  enableComposerImeDiagnostics(env.target, { expiresInMs: 0 });
  recordComposerImeDiagnostic(env.node, 'focus', 'observed', { value_length: 0 });
  for (let index = 1; index <= 4; index += 1) {
    env.advance(120);
    withoutTimers(() => recordComposerImeDiagnostic(env.node, 'input_observed', 'observed',
      { value_length: index, input_type: 'insertText' }));
  }
  env.advance(200);
  const cleared = withoutTimers(() => recordComposerImeDiagnostic(env.node, 'blur', 'observed',
    { value_length: 0 }));
  assert.equal(cleared.incident, 'rapid_input_clear_reset');
  assert.equal(await flushUiDiagnostics(), true);
  const incident = probeJournal.filter(event => event.event === 'ime.incident').at(-1);
  assert.ok(incident, 'the wipe was reported');
  assert.equal(incident.incident_kind, 'rapid_input_clear_reset');
  assert.equal(incident.ime_event, 'blur');
  assert.ok(incident.ime_trail.includes('input_observed'), incident.ime_trail);
  assert.ok(incident.ime_trail.includes('blur'), incident.ime_trail);
});

test('a long silence or a real composition never counts towards an iOS burst', async () => {
  wireProbeTelemetry();
  probeJournal.length = 0;
  const env = probeWindow();
  enableComposerImeDiagnostics(env.target, { expiresInMs: 0 });
  recordComposerImeDiagnostic(env.node, 'focus', 'observed', { value_length: 0 });
  recordComposerImeDiagnostic(env.node, 'plain_insert', 'observed', { value_length: 1, chars: 1 });
  recordComposerImeDiagnostic(env.node, 'plain_insert', 'observed', { value_length: 2, chars: 1 });
  // A real composition proves the candidate bar works: the run restarts.
  recordComposerImeDiagnostic(env.node, 'composition_start', 'observed', { value_length: 2 });
  recordComposerImeDiagnostic(env.node, 'composition_end', 'observed', { value_length: 3 });
  env.advance(600);
  const afterComposition = recordComposerImeDiagnostic(env.node, 'plain_insert', 'observed',
    { value_length: 4, chars: 1 });
  assert.equal(afterComposition.incident, undefined);
  env.advance(2400);
  const afterSilence = recordComposerImeDiagnostic(env.node, 'plain_insert', 'observed',
    { value_length: 5, chars: 1 });
  assert.equal(afterSilence.incident, undefined, 'letters spread over seconds are not a burst');
  assert.equal(probeJournal.filter(event => event.event === 'ime.incident').length, 0);
});

test('the iOS burst rules stay off on a desktop keyboard', () => {
  const clock = clockWindow();
  enableComposerImeDiagnostics(clock.target, { expiresInMs: 0 });
  recordComposerImeDiagnostic(null, 'focus', 'observed', { value_length: 0 });
  for (let index = 1; index <= 4; index += 1) {
    const entry = recordComposerImeDiagnostic(null, 'input_observed', 'observed',
      { value_length: index, input_type: 'insertText' });
    assert.equal(entry.incident, undefined);
  }
  const cleared = recordComposerImeDiagnostic(null, 'blur', 'observed', { value_length: 0 });
  assert.equal(cleared.incident, undefined);
});

test('iOS backspacing a short run to an empty field reports the wipe', async () => {
  wireProbeTelemetry();
  probeJournal.length = 0;
  const env = probeWindow();
  enableComposerImeDiagnostics(env.target, { expiresInMs: 0 });
  recordComposerImeDiagnostic(env.node, 'focus', 'observed', { value_length: 0 });
  for (let index = 1; index <= 3; index += 1) {
    env.advance(120);
    withoutTimers(() => recordComposerImeDiagnostic(env.node, 'plain_insert', 'observed',
      { value_length: index, chars: 1 }));
  }
  env.advance(160);
  // The field keeps focus and the keyboard: the wipe arrives as a plain_delete
  // instead of a blur, and it is the same incident.
  const cleared = withoutTimers(() => recordComposerImeDiagnostic(env.node, 'plain_delete', 'observed',
    { value_length: 0, input_type: 'deleteContentBackward' }));
  assert.equal(cleared.incident, 'rapid_input_clear_reset');
  assert.equal(await flushUiDiagnostics(), true);
  const incident = probeJournal.filter(event => event.event === 'ime.incident'
    && event.incident_kind === 'rapid_input_clear_reset').at(-1);
  assert.ok(incident, 'the wipe was reported');
  assert.equal(incident.ime_event, 'plain_delete');
  assert.equal(incident.value_length, 0);
  assert.ok(incident.ime_trail.includes('plain_insert'), incident.ime_trail);
  assert.ok(incident.ime_trail.includes('plain_delete'), incident.ime_trail);
});

test('a delete that leaves text behind is neither a wipe nor an insert', () => {
  const env = probeWindow();
  enableComposerImeDiagnostics(env.target, { expiresInMs: 0 });
  recordComposerImeDiagnostic(env.node, 'focus', 'observed', { value_length: 0 });
  for (let index = 1; index <= 3; index += 1) {
    env.advance(120);
    recordComposerImeDiagnostic(env.node, 'plain_insert', 'observed', { value_length: index, chars: 1 });
  }
  env.advance(120);
  const partial = recordComposerImeDiagnostic(env.node, 'plain_delete', 'observed',
    { value_length: 2, input_type: 'deleteContentBackward' });
  assert.equal(partial.incident, undefined, 'text is still there, so nothing was wiped');
  // The run was broken by the delete: two more letters do not make a burst.
  env.advance(120);
  const first = recordComposerImeDiagnostic(env.node, 'plain_insert', 'observed', { value_length: 3, chars: 1 });
  env.advance(120);
  const second = recordComposerImeDiagnostic(env.node, 'plain_insert', 'observed', { value_length: 4, chars: 1 });
  assert.equal(first.incident, undefined);
  assert.equal(second.incident, undefined);
});

test('a plain delete is dropped on a desktop keyboard', () => {
  const clock = clockWindow();
  enableComposerImeDiagnostics(clock.target, { expiresInMs: 0 });
  recordComposerImeDiagnostic(null, 'focus', 'observed', { value_length: 0 });
  const deleted = recordComposerImeDiagnostic(null, 'plain_delete', 'observed', { value_length: 0 });
  assert.equal(deleted, null, 'desktop typing stays out of the ring');
});
test('iOS: two letters backspaced away report the wipe before four inputs', async () => {
  wireProbeTelemetry();
  probeJournal.length = 0;
  const env = probeWindow();
  enableComposerImeDiagnostics(env.target, { expiresInMs: 0 });
  recordComposerImeDiagnostic(env.node, 'focus', 'observed', { value_length: 0 });
  for (const value_length of [1, 2]) {
    env.advance(120);
    withoutTimers(() => recordComposerImeDiagnostic(env.node, 'plain_insert', 'observed',
      { value_length, chars: 1 }));
  }
  env.advance(140);
  const partial = withoutTimers(() => recordComposerImeDiagnostic(env.node, 'plain_delete', 'observed',
    { value_length: 1, input_type: 'deleteContentBackward' }));
  assert.equal(partial.incident, undefined, 'text is still in the field');
  env.advance(140);
  const cleared = withoutTimers(() => recordComposerImeDiagnostic(env.node, 'plain_delete', 'observed',
    { value_length: 0, input_type: 'deleteContentBackward' }));
  assert.equal(cleared.incident, 'rapid_input_clear_reset');
  assert.equal(await flushUiDiagnostics(), true);
  const incident = probeJournal.filter(event => event.event === 'ime.incident').at(-1);
  assert.ok(incident, 'the wipe was reported');
  assert.equal(incident.incident_kind, 'rapid_input_clear_reset');
  assert.equal(incident.ime_event, 'plain_delete');
  assert.equal(incident.value_length, 0);
  assert.ok(incident.ime_trail.includes('plain_insert'), incident.ime_trail);
  assert.ok(incident.ime_trail.includes('v=1'), incident.ime_trail);
});

test('iOS: one delete that empties the field after two letters is the wipe', async () => {
  wireProbeTelemetry();
  probeJournal.length = 0;
  const env = probeWindow();
  enableComposerImeDiagnostics(env.target, { expiresInMs: 0 });
  recordComposerImeDiagnostic(env.node, 'focus', 'observed', { value_length: 0 });
  for (const value_length of [1, 2]) {
    env.advance(120);
    withoutTimers(() => recordComposerImeDiagnostic(env.node, 'plain_insert', 'observed',
      { value_length, chars: 1 }));
  }
  env.advance(160);
  const cleared = withoutTimers(() => recordComposerImeDiagnostic(env.node, 'plain_delete', 'observed',
    { value_length: 0, input_type: 'deleteWordBackward' }));
  assert.equal(cleared.incident, 'rapid_input_clear_reset');
});

test('a focused render on iOS counts towards the incident snapshot', async () => {
  wireProbeTelemetry();
  probeJournal.length = 0;
  const env = probeWindow();
  enableComposerImeDiagnostics(env.target, { expiresInMs: 0 });
  recordComposerImeDiagnostic(env.node, 'focus', 'observed', { value_length: 0 });
  env.advance(90);
  withoutTimers(() => recordComposerImeDiagnostic(env.node, 'composer_render', 'observed',
    { value_length: 0, confirmed_length: 0 }));
  for (const value_length of [1, 2, 3]) {
    env.advance(120);
    withoutTimers(() => recordComposerImeDiagnostic(env.node, 'plain_insert', 'observed',
      { value_length, chars: 1 }));
  }
  assert.equal(await flushUiDiagnostics(), true);
  const incident = probeJournal.filter(event => event.event === 'ime.incident').at(-1);
  assert.ok(incident, 'the burst was reported');
  assert.equal(incident.incident_kind, 'ios_plain_insert_burst');
  assert.ok(incident.ime_trail.includes('composer_render'), incident.ime_trail);
  assert.ok(incident.ime_snapshot.includes('renders=1'), incident.ime_snapshot);
});

test('a scroll write during a focused session joins the ring and the trail', async () => {
  wireProbeTelemetry();
  probeJournal.length = 0;
  const env = probeWindow();
  enableComposerImeDiagnostics(env.target, { expiresInMs: 0 });
  recordComposerImeDiagnostic(env.node, 'focus', 'observed', { value_length: 0 });
  env.advance(80);
  const scroll = withoutTimers(() => recordComposerImeDiagnostic(env.node, 'chat_scroll_write', 'applied', {
    value_length: 0, scroll_reason: 'follow_new_content', scroll_top: 613, distance_from_latest: 24,
  }));
  assert.equal(scroll.event, 'chat_scroll_write');
  assert.equal(scroll.scroll_reason, 'follow_new_content');
  const unknown = withoutTimers(() => recordComposerImeDiagnostic(env.node, 'chat_scroll_write', 'applied', {
    value_length: 0, scroll_reason: 'not_a_known_reason',
  }));
  assert.equal(unknown.scroll_reason, 'other', 'only the fixed reasons are kept');
  for (const value_length of [1, 2, 3]) {
    env.advance(120);
    withoutTimers(() => recordComposerImeDiagnostic(env.node, 'plain_insert', 'observed',
      { value_length, chars: 1 }));
  }
  assert.equal(await flushUiDiagnostics(), true);
  const incident = probeJournal.filter(event => event.event === 'ime.incident').at(-1);
  assert.ok(incident, 'the burst was reported');
  assert.ok(incident.ime_trail.includes('chat_scroll_write'), incident.ime_trail);
  assert.ok(incident.ime_trail.includes('sr=follow_new_content'), incident.ime_trail);
});
