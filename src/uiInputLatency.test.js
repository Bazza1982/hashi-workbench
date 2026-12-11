import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INPUT_DETAIL_LIMIT,
  INPUT_LATENCY_SLOW_MS,
  clampMs,
  createInputLatencyRecorder,
  diagnosticSource,
  inputFallbackSegments,
  inputSegmentsFromEventTiming,
  longAnimationFrameFacts,
  longTaskFacts,
  preciseMs,
} from './uiInputLatency.js';

const element = {
  tag: 'textarea',
  element_id: 'composer-input',
  class_name: 'chat-composer__input',
  input_type: 'textarea',
  test_id: 'composer',
  accessible_label: 'Message',
  value_length: 7,
};
const target = { tagName: 'TEXTAREA', isContentEditable: false };
const inputEvent = (overrides = {}) => ({ timeStamp: 1000, target, isComposing: false, ...overrides });

function harness() {
  const clock = { value: 0 };
  const timers = new Map();
  const frames = [];
  const detail = [];
  const summary = [];
  let nextTimer = 1;
  const recorder = createInputLatencyRecorder({
    now: () => clock.value,
    schedule: (callback, delay) => {
      const id = nextTimer += 1;
      timers.set(id, { callback, delay });
      return id;
    },
    cancel: (id) => timers.delete(id),
    frame: (callback) => frames.push(callback),
    describeElement: () => element,
    describeInteraction: () => ({ interactionId: 'interaction-typing', traceId: 'trace-typing' }),
    describeRecentActivity: () => ['network.fetch_summary@-40ms'],
    emitDetail: (event, details) => detail.push({ event, ...details }),
    recordSummary: (event, dimensions, durationMs) => summary.push({ event, dimensions, durationMs }),
  });
  return {
    recorder, clock, timers, frames, detail, summary,
    runFrame(timestamp) { frames.shift()?.(timestamp); },
    fireTimeout(delay = 1000) { for (const [id, timer] of [...timers]) if (timer.delay === delay) { timers.delete(id); timer.callback(); } },
  };
}

test('one input entry is split into queueing, handling and presentation parts that add up to the browser total', () => {
  const segments = inputSegmentsFromEventTiming({
    startTime: 1000, processingStart: 1180, processingEnd: 1190, duration: 300,
  });
  assert.deepEqual(segments, {
    queue_wait_ms: 180,
    handling_ms: 10,
    presentation_wait_ms: 110,
    total_ms: 300,
    timing_source: 'event_timing',
    presentation_source: 'event_timing_duration',
    unknown_segment_count: 0,
  });
  assert.equal(segments.queue_wait_ms + segments.handling_ms + segments.presentation_wait_ms, segments.total_ms);
});

test('a handler that blocks is distinguishable from a frame that is presented late', () => {
  const blockedHandler = inputSegmentsFromEventTiming({
    startTime: 0, processingStart: 5, processingEnd: 320, duration: 340,
  });
  const lateFrame = inputSegmentsFromEventTiming({
    startTime: 0, processingStart: 5, processingEnd: 12, duration: 340,
  });
  assert.equal(blockedHandler.handling_ms, 315);
  assert.equal(blockedHandler.presentation_wait_ms, 20);
  assert.equal(lateFrame.handling_ms, 7);
  assert.equal(lateFrame.presentation_wait_ms, 328);
  assert.equal(blockedHandler.total_ms, lateFrame.total_ms);
});

test('an entry without the processing marks yields no segments instead of a fabricated zero', () => {
  assert.equal(inputSegmentsFromEventTiming({ startTime: 10, duration: 300 }), null);
  assert.equal(inputSegmentsFromEventTiming(null), null);
});

test('the frame fallback reports only the total and says which parts are unknown', () => {
  const fallback = inputFallbackSegments(824.4);
  assert.equal(fallback.total_ms, 824);
  assert.equal(fallback.timing_source, 'raf_fallback');
  assert.equal(fallback.presentation_source, 'raf_frame_callback');
  assert.equal(fallback.unknown_segment_count, 3);
  assert.equal(fallback.queue_wait_ms, undefined);
  assert.equal(fallback.handling_ms, undefined);
});

