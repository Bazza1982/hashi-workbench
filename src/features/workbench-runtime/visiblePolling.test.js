import test from 'node:test';
import assert from 'node:assert/strict';
import { backgroundReceptionInterval, startMessagePolling, startVisiblePolling } from './visiblePolling.js';
import { setRefreshDiagnosticObserver } from './refreshDiagnostics.js';
import { retainEqualJson } from './stableValuePolicy.js';

function environment() {
  const document = new EventTarget();
  document.visibilityState = 'visible';
  const window = new EventTarget();
  const timers = new Map();
  let id = 0;
  return { document, timers,
    setTimeout(callback) { timers.set(++id, callback); return id; },
    clearTimeout(timer) { timers.delete(timer); },
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
    change(state) { document.visibilityState = state; document.dispatchEvent(new Event('visibilitychange')); },
    dispatch(name) { window.dispatchEvent(new Event(name)); },
    tick() {
      const pending = [...timers.values()];
      timers.clear();
      for (const callback of pending) callback();
    },
  };
}

test('display polling stops timers when hidden, catches up once on return and fences disposal', async () => {
  const page = environment();
  const calls = [];
  const stop = startVisiblePolling(resumed => calls.push(resumed), 500, { environment: page, immediate: true });
  assert.deepEqual(calls, [true]);
  await Promise.resolve();
  page.tick();
  await Promise.resolve();
  assert.deepEqual(calls, [true, false]);
  page.change('hidden');
  assert.equal(page.timers.size, 0);
  page.tick();
  assert.equal(calls.length, 2);
  page.change('visible');
  page.dispatch('pageshow');
  assert.deepEqual(calls, [true, false, true]);
  await Promise.resolve();
  page.dispatch('pagehide');
  assert.equal(page.timers.size, 0);
  page.dispatch('pageshow');
  assert.equal(calls.length, 4);
  await Promise.resolve();
  stop();
  page.change('hidden'); page.change('visible'); page.tick();
  assert.equal(page.timers.size, 0);
  assert.equal(calls.length, 4);
});

test('a page opened hidden starts no display request until it becomes visible', () => {
  const page = environment(); page.change('hidden');
  let calls = 0;
  const stop = startVisiblePolling(() => calls++, 500, { environment: page, immediate: true });
  assert.equal(page.timers.size, 0); assert.equal(calls, 0);
  page.change('visible'); assert.equal(calls, 1);
  stop();
});

test('display polling never overlaps a slow task and coalesces a resume', async () => {
  const page = environment();
  let releaseFirst;
  const first = new Promise(resolve => { releaseFirst = resolve; });
  const calls = [];
  const stop = startVisiblePolling(async resumed => {
    calls.push(resumed);
    if (calls.length === 1) await first;
  }, 500, { environment: page, immediate: true });
  assert.deepEqual(calls, [true]);
  assert.equal(page.timers.size, 0);
  page.dispatch('pagehide');
  page.dispatch('pageshow');
  page.dispatch('pageshow');
  assert.deepEqual(calls, [true]);
  releaseFirst();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(calls, [true, true]);
  await Promise.resolve();
  assert.equal(page.timers.size, 1);
  stop();
});

test('hidden reception drops to the background cadence and catches up the moment the page is visible', async () => {
  // A phone in the background must not be woken at the 1.5–5s foreground
  // cadence: reception runs at a fifth of the active cadence, never under 30s.
  for (const [active, foreground, hidden] of [[1500, 1500, 30_000], [8_000, 8_000, 40_000], [() => 2_000, 2_000, 30_000]]) {
    const document = new EventTarget();
    document.visibilityState = 'visible';
    const window = new EventTarget();
    let sequence = 0;
    const scheduled = new Map();
    const pending = () => [...scheduled.values()].map(entry => entry.delay);
    const environment = {
      document,
      setTimeout(callback, delay) {
        const id = ++sequence;
        scheduled.set(id, { delay, callback: () => { scheduled.delete(id); callback(); } });
        return id;
      },
      clearTimeout(id) { scheduled.delete(id); },
      addEventListener: window.addEventListener.bind(window),
      removeEventListener: window.removeEventListener.bind(window),
    };
    const change = (state) => {
      document.visibilityState = state;
      document.dispatchEvent(new Event('visibilitychange'));
    };
    const calls = [];
    const stop = startMessagePolling(resumed => calls.push(resumed), active, { environment });
    await Promise.resolve();
    assert.deepEqual(pending(), [foreground], `visible cadence for ${active}`);

    change('hidden');
    assert.deepEqual(pending(), [hidden], `hidden cadence for ${active} stays at least 30s`);
    assert.ok(hidden >= 30_000);
    // A background tick stays on the background cadence instead of drifting up.
    [...scheduled.values()].at(-1).callback();
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(pending(), [hidden], 'background reception keeps its cadence across ticks');
    assert.deepEqual(calls, [false], 'the background read is a plain, non-resumed poll');

    calls.length = 0;
    change('visible');
    assert.deepEqual(calls, [true], 'becoming visible catches up at once');
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(pending(), [foreground], 'the foreground cadence is restored after the catch-up read');
    stop();
  }
});

test('a hidden page keeps its active cadence only while the SSE stream is down', () => {
  // SSE delivers the conversation while connected, so hidden polling is a
  // backstop and slows down. With SSE down, polling is the only reception path.
  assert.equal(backgroundReceptionInterval(1500, true), 30_000);
  assert.equal(backgroundReceptionInterval(8_000, true), 40_000);
  assert.equal(backgroundReceptionInterval(1500, false), 1500);
  assert.equal(backgroundReceptionInterval(() => 2_000, false), 2_000);
});

test('same metadata retains identity while nested status changes are still observable', () => {
  const previous = { agents: [{ id: 'a', allowed: ['one'], status: { working: false } }] };
  assert.equal(retainEqualJson(previous, structuredClone(previous)), previous);
  const changed = structuredClone(previous); changed.agents[0].status.working = true;
  assert.equal(retainEqualJson(previous, changed), changed);
});

test('reception diagnostics distinguish a frozen page, a pending callback and a late timer without overlapping reads', async t => {
  const events = [];
  t.after(setRefreshDiagnosticObserver((event, details) => events.push({ event, ...details })));
  let now = 0, release, calls = 0;
  t.mock.method(globalThis.performance, 'now', () => now);
  const page = environment();
  const stop = startMessagePolling(() => {
    calls += 1;
    if (calls === 1) return new Promise(resolve => { release = resolve; });
  }, 500, { environment: page, immediate: true, label: 'test_reception' });
  t.after(stop);
  page.document.dispatchEvent(new Event('freeze'));
  now = 3000;
  page.document.dispatchEvent(new Event('resume'));
  assert.equal(calls, 1);
  assert.equal(events.find(event => event.event === 'refresh.poll_paused').frozen, true);
  assert.equal(events.find(event => event.event === 'refresh.poll_waiting').duration_ms, 3000);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 2);
  now = 6000; page.tick();
  await Promise.resolve();
  const late = events.find(event => event.event === 'refresh.poll_late');
  assert.equal(late.duration_ms, 2500);
  assert.equal(late.poller, 'test_reception');
  assert.equal(calls, 3);
});
