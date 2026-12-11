import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createInputLatencyBrowserFixture } from './helpers/inputLatencyBrowserFixture.mjs';

// The acceptance environment is Windows Edge; other platforms fall back to
// bundled Chromium so the same evidence can still be produced in CI.
const CHANNEL = process.env.WB_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined);

let fixture;
let browser;
before(async () => {
  fixture = await createInputLatencyBrowserFixture();
  browser = await chromium.launch({ headless: true, ...(CHANNEL ? { channel: CHANNEL } : {}) });
});
after(async () => {
  await browser?.close();
  await fixture?.close();
});

const RAW_ENTRY_PROBE = () => {
  window.__rawTiming = [];
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.name !== 'input' && entry.name !== 'keydown') continue;
      window.__rawTiming.push({
        name: entry.name,
        start: Math.round(entry.startTime),
        duration: Math.round(entry.duration),
        processing_start: Math.round(entry.processingStart),
        processing_end: Math.round(entry.processingEnd),
      });
    }
  }).observe({ type: 'event', buffered: true, durationThreshold: 16 });
};

async function open(t) {
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  t.after(async () => {
    await context.close();
    assert.deepEqual(pageErrors, []);
  });
  await page.goto(fixture.base + '/');
  await page.waitForFunction(() => window.fixture?.ready === true);
  await page.evaluate(RAW_ENTRY_PROBE);
  fixture.reset();
  return page;
}

/** Drain the renderer's telemetry into the fixture sink and hand it back. */
async function telemetryFor(page, predicate) {
  const deadline = Date.now() + 6_000;
  let events = [];
  while (Date.now() < deadline) {
    await page.evaluate(async () => {
      window.dispatchEvent(new PageTransitionEvent('pagehide'));
      await window.fixture.flush();
    });
    await page.waitForTimeout(150);
    events = [...fixture.events];
    if (predicate ? predicate(events) : events.length) break;
  }
  fixture.reset();
  return events;
}

const slowRecords = (events) => events.filter((event) => event.event === 'performance.input_latency');

test('ordinary typing in Edge leaves aggregated summaries and never one event per keystroke', async (t) => {
  const page = await open(t);
  await page.click('#composer-input');
  await page.keyboard.type('hello world', { delay: 25 });
  // Insertion of non-Latin text goes through the same input path without keydown.
  await page.keyboard.insertText('你好世界');
  await page.waitForTimeout(300);

  const events = await telemetryFor(page, (rows) => rows.some((row) => row.event === 'performance.input_latency_summary'));
  const summaries = events.filter((event) => event.event === 'performance.input_latency_summary');
  assert.ok(summaries.length > 0, 'typing produced at least one aggregate record');
  // Event Timing has a 16 ms floor: faster keystrokes get a frame-based total
  // with the three parts marked unknown instead of a rounded-to-zero split.
  assert.ok(summaries.some((event) => event.timing_source === 'event_timing'), JSON.stringify(summaries[0]));
  assert.ok(summaries.every((event) => ['event_timing', 'raf_fallback'].includes(event.timing_source)));
  assert.ok(summaries.some((event) => event.event_type === 'input'));
  assert.ok(summaries.some((event) => event.event_type === 'keydown'));
  assert.ok(summaries.some((event) => Number(event.event_count || 0) >= 2));
  assert.ok(summaries.every((event) => Number.isFinite(Number(event.duration_p95_ms))));
  assert.equal(slowRecords(events).length, 0, 'no keystroke exceeded the slow threshold');

  const overhead = events.find((event) => event.event === 'performance.input_probe_overhead_summary');
  assert.ok(overhead, 'the probe reports its own cost');
  assert.ok(Number(overhead.event_count || 0) > 0);
  assert.ok(Number(overhead.duration_p95_ms || 0) < 5, `probe cost per event: ${overhead.duration_p95_ms}`);

  const sent = JSON.stringify(fixture.batches);
  assert.ok(!sent.includes('hello world'));
  assert.ok(!sent.includes('你好世界'));
});

test('a stalled handler and a delayed frame are told apart, and the record matches the browser entry', async (t) => {
  const page = await open(t);
  await page.click('#composer-input');

  await page.evaluate(() => window.fixture.setSlow('handler', true));
  await page.keyboard.type('a');
  await page.waitForTimeout(900);
  await page.evaluate(() => { window.fixture.setSlow('handler', false); window.fixture.setSlow('paint', true); });
  await page.keyboard.type('b');
  await page.waitForTimeout(900);

  const events = await telemetryFor(page, (rows) => slowRecords(rows).length >= 2);
  const records = slowRecords(events);
  const stalled = records.find((record) => Number(record.handling_ms) >= 250);
  const deferred = records.find((record) => Number(record.presentation_wait_ms) >= 250
    && Number(record.handling_ms) < 100);
  assert.ok(stalled, `no handling-dominant record in ${JSON.stringify(records)}`);
  assert.ok(deferred, `no presentation-dominant record in ${JSON.stringify(records)}`);
  assert.equal(Number(stalled.queue_wait_ms) + Number(stalled.handling_ms) + Number(stalled.presentation_wait_ms),
    Number(stalled.duration_ms), 'the three parts add up to the browser total');
  assert.equal(stalled.presentation_source, 'event_timing_duration');
  assert.ok(stalled.interaction_id, 'the record stays attached to the typing interaction');
  assert.equal(stalled.element_id, 'composer-input');
  assert.equal(typeof stalled.trace_id, 'string');

  const raw = await page.evaluate(() => window.__rawTiming);
  for (const record of [stalled, deferred]) {
    const match = raw.find((entry) => entry.name === record.event_type
      && Math.abs(entry.start - Number(record.start_ms)) <= 4);
    assert.ok(match, `no raw browser entry for ${record.event_type}@${record.start_ms}`);
    assert.equal(match.duration, Number(record.duration_ms), 'browser duration and logged total agree');
  }
});