test('long-task attribution names the owning container or says unknown, never a guess', () => {
  const attributed = longTaskFacts({
    startTime: 120, duration: 340,
    attribution: [
      { name: 'self', containerType: 'script', containerSrc: 'https://host/assets/chat-abc.js?v=feature/branch' },
      { name: 'self', containerType: 'div', containerId: 'composer-input', containerName: 'DIV' },
      { name: 'self', containerType: 'window', containerName: 'self' },
      { name: 'self', containerType: 'window', containerName: 'self' },
    ],
  });
  assert.equal(attributed.attribution_status, 'reported');
  assert.equal(attributed.attribution_count, 4);
  assert.equal(attributed.duration_ms, 340);
  assert.deepEqual(attributed.attribution_names, ['script:chat-abc.js', 'div:DIV', 'window:self']);
  assert.ok(!JSON.stringify(attributed).includes('feature/branch'));

  const empty = longTaskFacts({ startTime: 120, duration: 340, attribution: [] });
  assert.equal(empty.attribution_status, 'unknown');
  assert.equal(empty.attribution_names, undefined);
});

test('a long animation frame is split where the browser marks its render phases, with bounded scripts', () => {
  const facts = longAnimationFrameFacts({
    startTime: 2000, duration: 420, renderStart: 2100, styleAndLayoutStart: 2300,
    blockingDuration: 380,
    scripts: [
      { duration: 30, sourceURL: '/assets/first.js', sourceFunctionName: 'small', invokerType: 'event-listener', forcedStyleAndLayoutDuration: 4 },
      { duration: 200, sourceURL: 'https://host/assets/chat-panel.js?v=2', sourceFunctionName: 'onComposerInput', invokerType: 'event-listener', forcedStyleAndLayoutDuration: 12 },
      { duration: 120, sourceURL: '/assets/markdown.js', sourceFunctionName: 'renderMessage', invokerType: 'user-callback', forcedStyleAndLayoutDuration: 6 },
      { duration: 90, sourceURL: '/assets/fourth.js', sourceFunctionName: 'fourth', invokerType: 'user-callback', forcedStyleAndLayoutDuration: 1 },
    ],
  });
  assert.equal(facts.duration_ms, 420);
  assert.equal(facts.pre_render_ms, 100);
  assert.equal(facts.render_delay_ms, 200);
  assert.equal(facts.style_layout_paint_ms, 120);
  assert.equal(facts.render_phase_status, 'reported');
  assert.equal(facts.unknown_render_phase_count, 0);
  assert.equal(facts.style_layout_ms, undefined, 'the pre-layout interval is never called style/layout');
  assert.equal(facts.render_paint_wait_ms, undefined, 'layout and paint stay one total, not two');
  assert.equal(facts.blocking_duration_ms, 380);
  assert.equal(facts.script_count, 4);
  assert.deepEqual(facts.script_sources, ['chat-panel.js', 'markdown.js', 'fourth.js']);
  assert.deepEqual(facts.script_functions, ['onComposerInput', 'renderMessage', 'fourth']);
  assert.equal(facts.forced_style_layout_ms, 19);

  const unattributed = longAnimationFrameFacts({ startTime: 0, duration: 200, renderStart: 0, styleAndLayoutStart: 0, scripts: [] });
  assert.equal(unattributed.attribution_status, 'unknown');
  assert.equal(unattributed.script_sources, undefined);
});

test('render markers the browser did not record stay unknown instead of stretching a phase past the frame', () => {
  // A script-only frame: Chromium leaves both markers at 0, which is a
  // sentinel, not the epoch. No phase can be derived from it.
  const scriptOnly = longAnimationFrameFacts({ startTime: 1000, duration: 330, renderStart: 0, styleAndLayoutStart: 0, scripts: [] });
  assert.equal(scriptOnly.render_phase_status, 'unknown');
  assert.equal(scriptOnly.unknown_render_phase_count, 3);
  assert.equal(scriptOnly.pre_render_ms, undefined);
  assert.equal(scriptOnly.render_delay_ms, undefined);
  assert.equal(scriptOnly.style_layout_paint_ms, undefined);

  // A frame whose 330 ms was spent in a requestAnimationFrame callback: the
  // browser starts rendering with the frame and enters style/layout only
  // afterwards, so that interval is render delay, never style/layout.
  const callbackFrame = longAnimationFrameFacts({ startTime: 1000, duration: 330, renderStart: 1000, styleAndLayoutStart: 1330, scripts: [] });
  assert.equal(callbackFrame.pre_render_ms, 0);
  assert.equal(callbackFrame.render_delay_ms, 330);
  assert.equal(callbackFrame.style_layout_paint_ms, 0);
  assert.equal(callbackFrame.render_phase_status, 'reported');
  for (const facts of [callbackFrame, scriptOnly]) {
    for (const key of ['pre_render_ms', 'render_delay_ms', 'style_layout_paint_ms']) {
      if (facts[key] === undefined) continue;
      assert.ok(facts[key] <= facts.duration_ms, `${key} ${facts[key]} exceeds the ${facts.duration_ms} ms frame`);
    }
  }

  // Only the first marker recorded: the phases it cannot describe are counted.
  const partial = longAnimationFrameFacts({ startTime: 500, duration: 210, renderStart: 540, styleAndLayoutStart: 0, scripts: [] });
  assert.equal(partial.pre_render_ms, 40);
  assert.equal(partial.render_phase_status, 'partial');
  assert.equal(partial.unknown_render_phase_count, 2);
});

test('a slow input keeps one detail record with its interaction, the three parts and the preceding events', () => {
  const fixture = harness();
  fixture.clock.value = 1001;
  fixture.recorder.handleInputEvent(inputEvent());
  fixture.runFrame(1050);
  fixture.recorder.handleEventTimingEntry({
    name: 'input', startTime: 1000, processingStart: 1180, processingEnd: 1190, duration: 300,
  });
  assert.equal(fixture.detail.length, 1);
  const [record] = fixture.detail;
  assert.equal(record.event, 'performance.input_latency');
  assert.equal(record.interaction_id, 'interaction-typing');
  assert.equal(record.trace_id, 'trace-typing');
  assert.equal(record.queue_wait_ms, 180);
  assert.equal(record.handling_ms, 10);
  assert.equal(record.presentation_wait_ms, 110);
  assert.equal(record.duration_ms, 300);
  assert.equal(record.value_length, 7);
  assert.deepEqual(record.recent_event_names, ['network.fetch_summary@-40ms']);
  assert.equal(record.start_ms, 1000);
  assert.equal(fixture.summary.filter((row) => row.event === 'performance.input_latency_summary').length, 1);
});

test('ordinary typing stays in the summary and never becomes one event per keystroke', () => {
  const fixture = harness();
  for (let index = 0; index < 25; index += 1) {
    fixture.clock.value = 1001 + index;
    fixture.recorder.handleInputEvent(inputEvent({ timeStamp: 1000 + index }));
    fixture.runFrame(1010 + index);
    fixture.recorder.handleEventTimingEntry({
      name: 'input', startTime: 1000 + index, processingStart: 1004 + index, processingEnd: 1006 + index, duration: 40,
    });
  }
  assert.equal(fixture.detail.length, 0);
  const summaries = fixture.summary.filter((row) => row.event === 'performance.input_latency_summary');
  assert.equal(summaries.length, 25);
  assert.ok(fixture.summary.every((row) => row.event !== 'performance.input_latency'));
  assert.equal(summaries[0].dimensions.element_id, 'composer-input');
  assert.equal(summaries[0].dimensions.timing_source, 'event_timing');
});

test('slow detail is bounded per window, and the suppressed ones are counted and summarised', () => {
  const fixture = harness();
  for (let index = 0; index < INPUT_DETAIL_LIMIT + 5; index += 1) {
    fixture.clock.value = 1001 + index * 10;
    fixture.recorder.handleInputEvent(inputEvent({ timeStamp: 1000 + index * 10 }));
    fixture.runFrame(1005 + index * 10);
    fixture.recorder.handleEventTimingEntry({
      name: 'input', startTime: 1000 + index * 10, processingStart: 1100 + index * 10,
      processingEnd: 1105 + index * 10, duration: 1300 + index * 10,
    });
  }
  assert.equal(fixture.detail.length, INPUT_DETAIL_LIMIT);
  const suppressed = fixture.summary.filter((row) => row.event === 'performance.input_latency_suppressed');
  assert.equal(suppressed.length, 5);
  assert.equal(fixture.recorder.stats().suppressed, 5);
});

test('without an Event Timing entry the frame fallback is used, and without a frame the measurement is counted, not invented', () => {
  const fixture = harness();
  fixture.clock.value = 1001;
  fixture.recorder.handleInputEvent(inputEvent());
  fixture.runFrame(1824);
  fixture.fireTimeout();
  const [record] = fixture.detail;
  assert.equal(record.event, 'performance.input_latency');
  assert.equal(record.total_ms, 824);
  assert.equal(record.timing_source, 'raf_fallback');
  assert.equal(record.unknown_segment_count, 3);

  const hidden = harness();
  hidden.clock.value = 2001;
  hidden.recorder.handleInputEvent(inputEvent({ timeStamp: 2000 }));
  hidden.fireTimeout();
  assert.equal(hidden.detail.length, 0);
  assert.equal(hidden.summary.filter((row) => row.event === 'performance.input_latency_unmeasured').length, 1);
  assert.equal(hidden.summary.some((row) => row.event === 'performance.input_latency_summary' && row.durationMs > 0), false);
});