test('one input burst keeps one trace even when typing outlasts the interaction TTL', async (t) => {
  const page = await open(t);
  await page.click('#composer-input');

  // One uninterrupted burst of 16 keystrokes whose first and last key are slow,
  // and whose span is longer than the 5 s interaction TTL.
  await page.evaluate(() => window.fixture.setSlow('handler', true));
  await page.keyboard.type('a');
  await page.waitForTimeout(200);
  await page.evaluate(() => window.fixture.setSlow('handler', false));
  await page.keyboard.type('bcdefghijklmno', { delay: 380 });
  await page.evaluate(() => window.fixture.setSlow('handler', true));
  await page.keyboard.type('z');
  await page.waitForTimeout(900);

  const events = await telemetryFor(page, (rows) => {
    const bursts = rows.filter((row) => row.event === 'interaction.input_burst' && Number(row.event_count) >= 16);
    return bursts.length > 0 && slowRecords(rows).length >= 2;
  });
  const burst = events.find((row) => row.event === 'interaction.input_burst' && Number(row.event_count) >= 16);
  assert.ok(burst, `no burst covered the whole run: ${JSON.stringify(events.filter((row) => row.event === 'interaction.input_burst'))}`);
  // The burst counts input events, so that is what has to agree with it. (The
  // keydown that starts a burst is measured before the typing interaction
  // exists and stays on whatever interaction was current at that moment.)
  const records = slowRecords(events)
    .filter((record) => record.event_type === 'input')
    .sort((left, right) => Number(left.start_ms) - Number(right.start_ms));
  assert.ok(records.length >= 2, `expected a slow sample at each end: ${JSON.stringify(records)}`);
  assert.ok(Number(records.at(-1).start_ms) - Number(records[0].start_ms) > 5_000,
    'the run has to outlast the 5 s interaction TTL for this test to prove anything');
  assert.equal(new Set(records.map((record) => record.trace_id)).size, 1, 'the burst was split across traces');
  for (const record of records) {
    assert.equal(record.trace_id, burst.trace_id, 'a slow sample left its burst trace');
    assert.equal(record.interaction_id, burst.interaction_id, 'a slow sample left its burst interaction');
  }
});

test('long tasks carry browser attribution or an explicit unknown, plus the render phases', async (t) => {
  const page = await open(t);
  await page.click('#composer-input');
  await page.evaluate(() => window.fixture.setSlow('handler', true));
  await page.keyboard.type('c');
  await page.waitForTimeout(900);

  const events = await telemetryFor(page, (rows) => rows.some((row) => row.event === 'performance.long_task'));
  const longTasks = events.filter((event) => event.event === 'performance.long_task');
  assert.ok(longTasks.length > 0, 'the injected block is reported as a long task');
  assert.ok(longTasks.every((event) => ['reported', 'unknown'].includes(event.attribution_status)));
  assert.ok(longTasks.some((event) => Number(event.duration_ms) >= 100));
  assert.ok(longTasks.every((event) => Number(event.start_ms) >= 0));

  const supported = await page.evaluate(() => (PerformanceObserver.supportedEntryTypes || [])
    .includes('long-animation-frame'));
  if (supported) {
    const frames = events.filter((event) => event.event === 'performance.long_animation_frame');
    assert.ok(frames.length > 0, 'a blocking frame is reported from the long animation frame entry');
    const blocked = frames.find((frame) => Number(frame.blocking_duration_ms) >= 50);
    assert.ok(blocked, JSON.stringify(frames));
    assert.ok(['reported', 'unknown'].includes(blocked.attribution_status));
    assert.ok(Number(blocked.script_count || 0) >= 1);
    assert.ok(['reported', 'partial', 'unknown'].includes(blocked.render_phase_status));
    const knownPhases = ['pre_render_ms', 'render_delay_ms', 'style_layout_paint_ms']
      .filter((key) => Number.isFinite(Number(blocked[key]))).length;
    assert.equal(knownPhases + Number(blocked.unknown_render_phase_count), 3,
      `phases and the unknown count must describe the same three parts: ${JSON.stringify(blocked)}`);
    for (const key of ['pre_render_ms', 'render_delay_ms', 'style_layout_paint_ms']) {
      if (!Number.isFinite(Number(blocked[key]))) continue;
      assert.ok(Number(blocked[key]) <= Number(blocked.duration_ms),
        `${key}=${blocked[key]} exceeds the ${blocked.duration_ms} ms frame`);
    }
    assert.equal(blocked.style_layout_ms, undefined, 'the pre-layout interval is never reported as style/layout');
    assert.equal(blocked.render_paint_wait_ms, undefined, 'layout and paint are one total, not a separate paint wait');
    for (const frame of frames) {
      for (const source of frame.script_sources || []) {
        assert.ok(!source.includes('?') && !source.includes('/'),
          `a script URL survived as ${source}`);
        assert.ok(!String(source).includes('branch'), `the query value was logged: ${source}`);
      }
    }
    // The fixture serves its bundle with `?v=feature/branch`, so a real Edge
    // attribution record proves the query was dropped before the file name.
    const sources = frames.flatMap((frame) => frame.script_sources || []);
    if (sources.length) {
      assert.ok(sources.includes('bundle.js'), `the frame's script is not named by file: ${JSON.stringify(sources)}`);
    }
  }
});