test('an entry for an event this recorder never saw cannot invent a measurement', () => {
  const fixture = harness();
  fixture.recorder.handleEventTimingEntry({
    name: 'input', startTime: 999_000, processingStart: 999_100, processingEnd: 999_110, duration: 400,
  });
  fixture.recorder.handleEventTimingEntry({ name: 'keydown', startTime: 1000, processingStart: 1100, processingEnd: 1110, duration: 400 });
  assert.equal(fixture.detail.length, 0);
  assert.equal(fixture.summary.length, 0);
});

test('non-text targets are ignored and a keystroke gap is reported without any key identity', () => {
  const fixture = harness();
  fixture.recorder.handleInputEvent(inputEvent({ target: { tagName: 'DIV' } }));
  assert.equal(fixture.summary.length, 0);

  fixture.clock.value = 1001;
  fixture.recorder.noteKeydown(inputEvent({ timeStamp: 940 }));
  fixture.recorder.handleInputEvent(inputEvent());
  fixture.runFrame(1060);
  fixture.recorder.handleEventTimingEntry({
    name: 'input', startTime: 1000, processingStart: 1180, processingEnd: 1190, duration: 300,
  });
  const [record] = fixture.detail;
  assert.equal(record.keydown_to_input_ms, 60);
  assert.ok(!('key' in record));
  assert.ok(!('text' in record));
  assert.ok(!JSON.stringify(record).toLowerCase().includes('keydown@'));
});

test('diagnostic sources keep the file name and drop directories and query strings', () => {
  assert.equal(diagnosticSource('https://host/assets/chat-panel-9f.js?token=private#x'), 'chat-panel-9f.js');
  assert.equal(diagnosticSource('https://host/assets/chat-panel.js?v=feature/branch'), 'chat-panel.js');
  assert.equal(diagnosticSource('https://host/assets/app.js#/deep/fragment'), 'app.js');
  assert.equal(diagnosticSource('C:\\app\\state\\bundle.js'), 'bundle.js');
  assert.equal(diagnosticSource(''), '');
  assert.equal(diagnosticSource('?token=a/b'), '');
  assert.equal(diagnosticSource('https://host/assets/'), '');
  assert.equal(diagnosticSource('data:text/javascript;base64,YWxlcnQoMSk='), '');
  assert.equal(diagnosticSource('blob:https://host/9f1c-2b'), '');
  assert.equal(clampMs(-5), 0);
  assert.equal(clampMs(Number.NaN), 0);
  assert.equal(clampMs(12.6), 13);
  assert.equal(INPUT_LATENCY_SLOW_MS, 250);
});

test('a frame that began before the event is skipped, so the wait is never negative', () => {
  const fixture = harness();
  fixture.clock.value = 1001;
  fixture.recorder.handleInputEvent(inputEvent({ timeStamp: 1000 }));
  fixture.runFrame(950);
  assert.equal(fixture.frames.length, 1, 'the recorder asks for the next frame');
  fixture.runFrame(1016);
  fixture.fireTimeout();
  const summary = fixture.summary.find((row) => row.event === 'performance.input_latency_summary');
  assert.equal(summary.durationMs, 16, 'the wait is measured from the next frame, not the current one');
  assert.equal(summary.dimensions.timing_source, 'raf_fallback');
  assert.equal(fixture.summary.some((row) => row.event === 'performance.input_latency_unmeasured'), false);
});

test('the probe reports its own cost with sub-millisecond precision', () => {
  const fixture = harness();
  let tick = 0;
  const drifting = createInputLatencyRecorder({
    now: () => { tick += 0.4; return tick; },
    schedule: () => 1,
    cancel: () => {},
    frame: () => {},
    describeElement: () => element,
    describeInteraction: () => null,
    describeRecentActivity: () => [],
    emitDetail: () => {},
    recordSummary: (event, dimensions, durationMs) => fixture.summary.push({ event, dimensions, durationMs }),
  });
  drifting.handleInputEvent(inputEvent());
  const overhead = fixture.summary.filter((row) => row.event === 'performance.input_probe_overhead_summary');
  assert.equal(overhead.length, 1);
  assert.ok(overhead[0].durationMs > 0 && overhead[0].durationMs < 1, String(overhead[0].durationMs));
  assert.equal(preciseMs(0.2345), 0.235);
  assert.equal(preciseMs(-1), 0);
});
